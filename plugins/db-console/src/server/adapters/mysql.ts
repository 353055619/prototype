import mysql from "mysql2/promise";
import type { FieldPacket, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { ColumnInfo, ForeignKeyInfo, TableDetail, TableInfo } from "../../shared/types.ts";
import { dialectOf } from "../dialect.ts";
import { UserError, dbError, fail } from "../errors.ts";
import { assertReadStatement } from "../guard.ts";
import type { Adapter, ExecResult, QueryResult, Session, TableColumns } from "./types.ts";

const D = "mysql";
const QUERY_TIMEOUT_MS = 20_000;
const SYSTEM_SCHEMAS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);

interface FkRow extends ForeignKeyInfo {
  owner: string;
}

type Outcome = [RowDataPacket[] | ResultSetHeader, FieldPacket[]];

async function guard<T>(fallback: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw dbError(D, e, fallback);
  }
}

function execResult(rows: unknown): ExecResult {
  const r = rows as Partial<ResultSetHeader>;
  return { affected: Number(r.affectedRows ?? 0), insertId: r.insertId === undefined || r.insertId === null ? null : String(r.insertId) };
}

/**
 * 取出一条连接，在一个只读事务里跑查询。
 * 只读必须是事务级的：SET SESSION TRANSACTION READ ONLY 会跟着连接留在连接池里，
 * 之后拿到这条连接的写操作也会被拒绝。
 * 即使分级被绕过，数据库也会拒绝在这个事务里写入。
 */
async function readOnlyQuery(pool: mysql.Pool, sql: string, params: unknown[] = []): Promise<QueryResult> {
  assertReadStatement(sql);
  const conn = await pool.getConnection();
  try {
    await conn.query("START TRANSACTION READ ONLY");
    await conn.query(`SET SESSION max_execution_time = ${QUERY_TIMEOUT_MS}`);
    const [rows, fields] = (await conn.query({ sql, values: params as never[], rowsAsArray: true })) as Outcome;
    const columns = fields.map((f) => f.name);
    const list = rows as unknown[];
    return {
      columns,
      rows: list.map((r) => (Array.isArray(r) ? r : columns.map((c) => (r as Record<string, unknown>)[c]))),
    };
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw dbError(D, e, "MySQL 查询失败。");
  } finally {
    // 结束只读事务、把超时恢复默认，连接还回去时和取出来时一样
    await conn.query("ROLLBACK").catch(() => {});
    await conn.query("SET SESSION max_execution_time = DEFAULT").catch(() => {});
    conn.release();
  }
}

