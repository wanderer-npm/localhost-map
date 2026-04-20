import * as vscode from "vscode";

import { PortItem, PortsProvider } from "./tree";

export function activate(context: vscode.ExtensionContext) {
  const provider = new PortsProvider();
  const view = vscode.window.createTreeView("localhostMap.ports", {
    treeDataProvider: provider,
    showCollapseAll: false,
  });
  context.subscriptions.push(view);

  provider.refresh();
  const tick = scheduleRefresh(provider);
  context.subscriptions.push({ dispose: () => clearInterval(tick) });

  context.subscriptions.push(
    vscode.commands.registerCommand("localhostMap.refresh", () => provider.refresh()),
    vscode.commands.registerCommand("localhostMap.open", (item?: PortItem) => {
      if (!item?.port) return;
      vscode.env.openExternal(vscode.Uri.parse(urlFor(item.port)));
    }),
    vscode.commands.registerCommand("localhostMap.copy", async (item?: PortItem) => {
      if (!item?.port) return;
      await vscode.env.clipboard.writeText(urlFor(item.port));
      vscode.window.setStatusBarMessage(`copied ${urlFor(item.port)}`, 2000);
    }),
    vscode.commands.registerCommand("localhostMap.kill", async (item?: PortItem) => {
      if (!item?.port?.pid) {
        vscode.window.showWarningMessage("no pid associated with this port");
        return;
      }
      const pid = item.port.pid;
      const answer = await vscode.window.showWarningMessage(
        `kill pid ${pid} (${item.port.command.split(/\s+/)[0]})?`,
        { modal: true },
        "kill",
      );
      if (answer !== "kill") return;
      try {
        process.kill(pid, "SIGTERM");
        setTimeout(() => {
          try {
            process.kill(pid, 0);
            process.kill(pid, "SIGKILL");
          } catch {}
        }, 1500);
        setTimeout(() => provider.refresh(), 500);
      } catch (err: any) {
        vscode.window.showErrorMessage(`couldn't kill pid ${pid}: ${err?.message ?? err}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("localhostMap")) provider.refresh();
    }),
  );
}

export function deactivate() {}

function scheduleRefresh(provider: PortsProvider): NodeJS.Timeout {
  const cfg = vscode.workspace.getConfiguration("localhostMap");
  const interval = cfg.get<number>("refreshIntervalMs", 4000);
  if (interval <= 0) return setInterval(() => {}, 1 << 30);
  return setInterval(() => provider.refresh(), interval);
}

function urlFor(port: { port: number; address: string }): string {
  const host =
    !port.address || port.address === "0.0.0.0" || port.address === "::" || port.address === "*"
      ? "localhost"
      : port.address.replace(/^\[|\]$/g, "");
  return `http://${host}:${port.port}`;
}
