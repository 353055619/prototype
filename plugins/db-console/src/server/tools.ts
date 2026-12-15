import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { cellText, formatBytes, formatCount } from "../shared/format.ts";
import {
  PANEL_URI,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  SURFACE_ID,
  SYSTEM_DATABASES,
  type ApprovalView,
  type Cell,
  type ChartAgg,
  type ChartGranularity,
  type ChartType,
  type ColumnDef,
  type ConnectionView,
  type Risk,
  type StatementOutcome,
} from "../shared/types.ts";
import type { Adapter } from "./adapters/types.ts";
import { ApprovalStore, type ApprovalRecord } from "./approvals.ts";
import { UserError, fail } from "./errors.ts";
import { assessWrite, classifyRead, normalizeSql, renderStatement, splitStatements } from "./guard.ts";
import {
  addColumnSql,
  chart,
  createTableSql,
  deleteRow,
  dropColumnSql,
  dropDatabaseSql,
  dropTableSql,
  insertRow,
  overview,
  queryRows,
  readPage,
  renameColumnSql,
  runStatements,
  schemaGraph,
  statementHead,
  truncateSql,
  updateRow,
} from "./ops.ts";
import type { AdapterManager } from "./pool.ts";
import { ConnectionRegistry, toRecord, type ConnectionInput } from "./registry.ts";

export interface Services {
  registry: ConnectionRegistry;
  pool: AdapterManager;
  approvals: ApprovalStore;
  workspaceRoot: string;
}

type Both = ["model", "app"];
type AppOnly = ["app"];

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/** 工具的界面归属：面板页面 + 会话面板；openPanel 为真时宿主会自动打开侧栏 */
function meta(visibility: Both | AppOnly, openPanel = false): Record<string, unknown> {
  return {
    ui: { resourceUri: PANEL_URI, surface: SURFACE_ID, visibility },
    // 宿主只从这个兼容键读取“自动打开侧栏”的偏好
    ...(openPanel ? { "openai/ui": { preferredModelDisplayMode: "fullscreen" } } : {}),
  };
}

const MAX_TEXT = 24_000;

function ok(structured: Record<string, unknown>, text: string): CallToolResult {
  return { content: [{ type: "text", text: text.slice(0, MAX_TEXT) }], structuredContent: structured };
}

function errorResult(e: unknown): CallToolResult {
  if (e instanceof UserError) {
    const detail = e.detail ? { detail: e.detail } : {};
    return {
      isError: true,
      content: [{ type: "text", text: [e.message, e.detail].filter(Boolean).join("\n") }],
      structuredContent: { error: { code: e.code, message: e.message, ...detail } },
    };
  }
  console.error("[db-console] 未预期的错误:", e);
  return {
    isError: true,
    content: [{ type: "text", text: "发生了未预期的错误。" }],
    structuredContent: { error: { code: "internal", message: "发生了未预期的错误。" } },
  };
}

async function run(fn: () => Promise<Record<string, unknown>>, text?: (r: Record<string, unknown>) => string): Promise<CallToolResult> {
  try {
    const data = await fn();
    return ok(data, text ? text(data) : "");
  } catch (e) {
    return errorResult(e);
  }
}

const esc = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function mdTable(columns: string[], rows: Array<Record<string, Cell>>): string {
  if (!rows.length) return "（0 行）";
  const lines = [`| ${columns.map(esc).join(" | ")} |`, `|${columns.map(() => " --- ").join("|")}|`];
  let length = lines.join("\n").length;
  for (const r of rows) {
    const line = `| ${columns.map((c) => esc(cellText(r[c]))).join(" | ")} |`;
    if (length + line.length > MAX_TEXT) return `${lines.join("\n")}\n（内容过长，已省略后面的行，请缩小查询范围）`;
    lines.push(line);
    length += line.length;
  }
  return lines.join("\n");
}

function defaultSchema(a: Adapter): string {
  if (a.type === "postgres") return "public";
  if (a.type === "sqlite") return "main";
  return a.database;
}

