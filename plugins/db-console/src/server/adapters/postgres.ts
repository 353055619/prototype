import pg from "pg";
import type { ColumnInfo, ForeignKeyInfo, TableDetail, TableInfo } from "../../shared/types.ts";
import { dialectOf } from "../dialect.ts";
import { UserError, dbError, fail } from "../errors.ts";
import { assertReadStatement } from "../guard.ts";
import type { Adapter, ExecResult, QueryResult, Session, TableColumns } from "./types.ts";

const D = "postgres";

export interface ServerTarget {
  host: string;
  port: number;
  user: string;
  password: string | null;
  /** 用 TLS 连接，不校验证书 */
  ssl: boolean;
}

function poolConfig(target: ServerTarget, database: string, readOnly: boolean): pg.PoolConfig {
  return {
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password ?? undefined,
    database,
    ssl: target.ssl ? { rejectUnauthorized: false } : undefined,
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 6_000,
    statement_timeout: 20_000,
    query_timeout: 25_000,
    application_name: "zcode-db-console",
    // 只读连接池：每条连接一建立就是只读事务模式，数据库层面拒绝任何写入
    ...(readOnly ? { options: "-c default_transaction_read_only=on" } : {}),
  };
}

/** 某个模式里全部表的字段，一次取回 */
const COLUMNS_SQL = `
  SELECT c.relname AS table_name, c.relkind AS relkind, a.attname AS name,
         format_type(a.atttypid, a.atttypmod) AS type,
         NOT a.attnotnull AS nullable,
         pg_get_expr(d.adbin, d.adrelid) AS "default",
         COALESCE(pk.ord, 0) AS pk_ord,
         (a.attidentity <> '' OR pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%') AS auto_increment
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    LEFT JOIN (
      SELECT i.indrelid, k.attnum, k.ord
        FROM pg_index i, unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
       WHERE i.indisprimary
    ) pk ON pk.indrelid = a.attrelid AND pk.attnum = a.attnum
   WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
   ORDER BY c.relname, a.attnum`;

/** 某个模式里各表定义的外键。owner 是定义外键的那张表。 */
const FK_SQL = `
  SELECT con.conname AS name, c.relname AS owner, a.attname AS column,
         fn.nspname AS ref_schema, ft.relname AS ref_table, fa.attname AS ref_column, u.ord
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS u(attnum, fattnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = u.attnum
    JOIN pg_class ft ON ft.oid = con.confrelid
    JOIN pg_namespace fn ON fn.oid = ft.relnamespace
    JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = u.fattnum
   WHERE con.contype = 'f' AND n.nspname = $1
   ORDER BY c.relname, con.conname, u.ord`;

interface FkRow extends ForeignKeyInfo {
  owner: string;
}

function pack(res: { rows: Record<string, unknown>[]; fields: { name: string }[] }): QueryResult {
  const columns = res.fields.map((f) => f.name);
  return { columns, rows: res.rows.map((r) => columns.map((c) => r[c])) };
}

function execResult(res: pg.QueryResult): ExecResult {
  const columns = res.fields.map((f) => f.name);
  return {
    affected: res.rowCount ?? 0,
    columns,
    rows: res.rows.map((r) => columns.map((c) => r[c])),
  };
}

async function guard<T>(fallback: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw dbError(D, e, fallback);
  }
}

