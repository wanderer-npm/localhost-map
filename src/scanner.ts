import { exec } from "child_process";
import { promisify } from "util";
import * as os from "os";
import * as fs from "fs/promises";

const pexec = promisify(exec);

export type Port = {
  port: number;
  address: string;
  pid: number;
  command: string;
  cwd?: string;
};

export async function scanPorts(): Promise<Port[]> {
  const platform = os.platform();
  let ports: Port[] = [];
  if (platform === "linux") ports = await scanLinux();
  else if (platform === "darwin") ports = await scanMac();
  else if (platform === "win32") ports = await scanWindows();
  return enrichDocker(ports);
}

async function enrichDocker(ports: Port[]): Promise<Port[]> {
  const unknown = ports.filter((p) => !p.command || p.command === "?" || p.command === "");
  if (unknown.length === 0) return ports;
  let map: Map<number, string>;
  try {
    map = await dockerPortMap();
  } catch {
    return ports;
  }
  if (map.size === 0) return ports;
  for (const p of ports) {
    if ((p.command === "?" || !p.command) && map.has(p.port)) {
      p.command = `docker: ${map.get(p.port)}`;
    }
  }
  return ports;
}

async function dockerPortMap(): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const { stdout } = await pexec(`docker ps --format "{{.Names}}|{{.Ports}}"`, {
    timeout: 2000,
  });
  for (const line of stdout.split("\n")) {
    const [name, portsField] = line.split("|");
    if (!name || !portsField) continue;
    for (const chunk of portsField.split(",")) {
      const m = chunk.match(/:(\d+)->/);
      if (m) out.set(Number(m[1]), name.trim());
    }
  }
  return out;
}

async function scanLinux(): Promise<Port[]> {
  try {
    return await scanLinuxProc();
  } catch {
    return scanSs();
  }
}

async function scanLinuxProc(): Promise<Port[]> {
  const entries: Record<string, { port: number; address: string; inode: string }> = {};
  for (const file of ["tcp", "tcp6"]) {
    let text: string;
    try {
      text = await fs.readFile(`/proc/net/${file}`, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) continue;
      if (parts[3] !== "0A") continue;
      const localHex = parts[1];
      const [addrHex, portHex] = localHex.split(":");
      const port = parseInt(portHex, 16);
      const address = decodeHexAddress(addrHex);
      const inode = parts[9];
      if (!entries[inode]) entries[inode] = { port, address, inode };
    }
  }

  const inodeToPid = await buildInodePidMap(Object.keys(entries));
  const out: Port[] = [];
  for (const e of Object.values(entries)) {
    const pid = inodeToPid.get(e.inode) ?? 0;
    const info = pid ? await pidInfo(pid) : { command: "?", cwd: undefined };
    out.push({ port: e.port, address: e.address, pid, command: info.command, cwd: info.cwd });
  }
  return dedupe(out);
}

function decodeHexAddress(hex: string): string {
  if (hex.length === 8) {
    const parts = [];
    for (let i = 0; i < 8; i += 2) parts.push(parseInt(hex.slice(i, i + 2), 16));
    return parts.reverse().join(".");
  }
  return hex.length === 32 ? "::" : hex;
}

async function buildInodePidMap(wanted: string[]): Promise<Map<string, number>> {
  const want = new Set(wanted);
  const result = new Map<string, number>();
  if (want.size === 0) return result;

  let pids: string[];
  try {
    pids = (await fs.readdir("/proc")).filter((n) => /^\d+$/.test(n));
  } catch {
    return result;
  }

  await Promise.all(
    pids.map(async (pid) => {
      const fdDir = `/proc/${pid}/fd`;
      let entries: string[];
      try {
        entries = await fs.readdir(fdDir);
      } catch {
        return;
      }
      for (const fd of entries) {
        let link: string;
        try {
          link = await fs.readlink(`${fdDir}/${fd}`);
        } catch {
          continue;
        }
        const m = /^socket:\[(\d+)\]$/.exec(link);
        if (!m) continue;
        if (want.has(m[1])) {
          result.set(m[1], Number(pid));
        }
      }
    }),
  );
  return result;
}

async function pidInfo(pid: number): Promise<{ command: string; cwd?: string }> {
  let command = "?";
  let cwd: string | undefined;
  try {
    const raw = await fs.readFile(`/proc/${pid}/cmdline`, "utf8");
    command = raw.replace(/\0/g, " ").trim() || "?";
  } catch {}
  try {
    cwd = await fs.readlink(`/proc/${pid}/cwd`);
  } catch {}
  return { command, cwd };
}

async function scanSs(): Promise<Port[]> {
  try {
    const { stdout } = await pexec("ss -tlnpH 2>/dev/null || ss -tlnp");
    return parseSs(stdout);
  } catch {
    return [];
  }
}

function parseSs(out: string): Port[] {
  const ports: Port[] = [];
  for (const line of out.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 6) continue;
    const localAddr = cols[3] ?? cols[4];
    if (!localAddr || !localAddr.includes(":")) continue;
    const port = Number(localAddr.split(":").pop());
    if (!Number.isFinite(port)) continue;

    const usersField = line.match(/users:\(\("([^"]+)",pid=(\d+)/);
    const command = usersField?.[1] ?? "?";
    const pid = usersField ? Number(usersField[2]) : 0;
    ports.push({
      port,
      address: localAddr.replace(`:${port}`, ""),
      pid,
      command,
    });
  }
  return dedupe(ports);
}

async function scanMac(): Promise<Port[]> {
  try {
    const { stdout } = await pexec("lsof -iTCP -sTCP:LISTEN -Pn +c 0");
    const out: Port[] = [];
    const lines = stdout.split("\n").slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 9) continue;
      const command = cols[0];
      const pid = Number(cols[1]);
      const name = cols[8] ?? "";
      const m = name.match(/:(\d+)$/);
      if (!m) continue;
      out.push({
        port: Number(m[1]),
        address: name.replace(/:\d+$/, ""),
        pid,
        command,
      });
    }
    return dedupe(out);
  } catch {
    return [];
  }
}

async function scanWindows(): Promise<Port[]> {
  try {
    const { stdout } = await pexec("netstat -ano -p TCP");
    const seen = new Map<number, Port>();
    for (const line of stdout.split("\n")) {
      const m = line.trim().match(/^TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/);
      if (!m) continue;
      const port = Number(m[2]);
      const pid = Number(m[3]);
      if (!seen.has(port)) {
        seen.set(port, { port, address: m[1], pid, command: await windowsProcName(pid) });
      }
    }
    return [...seen.values()];
  } catch {
    return [];
  }
}

async function windowsProcName(pid: number): Promise<string> {
  try {
    const { stdout } = await pexec(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`);
    const cols = stdout.trim().split(",");
    return (cols[0] ?? '"?"').replace(/^"|"$/g, "");
  } catch {
    return "?";
  }
}

function dedupe(ports: Port[]): Port[] {
  const seen = new Map<string, Port>();
  for (const p of ports) {
    const key = `${p.port}|${p.pid}`;
    if (!seen.has(key)) seen.set(key, p);
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}