async function openTarget(s: Services, id: string, database?: string, schema?: string) {
  const conn = s.registry.get(id);
  const a = await s.pool.open(conn, database);
  return { conn, a, schema: schema?.trim() || defaultSchema(a) };
}

function connectionLine(c: ConnectionView): string {
  const target = c.type === "sqlite" ? c.path : `${c.host}:${c.port}/${c.database ?? ""}`;
  const password = c.type === "sqlite" ? "" : c.hasPassword ? "" : "，未存密码";
  return `- ${c.id}  ${c.name}  (${c.type} ${target}${password})`;
}

const highest = (risks: Risk[]): Risk => (risks.includes("high") ? "high" : "medium");

type Tokens = Parameters<typeof classifyRead>[0];

/** 语句分级之后执行的只读查询 */
async function readOne(a: Adapter, tokens: Tokens, maxRows: number) {
  const verdict = classifyRead(tokens, a.type);
  if (!verdict.ok) fail(verdict.code, verdict.message);
  return queryRows(a, renderStatement(tokens), statementHead(tokens), maxRows);
}

/* ------------------------------------------------------------ schemas -- */

const connection = z.string().min(1).describe("Connection id from db_list_connections");
const database = z.string().optional().describe("Database to use; defaults to the connection's database");
const schema = z.string().optional().describe("Schema (PostgreSQL) or database (MySQL); defaults to public / main / current");
const tableArg = z.string().min(1).describe("Table name");
const target = { connection, database, schema } as const;

const cellSchema = z.object({
  k: z.enum(["null", "num", "str", "bool", "dt", "bin", "obj"]),
  v: z.unknown().optional(),
  size: z.number().optional(),
  truncated: z.boolean().optional(),
});

const genericTypes = ["integer", "bigint", "smallint", "real", "decimal", "text", "varchar", "boolean", "date", "datetime", "timestamp", "time", "json", "blob", "uuid"] as const;

const columnDef: z.ZodType<ColumnDef> = z.object({
  name: z.string().min(1),
  type: z.enum(genericTypes),
  length: z.number().int().positive().nullable(),
  precision: z.number().int().positive().nullable(),
  scale: z.number().int().min(0).nullable(),
  nullable: z.boolean(),
  primaryKey: z.boolean(),
  defaultKind: z.enum(["none", "value", "now", "uuid"]),
  defaultText: z.string().nullable(),
});

const saveInput = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(100),
  type: z.enum(["sqlite", "postgres", "mysql"]),
  path: z.string().nullable().optional(),
  host: z.string().nullable().optional(),
  port: z.union([z.number(), z.string()]).nullable().optional(),
  user: z.string().nullable().optional(),
  password: z.string().nullable().optional().describe("Omit to keep the stored password; empty string clears it"),
  databaseName: z.string().nullable().optional(),
  ssl: z.boolean().nullable().optional(),
});

const probeInput = saveInput.extend({
  name: z.string().max(100).nullable().optional(),
  type: z.enum(["sqlite", "postgres", "mysql"]).optional(),
});

const approvalAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sql"), sql: z.string().min(1) }),
  z.object({ type: z.literal("dropTable"), table: z.string().min(1) }),
  z.object({ type: z.literal("truncateTable"), table: z.string().min(1) }),
  z.object({ type: z.literal("dropColumn"), table: z.string().min(1), column: z.string().min(1) }),
  z.object({ type: z.literal("dropDatabase"), database: z.string().min(1) }),
]);

/* ------------------------------------------------------------- sqlite -- */

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", ".zcode", "dist", "build", "out", ".next", ".nuxt", "coverage",
  "__pycache__", ".venv", "venv", ".cache", ".pnpm", "DerivedData",
]);
const SQLITE_EXT = new Set([".db", ".sqlite", ".sqlite3"]);