export function openPostgres(target: ServerTarget, database: string): Adapter {
  const d = dialectOf("postgres");
  const rw = new pg.Pool(poolConfig(target, database, false));
  const ro = new pg.Pool(poolConfig(target, database, true));
  rw.on("error", (e) => console.error("[db-console] PostgreSQL 写连接空闲时报错:", e.message));
  ro.on("error", (e) => console.error("[db-console] PostgreSQL 只读连接空闲时报错:", e.message));

  const session = (client: pg.PoolClient): Session => ({
    run: (sql, params = []) => guard("PostgreSQL 执行失败。", async () => execResult(await client.query(sql, params as never[]))),
  });

  const fkRows = (schema: string): Promise<FkRow[]> =>
    guard("读取外键失败。", async () =>
      (await ro.query(FK_SQL, [schema])).rows.map((r) => ({
        name: String(r.name),
        owner: String(r.owner),
        column: String(r.column),
        refSchema: String(r.ref_schema),
        refTable: String(r.ref_table),
        refColumn: String(r.ref_column),
      })),
    );

  return {
    type: "postgres",
    dialect: d,
    database,

    read: async (sql, params = []) => {
      assertReadStatement(sql);
      return guard("PostgreSQL 查询失败。", async () => pack(await ro.query(sql, params as never[])));
    },

    run: (sql, params = []) =>
      guard("PostgreSQL 执行失败。", async () => execResult(await rw.query(sql, params as never[]))),

    transaction: async <T>(fn: (tx: Session) => Promise<T>) => {
      const client = await rw.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(session(client));
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        if (e instanceof UserError) throw e;
        throw dbError(D, e, "PostgreSQL 执行失败。");
      } finally {
        client.release();
      }
    },

    serverVersion: async () =>
      guard("读取 PostgreSQL 版本失败。", async () => String((await ro.query("SHOW server_version")).rows[0]?.server_version ?? "")),

    listDatabases: async () =>
      guard("读取数据库列表失败。", async () =>
        (await ro.query("SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname")).rows.map(
          (r) => String(r.datname),
        ),
      ),

    listSchemas: async () =>
      guard("读取模式列表失败。", async () =>
        (
          await ro.query(
            `SELECT nspname FROM pg_namespace
              WHERE nspname NOT IN ('pg_catalog', 'information_schema')
                AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp%'
              ORDER BY (nspname = 'public') DESC, nspname`,
          )
        ).rows.map((r) => String(r.nspname)),
      ),

    listTables: async (schema) =>
      guard("读取表列表失败。", async () => {
        const res = await ro.query(
          `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
                  CASE WHEN c.relkind IN ('r', 'p') THEN GREATEST(c.reltuples::bigint, 0) END AS rows,
                  CASE WHEN c.relkind IN ('r', 'p', 'm') THEN pg_total_relation_size(c.oid) END AS size,
                  obj_description(c.oid, 'pg_class') AS comment
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'm', 'v')
            ORDER BY c.relname`,
          [schema],
        );
        return res.rows.map(
          (r): TableInfo => ({
            schema: String(r.schema),
            name: String(r.name),
            kind: r.kind === "v" || r.kind === "m" ? "view" : "table",
            // reltuples 是规划器的估算值，不是精确行数
            rows: r.rows === null || r.rows === undefined ? null : Number(r.rows),
            rowsExact: false,
            sizeBytes: r.size === null || r.size === undefined ? null : Number(r.size),
            comment: r.comment === null || r.comment === undefined ? null : String(r.comment),
          }),
        );
      }),

    describeTable: async (schema, table) => {
      const all = await guard("读取表结构失败。", async () => ro.query(COLUMNS_SQL, [schema]));
      const mine = all.rows.filter((r) => r.table_name === table);
      if (!mine.length) fail("not_found", `表「${schema}.${table}」不存在，可能已被删除或改名。`);
      const columns = mine.map((r) => ({
        name: String(r.name),
        type: String(r.type),
        nullable: Boolean(r.nullable),
        default: r.default === null || r.default === undefined ? null : String(r.default),
        primaryKey: Number(r.pk_ord) > 0,
        autoIncrement: Boolean(r.auto_increment),
      }));
      const primaryKey = mine
        .filter((r) => Number(r.pk_ord) > 0)
        .sort((a, b) => Number(a.pk_ord) - Number(b.pk_ord))
        .map((r) => String(r.name));
      const relkind = String(mine[0]?.relkind ?? "");
      const kind: TableDetail["kind"] = relkind === "v" || relkind === "m" ? "view" : "table";
      const rows = await fkRows(schema);
      const strip = ({ owner: _owner, ...f }: FkRow): ForeignKeyInfo => f;
      const detail: TableDetail = {
        schema,
        name: table,
        kind,
        columns,
        foreignKeys: rows.filter((f) => f.owner === table).map(strip),
        incoming: rows.filter((f) => f.refTable === table && f.refSchema === schema).map((f) => ({ ...strip(f), table: f.owner })),
        primaryKey,
        address: primaryKey.length ? "pk" : kind === "table" ? "ctid" : "none",
        editable: kind === "table",
      };
      return detail;
    },

    listColumns: async (schema) => {
      const all = await guard("读取表结构失败。", async () => ro.query(COLUMNS_SQL, [schema]));
      const byTable = new Map<string, ColumnInfo[]>();
      for (const r of all.rows) {
        const list = byTable.get(String(r.table_name)) ?? [];
        list.push({
          name: String(r.name),
          type: String(r.type),
          nullable: Boolean(r.nullable),
          default: r.default === null || r.default === undefined ? null : String(r.default),
          primaryKey: Number(r.pk_ord) > 0,
          autoIncrement: Boolean(r.auto_increment),
        });
        byTable.set(String(r.table_name), list);
      }
      return [...byTable].map(([table, columns]): TableColumns => ({ table, columns }));
    },

    listForeignKeys: async (schema) => (await fkRows(schema)).map(({ owner, ...f }) => ({ ...f, table: owner })),

    databaseSize: async () =>
      guard("读取库大小失败。", async () => Number((await ro.query("SELECT pg_database_size(current_database()) AS size")).rows[0]?.size ?? 0)),

    // DROP DATABASE 不能在事务里跑，也不能删当前连着的库：换到维护库 postgres 上执行
    dropDatabase: async (name) => {
      const client = new pg.Client(poolConfig(target, "postgres", false));
      try {
        await client.connect();
        await client.query(`DROP DATABASE ${d.quote(name)}`);
      } catch (e) {
        if (e instanceof UserError) throw e;
        throw dbError(D, e, "删除数据库失败。");
      } finally {
        await client.end().catch(() => {});
      }
    },

    close: async () => {
      await Promise.all([rw.end(), ro.end()]);
    },
  };
}
