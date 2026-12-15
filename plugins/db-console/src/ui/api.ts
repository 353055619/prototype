import type { App } from "@modelcontextprotocol/ext-apps";
import type {
  ApprovalAction,
  ApprovalView,
  Cell,
  ChartAgg,
  ChartGranularity,
  ChartResult,
  ChartType,
  ColumnDef,
  ConnectionView,
  CreateTableDef,
  DbType,
  Overview,
  PageRequest,
  PageResult,
  SchemaGraph,
  TableDetail,
  ToolErrorBody,
} from "../shared/types.ts";

/** 服务端返回的错误：message 是给用户看的原因，detail 是数据库原文。 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let app: App | null = null;

export function bindApp(a: App | null): void {
  app = a;
}

export function getApp(): App | null {
  return app;
}

/** 数据库查询在服务端最多跑 25 秒，这里多留一些余量 */
const TIMEOUT_MS = 45_000;

export async function call<T>(name: string, args: object = {}): Promise<T> {
  if (!app) throw new ApiError("no_host", "面板还没连上服务，请重新打开面板。");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError("timeout", "服务没有在限定时间内回应，请重试。")), TIMEOUT_MS);
  });
  try {
    const res = await Promise.race([app.callServerTool({ name, arguments: args as Record<string, unknown> }), timeout]);
    if (res.isError) {
      const body = (res.structuredContent as ToolErrorBody | undefined)?.error;
      const text = res.content.find((c): c is { type: "text"; text: string } => c.type === "text")?.text;
      throw new ApiError(body?.code ?? "error", body?.message ?? text ?? "操作没有成功。", body?.detail);
    }
    return (res.structuredContent ?? {}) as T;
  } finally {
    clearTimeout(timer);
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function errorOf(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError("error", errorMessage(e));
}

/* ------------------------------------------------------------ 结果类型 -- */

export interface DiscoveredFile {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface CheckResult {
  ok: true;
  version: string;
  latencyMs: number;
}

export interface QueryOut {
  columns: string[];
  rows: Record<string, Cell>[];
  truncated: boolean;
  sql: string;
}

export type ExecuteResult = { status: "ok"; results: QueryOut[] } | { status: "approval_required"; approval: ApprovalView };

export interface SaveConnectionInput {
  id?: string;
  name?: string;
  type?: DbType;
  path?: string | null;
  host?: string | null;
  port?: number | string | null;
  user?: string | null;
  /** 不传：保持原密码；空串：清除 */
  password?: string | null;
  databaseName?: string | null;
  ssl?: boolean | null;
}

export interface ChartArgs {
  table: string;
  dimension: string;
  metricColumn: string | null;
  metricAgg: ChartAgg;
  granularity: ChartGranularity | null;
  type: ChartType;
  limit: number;
}

/** 连接 + 库 + 模式：几乎所有工具都带这三个参数 */
export interface Target {
  connection: string;
  database?: string;
  schema?: string;
}

export const target = (connection: string, database: string | null = null, schema: string | null = null): Target => ({
  connection,
  ...(database ? { database } : {}),
  ...(schema ? { schema } : {}),
});

export const api = {
  connections: () => call<{ connections: ConnectionView[] }>("db_list_connections"),
  saveConnection: (input: SaveConnectionInput) =>
    call<{ connection: ConnectionView; connections: ConnectionView[] }>("db_save_connection", { ...input }),
  deleteConnection: (connection: string) => call<{ connections: ConnectionView[] }>("db_delete_connection", { connection }),
  checkConnection: (input: SaveConnectionInput) => call<CheckResult>("db_check_connection", { ...input }),
  testConnection: (t: Target) => call<{ ok: true; version: string; database: string; latencyMs: number }>("db_test_connection", t),
  discoverSqlite: () => call<{ files: DiscoveredFile[]; root: string }>("db_discover_sqlite_files"),
  databases: (connection: string) => call<{ databases: string[] }>("db_list_databases", { connection }),
  schemas: (t: Target) => call<{ schemas: string[] }>("db_list_schemas", t),

  overview: (t: Target) => call<Overview>("db_overview", t),
  describe: (t: Target, table: string) => call<TableDetail>("db_describe_table", { ...t, table }),
  readRows: (t: Target, table: string, req: PageRequest) => call<PageResult>("db_read_rows", { ...t, table, ...req }),
  updateRow: (t: Target, table: string, key: Record<string, Cell>, changes: Record<string, string | null>) =>
    call<{ affected: number }>("db_update_row", { ...t, table, key, changes }),
  insertRow: (t: Target, table: string, values: Record<string, string | null>) =>
    call<{ affected: number; key: Record<string, Cell> | null }>("db_insert_row", { ...t, table, values }),
  deleteRow: (t: Target, table: string, key: Record<string, Cell>) => call<{ affected: number }>("db_delete_row", { ...t, table, key }),
  createTable: (t: Target, def: CreateTableDef) => call<{ sql: string; table: string }>("db_create_table", { ...t, ...def }),
  addColumn: (t: Target, table: string, column: ColumnDef) => call<{ sql: string; table: string; column: string }>("db_add_column", { ...t, table, column }),
  renameColumn: (t: Target, table: string, column: string, to: string) =>
    call<{ sql: string; table: string; column: string; to: string }>("db_rename_column", { ...t, table, column, to }),

  requestApproval: (t: Target, action: ApprovalAction) => call<{ approval: ApprovalView }>("db_request_approval", { ...t, action }),
  resolveApproval: (token: string, approve: boolean) => call<{ approval: ApprovalView }>("db_resolve_approval", { token, approve }),
  pending: () => call<{ approvals: ApprovalView[] }>("db_pending_approvals"),

  graph: (t: Target) => call<SchemaGraph>("db_graph", t),
  chart: (t: Target, args: ChartArgs) => call<ChartResult>("db_chart", { ...t, ...args }),
  execute: (t: Target, sql: string) => call<ExecuteResult>("db_execute", { ...t, sql }),
};