function isSqliteFile(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(16);
    return readSync(fd, buf, 0, 16, 0) === 16 && buf.toString("latin1") === "SQLite format 3\u0000";
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** 在工作区里找 SQLite 文件，最深四层，按最近修改排序 */
function discoverSqliteFiles(root: string, limit = 40): Array<{ path: string; name: string; sizeBytes: number; modifiedAt: string }> {
  const found: Array<{ path: string; sizeBytes: number; mtime: number }> = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (stack.length && visited < 4000 && found.length < 400) {
    const item = stack.pop();
    if (!item) break;
    visited++;
    let entries;
    try {
      entries = readdirSync(item.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(item.dir, e.name);
      if (e.isDirectory()) {
        if (item.depth < 4 && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push({ dir: full, depth: item.depth + 1 });
      } else if (e.isFile() && SQLITE_EXT.has(extname(e.name).toLowerCase())) {
        try {
          const st = statSync(full);
          if (st.size >= 4096) found.push({ path: full, sizeBytes: st.size, mtime: st.mtimeMs });
        } catch {
          // 读不到就跳过
        }
      }
    }
  }
  return found
    .filter((f) => isSqliteFile(f.path))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((f) => ({ path: f.path, name: basename(f.path), sizeBytes: f.sizeBytes, modifiedAt: new Date(f.mtime).toISOString() }));
}

/* ---------------------------------------------------------- approvals -- */

/** 确认之后才执行：所有危险 SQL 的唯一执行入口 */
async function executeApproval(s: Services, rec: ApprovalRecord): Promise<StatementOutcome[]> {
  const conn = s.registry.get(rec.connectionId);
  if (rec.action.type === "dropDatabase") {
    // 不能删自己正连着的库：先放掉指向它的连接，再从维护库上执行
    await s.pool.close(conn.id);
    const maintenance = await s.pool.openMaintenance(conn);
    try {
      await maintenance.dropDatabase(rec.action.database);
    } finally {
      await maintenance.close().catch(() => {});
    }
    return [{ affected: 0, detail: `已删除数据库 ${rec.action.database}` }];
  }
  const a = await s.pool.open(conn, rec.database);
  const out = await runStatements(a, rec.statements, rec.heads);
  if (rec.action.type === "truncateTable" && conn.type === "sqlite") {
    // 清空后把自增计数归零；表没用 AUTOINCREMENT 时没有 sqlite_sequence，忽略
    await a.run("DELETE FROM sqlite_sequence WHERE name = ?", [rec.action.table]).catch(() => {});
  }
  return out;
}

const view = (rec: ReturnType<ApprovalStore["create"]>): ApprovalView => ApprovalStore.toView(rec);

/* ------------------------------------------------------------- server -- */

export function createServer(s: Services, panelFile: string): McpServer {
  const server = new McpServer(
    { name: PLUGIN_NAME, version: PLUGIN_VERSION },
    { capabilities: { resources: { listChanged: false }, tools: { listChanged: false } } },
  );

  /* -- 对 Agent 与面板都可见 ------------------------------------------------ */

  server.registerTool(
    "db_open_dashboard",
    {
      description:
        "Open the Database Console sidebar panel for the user and list the saved connections. " +
        "Call this when the user asks to open, show or manage databases visually.",
      inputSchema: {},
      annotations: READ,
      _meta: meta(["model", "app"], true),
    },
    async () =>
      run(async () => {
        const connections = await s.registry.list();
        return { connections, hint: connections.length ? undefined : "尚无连接：请在面板里新建一个。" };
      }, (r) => {
        const list = r.connections as ConnectionView[];
        return [`已请求打开「数据库看板」侧栏面板。`, ...list.map(connectionLine)].join("\n");
      }),
  );

  server.registerTool(
    "db_list_connections",
    {
      description: "List saved database connections (SQLite / PostgreSQL / MySQL). Passwords are never returned.",
      inputSchema: {},
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async () =>
      run(async () => ({ connections: await s.registry.list() }), (r) =>
        ((r.connections as ConnectionView[]).map(connectionLine).join("\n")) || "还没有保存任何连接。",
      ),
  );

  server.registerTool(
    "db_test_connection",
    {
      description: "Check that a saved connection can reach its database; returns the server version and latency.",
      inputSchema: { ...target },
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async ({ connection, database }) =>
      run(async () => {
        const { a } = await openTarget(s, connection, database);
        const started = Date.now();
        const version = await a.serverVersion();
        return { ok: true, version, database: a.type === "sqlite" ? basename(a.database) : a.database, latencyMs: Date.now() - started };
      }, (r) => `连接正常：${String(r.database)}，版本 ${String(r.version)}，耗时 ${String(r.latencyMs)} 毫秒。`),
  );

  server.registerTool(
    "db_list_tables",
    {
      description: "List tables and views with kind, estimated row count and size, plus overall database metrics.",
      inputSchema: { ...target },
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async ({ connection, database, schema }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        return { ...(await overview(a, sch)) };
      }, (r) => {
        const tables = r.tables as Array<{ name: string; kind: string; rows: number | null; sizeBytes: number | null }>;
        const head = `${String(r.database)} / ${String(r.schema)}：${String(r.tableCount)} 张表，${String(r.viewCount)} 个视图，约 ${formatCount(r.totalRows as number | null)} 行，${formatBytes(r.databaseSizeBytes as number | null)}`;
        return [head, ...tables.map((t) => `- ${t.name}  ${t.kind}  ${formatCount(t.rows)} 行  ${formatBytes(t.sizeBytes)}`)].join("\n");
      }),
  );

  server.registerTool(
    "db_describe_table",
    {
      description: "Describe a table: columns with types, nullability, defaults, primary keys, and foreign keys in both directions.",
      inputSchema: { ...target, table: tableArg },
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async ({ connection, database, schema, table }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        return { ...(await a.describeTable(sch, table)) };
      }, (r) => {
        const cols = r.columns as Array<{ name: string; type: string; nullable: boolean; default: string | null; primaryKey: boolean }>;
        const fks = r.foreignKeys as Array<{ column: string; refTable: string; refColumn: string }>;
        const lines = cols.map((c) => `- ${c.name} ${c.type}${c.primaryKey ? " PK" : ""}${c.nullable ? "" : " NOT NULL"}${c.default ? ` = ${c.default}` : ""}`);
        for (const f of fks) lines.push(`- FK: ${f.column} → ${f.refTable}.${f.refColumn}`);
        return `${String(r.schema)}.${String(r.name)} (${String(r.kind)}，${cols.length} 个字段\n${lines.join("\n")}`;
      }),
  );

  server.registerTool(
    "db_query",
    {
      description:
        "Run ONE read-only SQL statement (SELECT / WITH / SHOW / DESCRIBE / EXPLAIN). It executes on a database-level read-only session. " +
        "Returns at most maxRows rows. For writes use db_execute, which requires the user's confirmation in the panel.",
      inputSchema: { ...target, sql: z.string().min(1).describe("A single read-only statement"), maxRows: z.number().int().min(1).max(200).default(100) },
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async ({ connection, database, sql, maxRows }) =>
      run(async () => {
        const { a } = await openTarget(s, connection, database);
        const list = splitStatements(normalizeSql(sql, a.type));
        if (list.length !== 1) fail("multi_statement", list.length === 0 ? "没有要执行的 SQL。" : `只允许一条语句，这里收到了 ${list.length} 条。`);
        const out = await readOne(a, list[0] ?? [], maxRows);
        return { columns: out.columns, rows: out.rows, rowCount: out.rows.length, truncated: out.truncated, sql: out.sql };
      }, (r) =>
        [mdTable(r.columns as string[], r.rows as Array<Record<string, Cell>>), (r.truncated as boolean) ? `（结果超过上限，只显示前 ${String(r.rowCount)} 行，请加条件或 LIMIT）` : ""]
          .filter(Boolean)
          .join("\n"),
      ),
  );

  server.registerTool(
    "db_execute",
    {
      description:
        "Execute a write statement (INSERT / UPDATE / DELETE / DDL) on a saved connection. " +
        "Nothing runs yet: the statement is queued and the sidebar panel opens so the user can approve or reject it. " +
        "Tell the user to confirm in the Database Console panel, then check db_pending_approvals for the outcome. " +
        "Do not resubmit the same statement while it is pending. Read-only statements passed here simply run and return rows.",
      inputSchema: { ...target, sql: z.string().min(1).describe("The statement(s) to execute") },
      annotations: WRITE,
      _meta: meta(["model", "app"], true),
    },
    async ({ connection, database, sql }) =>
      run(async () => {
        const { conn, a } = await openTarget(s, connection, database);
        const list = splitStatements(normalizeSql(sql, a.type));
        if (!list.length) fail("empty_sql", "没有要执行的 SQL。");
        const verdicts = list.map((t) => classifyRead(t, a.type));
        if (verdicts.every((v) => v.ok)) {
          const results: Array<{ columns: string[]; rows: Array<Record<string, Cell>>; truncated: boolean; sql: string }> = [];
          for (const t of list) results.push(await readOne(a, t, 100));
          return { status: "ok", results };
        }
        const items = list.map((t, i) => ({ tokens: t, text: renderStatement(t), ok: verdicts[i]?.ok ?? false }));
        const writes = items.filter((x) => !x.ok);
        const risk = highest(writes.map((x) => assessWrite(x.tokens).risk));
        const first = assessWrite(writes[0]?.tokens ?? []).title;
        const title = writes.length === 1 ? first : `${writes.length} 条写语句，首条：${first}`;
        const rec = s.approvals.create({
          connectionId: conn.id,
          connectionName: conn.name,
          database: a.type === "sqlite" ? null : a.database,
          origin: "agent",
          title,
          risk,
          statements: list.map((t) => renderStatement(t)),
          heads: list.map((t) => statementHead(t)),
          confirmText: null,
          action: { type: "sql", sql },
        });
        return { status: "approval_required", approval: view(rec) };
      }, (r) => {
        if (r.status === "ok") {
          return (r.results as Array<{ columns: string[]; rows: Array<Record<string, Cell>> }>).map((x) => mdTable(x.columns, x.rows)).join("\n\n");
        }
        const a = r.approval as ApprovalView;
        return [
          "这条写操作还没有执行：需要用户在「数据库看板」侧栏面板里确认。",
          `待确认：${a.title}`,
          `连接：${a.connectionName}${a.database ? ` / ${a.database}` : ""}`,
          `要执行的语句：\n${a.statements.map((x) => "  " + x).join("\n")}`,
          "已请求打开面板。请提醒用户在面板里点「确认执行」或「拒绝」（10 分钟内有效），随后用 db_pending_approvals 查看结果，不要重复提交。",
        ].join("\n");
      }),
  );

  server.registerTool(
    "db_pending_approvals",
    {
      description: "List write operations waiting for the user's confirmation in the panel, and recently resolved ones with their outcome.",
      inputSchema: {},
      annotations: READ,
      _meta: meta(["model", "app"]),
    },
    async () =>
      run(async () => ({ approvals: s.approvals.list().map(ApprovalStore.toView) }), (r) => {
        const list = r.approvals as ApprovalView[];
        if (!list.length) return "没有待确认的写操作。";
        return list
          .map((a) => {
            const tail =
              a.status === "approved" ? `已执行：${a.result?.detail ?? ""}`
              : a.status === "rejected" ? "用户已拒绝"
              : a.status === "failed" ? `执行失败：${a.error ?? ""}`
              : a.status === "expired" ? "已过期"
              : "等待用户确认";
            return `- [${a.status}] ${a.title}（${a.connectionName}）— ${tail}`;
          })
          .join("\n");
      }),
  );

  /* -- 仅面板可见 ---------------------------------------------------------- */

  server.registerTool(
    "db_save_connection",
    {
      description: "Create or update a saved connection. Panel only. The password goes to the OS keychain and is never stored in a file.",
      inputSchema: saveInput.shape,
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ databaseName, ...input }) =>
      run(async () => {
        const saved = await s.registry.save({ ...input, database: databaseName } as ConnectionInput);
        await s.pool.close(saved.id);
        return { connection: saved, connections: await s.registry.list() };
      }),
  );

  server.registerTool(
    "db_delete_connection",
    {
      description: "Remove a saved connection and its stored password. Panel only.",
      inputSchema: { connection },
      annotations: DESTRUCTIVE,
      _meta: meta(["app"]),
    },
    async ({ connection: id }) =>
      run(async () => {
        await s.pool.close(id);
        await s.registry.remove(id);
        return { connections: await s.registry.list() };
      }),
  );

  server.registerTool(
    "db_check_connection",
    {
      description:
        "Try to connect with settings that are not saved yet and return the server version and latency; nothing is stored. " +
        "Pass id to test a saved connection with a few fields changed; omit password to use the stored one. Panel only.",
      inputSchema: probeInput.shape,
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ databaseName, password, ...input }) =>
      run(async () => {
        const existing = input.id ? s.registry.get(input.id) : null;
        // 空串表示不带密码；没传表示沿用已保存的密码
        const secret = password !== undefined && password !== null ? password : existing ? await s.registry.password(existing.id) : null;
        const a = await s.pool.probe(toRecord({ ...input, database: databaseName } as ConnectionInput, existing), secret);
        try {
          const started = Date.now();
          const version = await a.serverVersion();
          return { ok: true, version, latencyMs: Date.now() - started };
        } finally {
          await a.close().catch(() => {});
        }
      }),
  );

  server.registerTool(
    "db_discover_sqlite_files",
    {
      description: "Find SQLite database files in the workspace. Panel only.",
      inputSchema: {},
      annotations: READ,
      _meta: meta(["app"]),
    },
    async () => run(async () => ({ files: discoverSqliteFiles(s.workspaceRoot), root: s.workspaceRoot })),
  );

  server.registerTool(
    "db_list_databases",
    {
      description: "List databases reachable through a connection. Panel only.",
      inputSchema: { connection },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection: id }) =>
      run(async () => {
        const { a } = await openTarget(s, id);
        return { databases: await a.listDatabases() };
      }),
  );

  server.registerTool(
    "db_list_schemas",
    {
      description: "List the schemas in the current database (PostgreSQL); SQLite returns main. Panel only.",
      inputSchema: { connection, database },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection: id, database }) =>
      run(async () => {
        const a = await s.pool.open(s.registry.get(id), database ?? undefined);
        return { schemas: a.type === "sqlite" ? ["main"] : await a.listSchemas() };
      }),
  );

  server.registerTool(
    "db_overview",
    {
      description: "Dashboard data for one database: metrics and the table list. Panel only.",
      inputSchema: { ...target },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        return { ...(await overview(a, sch)) };
      }),
  );

  server.registerTool(
    "db_read_rows",
    {
      description: "Read one page of a table's rows with optional sorting and keyword filter. Panel only.",
      inputSchema: {
        ...target,
        table: tableArg,
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(200).default(50),
        sort: z.string().nullable().default(null),
        dir: z.enum(["asc", "desc"]).default("asc"),
        filter: z.string().max(200).nullable().default(null),
      },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, ...req }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        return { ...(await readPage(a, table, detail, req)) };
      }),
  );

  server.registerTool(
    "db_update_row",
    {
      description: "Update one row by its key. Values arrive as text and are parsed by column type. Panel only.",
      inputSchema: {
        ...target,
        table: tableArg,
        key: z.record(z.string(), cellSchema),
        changes: z.record(z.string(), z.string().nullable()),
      },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, key, changes }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        return updateRow(a, table, detail, key as Record<string, Cell>, changes);
      }),
  );

  server.registerTool(
    "db_insert_row",
    {
      description: "Insert one row. Values arrive as text and are parsed by column type. Panel only.",
      inputSchema: { ...target, table: tableArg, values: z.record(z.string(), z.string().nullable()) },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, values }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        return insertRow(a, table, detail, values);
      }),
  );

  server.registerTool(
    "db_delete_row",
    {
      description: "Delete one row by its key. Panel only.",
      inputSchema: { ...target, table: tableArg, key: z.record(z.string(), cellSchema) },
      annotations: DESTRUCTIVE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, key }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        return deleteRow(a, table, detail, key as Record<string, Cell>);
      }),
  );

  server.registerTool(
    "db_create_table",
    {
      description: "Create a table from column definitions. Panel only.",
      inputSchema: { ...target, table: z.string().min(1), columns: z.array(columnDef).min(1), autoIncrementPk: z.boolean().default(false) },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, columns, autoIncrementPk }) =>
      run(async () => {
        const { a } = await openTarget(s, connection, database, schema);
        const sql = createTableSql(a.dialect, { table, columns, autoIncrementPk });
        await a.run(sql);
        return { sql, table: table.trim() };
      }),
  );

  server.registerTool(
    "db_add_column",
    {
      description: "Add a column to an existing table. Panel only.",
      inputSchema: { ...target, table: tableArg, column: columnDef },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, column }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        if (detail.columns.some((c) => c.name === column.name.trim())) fail("conflict", `字段「${column.name}」已经存在。`);
        if (!column.nullable && column.defaultKind === "none") {
          const info = (await a.listTables(sch)).find((t) => t.name === table);
          if (info && (info.rows ?? 0) > 0) fail("bad_input", "表里已经有数据，新增必填字段需要给它一个默认值。");
        }
        const sql = addColumnSql(a.dialect, table, column);
        await a.run(sql);
        return { sql, table, column: column.name.trim() };
      }),
  );

  server.registerTool(
    "db_rename_column",
    {
      description: "Rename a column. Panel only.",
      inputSchema: { ...target, table: tableArg, column: z.string().min(1), to: z.string().min(1) },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, column, to }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const detail = await a.describeTable(sch, table);
        if (!detail.columns.some((c) => c.name === column)) fail("not_found", `字段「${column}」不存在。`);
        if (detail.columns.some((c) => c.name === to.trim())) fail("conflict", `字段「${to.trim()}」已经存在。`);
        const sql = renameColumnSql(a.dialect, table, column, to);
        await a.run(sql);
        return { sql, table, column, to: to.trim() };
      }),
  );

  server.registerTool(
    "db_request_approval",
    {
      description:
        "Queue a dangerous operation (drop table / truncate / drop column / drop database / custom write SQL) for the user's confirmation. " +
        "Returns the exact statements that will run. Nothing executes until db_resolve_approval is called with approve=true. Panel only.",
      inputSchema: { connection, database, schema, action: approvalAction },
      annotations: WRITE,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, action }) =>
      run(async () => {
        const { conn, a, schema: sch } = await openTarget(s, connection, database, schema);
        const base = { connectionId: conn.id, connectionName: conn.name, database: a.type === "sqlite" ? null : a.database, origin: "panel" as const, confirmText: null };
        const label = (name: string): string => (a.type === "postgres" || a.type === "mysql" ? `${sch}.${name}` : name);

        if (action.type === "sql") {
          const list = splitStatements(normalizeSql(action.sql, a.type));
          if (!list.length) fail("empty_sql", "没有要执行的 SQL。");
          if (list.some((t) => classifyRead(t, a.type).ok)) fail("bad_input", "里面混有查询语句。查询不需要确认，请把查询和写操作分开执行。");
          const assessments = list.map((t) => assessWrite(t));
          const risk = highest(assessments.map((x) => x.risk));
          const title = assessments.length === 1 ? assessments[0]?.title ?? "写操作" : `${assessments.length} 条写语句，首条：${assessments[0]?.title ?? ""}`;
          return { approval: view(s.approvals.create({ ...base, title, risk, statements: list.map(renderStatement), heads: list.map(statementHead), action })) };
        }

        if (action.type === "dropDatabase") {
          const name = action.database.trim();
          if ((SYSTEM_DATABASES[conn.type] ?? []).includes(name)) fail("denied", `「${name}」是系统库，不能删除。`);
          const list = await a.listDatabases();
          if (!list.includes(name)) fail("not_found", `数据库「${name}」不存在。`);
          const rec = s.approvals.create({ ...base, database: null, title: `删除数据库 ${name}`, risk: "high", statements: [dropDatabaseSql(a.dialect, name)], heads: [], confirmText: name, action: { type: "dropDatabase", database: name } });
          return { approval: view(rec) };
        }

        const name = action.table.trim();
        const detail = await a.describeTable(sch, name);
        if (action.type === "dropTable") {
          const rec = s.approvals.create({ ...base, title: `删除表 ${label(name)}`, risk: "high", statements: dropTableSql(a.dialect, name), heads: [], confirmText: null, action: { type: "dropTable", table: name } });
          return { approval: view(rec) };
        }
        if (action.type === "truncateTable") {
          if (detail.kind !== "table") fail("readonly", "视图不能清空。");
          const rec = s.approvals.create({ ...base, title: `清空表 ${label(name)}`, risk: "high", statements: truncateSql(a.dialect, name), heads: [], confirmText: null, action: { type: "truncateTable", table: name } });
          return { approval: view(rec) };
        }
        const col = action.column.trim();
        if (!detail.columns.some((c) => c.name === col)) fail("not_found", `字段「${col}」不存在。`);
        const rec = s.approvals.create({ ...base, title: `删除字段 ${label(name)}.${col}`, risk: "high", statements: [dropColumnSql(a.dialect, name, col)], heads: [], confirmText: null, action: { type: "dropColumn", table: name, column: col } });
        return { approval: view(rec) };
      }),
  );

  server.registerTool(
    "db_resolve_approval",
    {
      description: "Approve or reject a queued dangerous operation. Approving executes the exact statements that were shown. Panel only.",
      inputSchema: { token: z.string().min(1), approve: z.boolean() },
      annotations: DESTRUCTIVE,
      _meta: meta(["app"]),
    },
    async ({ token, approve }) =>
      run(async () => {
        const rec = await s.approvals.resolve(token, approve, (r) => executeApproval(s, r));
        return { approval: ApprovalStore.toView(rec) };
      }),
  );

  server.registerTool(
    "db_graph",
    {
      description: "Tables with primary keys plus all foreign keys of a schema, for the relationship diagram. Panel only.",
      inputSchema: { ...target },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        return { ...(await schemaGraph(a, sch)) };
      }),
  );

  server.registerTool(
    "db_chart",
    {
      description: "Aggregate one table for a chart: group by a dimension and count or summarize a numeric column. Panel only.",
      inputSchema: {
        ...target,
        table: tableArg,
        dimension: z.string().min(1),
        metricColumn: z.string().nullable().default(null),
        metricAgg: z.enum(["sum", "avg", "min", "max"]).default("sum"),
        granularity: z.enum(["day", "month", "year"]).nullable().default(null),
        type: z.enum(["bar", "line", "pie"]).default("bar"),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: READ,
      _meta: meta(["app"]),
    },
    async ({ connection, database, schema, table, dimension, metricColumn, metricAgg, granularity, type, limit }) =>
      run(async () => {
        const { a, schema: sch } = await openTarget(s, connection, database, schema);
        const spec = { table, dimension, metric: { column: metricColumn, agg: metricAgg as ChartAgg }, granularity: granularity as ChartGranularity | null, type: type as ChartType, limit };
        return { ...(await chart(a, sch, table, spec)) };
      }),
  );

  /* -- 面板页面 ------------------------------------------------------------ */

  server.registerResource("panel", PANEL_URI, { mimeType: "text/html;profile=mcp-app" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(panelFile, "utf8") }],
  }));

  return server;
}
