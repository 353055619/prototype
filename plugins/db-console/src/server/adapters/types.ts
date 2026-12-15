import type { ColumnInfo, DbType, OwnedKey, TableDetail, TableInfo } from "../../shared/types.ts";
import type { Dialect } from "../dialect.ts";

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
}

export interface ExecResult {
  affected: number;
  /** 带 RETURNING 或驱动给出结果时才有 */
  columns?: string[];
  rows?: unknown[][];
  /** 自增主键最后插入的值 */
  insertId?: number | string | null;
}

/** 写事务里可用的执行句柄 */
export interface Session {
  run(sql: string, params?: unknown[]): Promise<ExecResult>;
}

export interface TableColumns {
  table: string;
  columns: ColumnInfo[];
}

export interface Adapter extends Session {
  readonly type: DbType;
  readonly dialect: Dialect;
  /** 当前连到的库；SQLite 是文件路径 */
  readonly database: string;

  /** 只读会话里跑一条查询 */
  read(sql: string, params?: unknown[]): Promise<QueryResult>;
  /** 写会话里跑一条语句 */
  run(sql: string, params?: unknown[]): Promise<ExecResult>;
  transaction<T>(fn: (tx: Session) => Promise<T>): Promise<T>;

  serverVersion(): Promise<string>;
  listDatabases(): Promise<string[]>;
  listSchemas(): Promise<string[]>;
  listTables(schema: string): Promise<TableInfo[]>;
  describeTable(schema: string, table: string): Promise<TableDetail>;
  /** 某个模式里所有表的字段，供关系图使用 */
  listColumns(schema: string): Promise<TableColumns[]>;
  /** 某个模式里全部外键（带着引用方的表名），供关系图使用 */
  listForeignKeys(schema: string): Promise<OwnedKey[]>;
  databaseSize(): Promise<number | null>;
  dropDatabase(name: string): Promise<void>;
  close(): Promise<void>;
}