export function openMysql(target: {
  host: string;
  port: number;
  user: string;
  password: string | null;
  /** 用 TLS 连接，不校验证书 */
  ssl: boolean;
  database: string | null;
}): Adapter {
  const d = dialectOf("mysql");
  const pool = mysql.createPool({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password ?? undefined,
    database: target.database ?? undefined,
    ssl: target.ssl ? { rejectUnauthorized: false } : undefined,
    // MySQL 8 的 caching_sha2_password 在不加密的连接上要取服务器公钥来握手。
    // 加密连接不需要；只有用户明确关掉加密时才允许，否则驱动会直接拒绝连接。
    allowPublicKeyRetrieval: !target.ssl,
    connectionLimit: 3,
    queueLimit: 50,
    waitForConnections: true,
    connectTimeout: 8_000,
    enableKeepAlive: true,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    charset: "utf8mb4",
    // 一条 query 只跑一条语句，数据库层面挡住多语句
    multipleStatements: false,
  });

  const session = (executor: mysql.PoolConnection | mysql.Pool): Session => ({
    run: (sql, params = []) =>
      guard("MySQL 执行失败。", async () => execResult((await executor.query(sql, params as never[]))[0])),
  });

  /** 某个模式里全部表的字段，一次取回 */
  const columnRows = (schema: string): Promise<TableColumns[]> =>
    guard("读取表结构失败。", async () => {
      const r = await readOnlyQuery(pool, `SELECT table_name, column_name, column_type, is_nullable, column_default, column_key, extra FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position`, [schema]);
      const byTable = new Map<string, ColumnInfo[]>();
      for (const row of r.rows) {
        const list = byTable.get(String(row[0])) ?? [];
        list.push({
          name: String(row[1]),
          type: String(row[2]),
          nullable: String(row[3]) === "YES",
          default: row[4] === null || row[4] === undefined ? null : String(row[4]),
          primaryKey: row[5] === "PRI",
          autoIncrement: String(row[6] ?? "").includes("auto_increment"),
        });
        byTable.set(String(row[0]), list);
      }
      return [...byTable].map(([table, columns]): TableColumns => ({ table, columns }));
    });

  const fkRows = (schema: string): Promise<FkRow[]> =>
    guard("读取外键失败。", async () => {
      const r = await readOnlyQuery(
        pool,
        `SELECT constraint_name, table_name, column_name, referenced_table_schema, referenced_table_name, referenced_column_name
           FROM information_schema.key_column_usage
          WHERE table_schema = ? AND referenced_table_name IS NOT NULL
          ORDER BY table_name, constraint_name, ordinal_position`,
        [schema],
      );
      return r.rows.map((row) => ({
        name: String(row[0]),
        owner: String(row[1]),
        column: String(row[2]),
        refSchema: String(row[3]),
        refTable: String(row[4]),
        refColumn: String(row[5]),
      }));
    });

  return {
    type: "mysql",
    dialect: d,
    database: target.database ?? "",

    read: (sql, params = []) => readOnlyQuery(pool, sql, params),
    run: (sql, params = []) => session(pool).run(sql, params),

    async transaction<T>(fn: (tx: Session) => Promise<T>) {
      const conn = await pool.getConnection();
      try {
        await conn.query("START TRANSACTION");
        const out = await fn(session(conn));
        await conn.query("COMMIT");
        return out;
      } catch (e) {
        await conn.query("ROLLBACK").catch(() => {});
        if (e instanceof UserError) throw e;
        throw dbError(D, e, "MySQL 执行失败。");
      } finally {
        conn.release();
      }
    },

    serverVersion: async () => {
      const r = await readOnlyQuery(pool, "SELECT VERSION()");
      return String(r.rows[0]?.[0] ?? "");
    },

    listDatabases: async () => {
      const r = await readOnlyQuery(pool, "SELECT schema_name FROM information_schema.schemata ORDER BY schema_name");
      return r.rows.map((x) => String(x[0])).filter((n) => !SYSTEM_SCHEMAS.has(n));
    },

    listSchemas: async () => {
      const r = await readOnlyQuery(pool, "SELECT schema_name FROM information_schema.schemata ORDER BY schema_name");
      return r.rows.map((x) => String(x[0])).filter((n) => !SYSTEM_SCHEMAS.has(n));
    },

    listTables: async (schema) =>
      guard("读取表列表失败。", async () => {
        const r = await readOnlyQuery(
          pool,
          `SELECT table_name, table_type, table_rows, data_length + index_length AS size, table_comment
             FROM information_schema.tables
            WHERE table_schema = ? AND table_type IN ('BASE TABLE', 'VIEW')
            ORDER BY table_name`,
          [schema],
        );
        return r.rows.map((row): TableInfo => {
          const isView = row[1] === "VIEW";
          return {
            schema,
            name: String(row[0]),
            kind: isView ? "view" : "table",
            // InnoDB 的 table_rows 是估算值；视图没有行数和大小
            rows: row[2] === null ? null : Number(row[2]),
            rowsExact: false,
            sizeBytes: row[3] === null ? null : Number(row[3]),
            comment: isView || row[4] === null || row[4] === "" ? null : String(row[4]),
          };
        });
      }),

    describeTable: async (schema, table) => {
      const columns = (await columnRows(schema)).find((c) => c.table === table)?.columns ?? [];
      if (!columns.length) fail("not_found", `表「${schema}.${table}」不存在，可能已被删除或改名。`);
      const kind = await readOnlyQuery(pool, `SELECT table_type FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`, [schema, table]);
      const isView = kind.rows[0]?.[0] === "VIEW";
      const rows = await fkRows(schema);
      const strip = ({ owner: _owner, ...f }: FkRow): ForeignKeyInfo => f;
      const primaryKey = columns.filter((c) => c.primaryKey).map((c) => c.name);
      const detail: TableDetail = {
        schema,
        name: table,
        kind: isView ? "view" : "table",
        columns,
        foreignKeys: rows.filter((f) => f.owner === table).map(strip),
        incoming: rows.filter((f) => f.refTable === table && f.refSchema === schema).map((f) => ({ ...strip(f), table: f.owner })),
        // MySQL 没有等价于 rowid / ctid 的行地址：没有主键的表只能看
        primaryKey,
        address: primaryKey.length ? "pk" : "none",
        editable: !isView,
      };
      return detail;
    },

    listColumns: async (schema) => columnRows(schema),

    listForeignKeys: async (schema) => (await fkRows(schema)).map(({ owner, ...f }) => ({ ...f, table: owner })),

    databaseSize: async () => {
      const r = await readOnlyQuery(
        pool,
        `SELECT COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables
          WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`,
      );
      return Number(r.rows[0]?.[0] ?? 0);
    },

    dropDatabase: async (name) => {
      await session(pool).run(`DROP DATABASE ${d.quote(name)}`);
    },

    close: async () => {
      await pool.end();
    },
  };
}
