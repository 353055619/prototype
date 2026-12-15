import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AdapterManager } from "./pool.ts";
import { MacKeychain, MemorySecrets } from "./keychain.ts";
import { ConnectionRegistry, defaultDataDir } from "./registry.ts";
import { ApprovalStore } from "./approvals.ts";
import { createServer } from "./tools.ts";

function log(message: string, detail?: unknown): void {
  // stdout 是 MCP 通道，日志只能走 stderr
  console.error(`[db-console] ${message}`, detail ?? "");
}

// 连接配置放在插件自己的数据目录；密码不在这里，在系统钥匙串。
// 本地预览时可以让密码只放在内存里（DB_CONSOLE_SECRET_STORE=memory），服务一停就没了，不碰钥匙串。
const dataDir = process.env.DB_CONSOLE_DATA_DIR?.trim() || defaultDataDir();
try {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
} catch (e) {
  log("无法创建数据目录，连接将无法保存。", e);
}

const secrets = process.env.DB_CONSOLE_SECRET_STORE === "memory" ? new MemorySecrets() : new MacKeychain();
const registry = new ConnectionRegistry(join(dataDir, "connections.json"), secrets);
const pool = new AdapterManager((id) => registry.password(id));
const approvals = new ApprovalStore();

const here = dirname(fileURLToPath(import.meta.url));
const server = createServer(
  { registry, pool, approvals, workspaceRoot: process.env.ZCODE_WORKSPACE_ROOT?.trim() || process.cwd() },
  join(here, "ui", "panel.html"),
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await pool.close().catch(() => {});
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());
// 宿主关掉管道时退出
process.stdin.once("end", () => void shutdown());
process.on("uncaughtException", (e) => log("未捕获的异常:", e));
process.on("unhandledRejection", (e) => log("未处理的拒绝:", e));

await server.connect(new StdioServerTransport());
log("ready");
