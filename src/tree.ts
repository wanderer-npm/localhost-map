import * as vscode from "vscode";
import * as path from "path";

import { Port, scanPorts } from "./scanner";

export class PortsProvider implements vscode.TreeDataProvider<PortItem> {
  private _emitter = new vscode.EventEmitter<PortItem | undefined | void>();
  readonly onDidChangeTreeData = this._emitter.event;

  private ports: Port[] = [];
  private lastError?: string;

  async refresh() {
    try {
      this.ports = filter(await scanPorts());
      this.lastError = undefined;
    } catch (err: any) {
      this.lastError = String(err?.message ?? err);
    }
    this._emitter.fire();
  }

  getTreeItem(element: PortItem) {
    return element;
  }

  getChildren(): PortItem[] {
    if (this.lastError) {
      const item = new PortItem("couldn't scan ports", "", vscode.TreeItemCollapsibleState.None);
      item.description = this.lastError;
      return [item];
    }
    if (this.ports.length === 0) {
      const item = new PortItem("no listening ports", "", vscode.TreeItemCollapsibleState.None);
      return [item];
    }
    return this.ports.map((p) => PortItem.fromPort(p));
  }
}

export class PortItem extends vscode.TreeItem {
  port?: Port;

  constructor(
    label: string,
    description: string,
    state: vscode.TreeItemCollapsibleState,
  ) {
    super(label, state);
    this.description = description;
  }

  static fromPort(p: Port): PortItem {
    const short = shortCommand(p.command);
    const parts: string[] = [];
    if (short) parts.push(short);
    if (p.pid) parts.push(`pid ${p.pid}`);
    const item = new PortItem(
      `:${p.port}`,
      parts.join("  "),
      vscode.TreeItemCollapsibleState.None,
    );
    item.contextValue = "port";
    item.port = p;
    item.iconPath = iconFor(p);
    item.tooltip = new vscode.MarkdownString(
      [
        `**port ${p.port}** on \`${p.address}\``,
        ``,
        p.pid ? `process: \`${p.command}\` (pid ${p.pid})` : "process: unknown",
        p.cwd ? `cwd: \`${p.cwd}\`` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    item.command = {
      command: "localhostMap.open",
      title: "open",
      arguments: [item],
    };
    return item;
  }
}

function iconFor(p: Port): vscode.ThemeIcon {
  const cmd = p.command.toLowerCase();
  if (cmd.startsWith("docker:") || cmd.includes("docker") || cmd.includes("containerd"))
    return new vscode.ThemeIcon("package", new vscode.ThemeColor("charts.blue"));
  if (cmd.includes("postgres") || cmd.includes("redis") || cmd.includes("mysql") || cmd.includes("mongod"))
    return new vscode.ThemeIcon("database", new vscode.ThemeColor("charts.purple"));
  if (cmd.includes("node") || cmd.includes("next") || cmd.includes("npm") || cmd.includes("vite"))
    return new vscode.ThemeIcon("globe", new vscode.ThemeColor("charts.green"));
  if (cmd.includes("python") || cmd.includes("uvicorn") || cmd.includes("gunicorn") || cmd.includes("flask"))
    return new vscode.ThemeIcon("globe", new vscode.ThemeColor("charts.yellow"));
  if (cmd.includes("java"))
    return new vscode.ThemeIcon("coffee", new vscode.ThemeColor("charts.red"));
  if (cmd.includes("go-build") || cmd.includes("/go/") || /\bgo\b/.test(cmd))
    return new vscode.ThemeIcon("globe", new vscode.ThemeColor("charts.blue"));
  if (cmd.includes("cargo") || cmd.includes("target/debug") || cmd.includes("target/release"))
    return new vscode.ThemeIcon("globe", new vscode.ThemeColor("charts.orange"));
  return new vscode.ThemeIcon("globe", new vscode.ThemeColor("descriptionForeground"));
}

function shortCommand(cmd: string): string {
  if (!cmd || cmd === "?") return "";
  if (cmd.startsWith("docker: ")) return cmd;
  const first = cmd.split(/\s+/)[0];
  return path.basename(first);
}

function filter(ports: Port[]): Port[] {
  const cfg = vscode.workspace.getConfiguration("localhostMap");
  const min = cfg.get<number>("minPort", 1024);
  const max = cfg.get<number>("maxPort", 65535);
  const ignore = cfg.get<string[]>("ignoreProcesses", []).map((s) => s.toLowerCase());
  return ports.filter((p) => {
    if (p.port < min || p.port > max) return false;
    const cmd = p.command.toLowerCase();
    if (ignore.some((i) => i && cmd.includes(i))) return false;
    return true;
  });
}
