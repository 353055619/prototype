import { statSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { ColumnInfo, ForeignKeyInfo, OwnedKey, TableDetail, TableInfo } from "../../shared/types.ts";
import { dialectOf } from "../dialect.ts";
import { dbError, fail } from "../errors.ts";
import { assertReadStatement } from "../guard.ts";
import type { Adapter, ExecResult, QueryResult, Session, TableColumns } from "./types.ts";

const D = "sqlite";
const LIST_OBJECTS = `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`;
const LIST_TABLES = `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`;

function bind(params: unknown[]): unknown[] {
  return params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p));
}

function query(db: DatabaseSync, sql: string, params: unknown[] = []): QueryResult {
  const stmt: StatementSync = db.prepare(sql);
  stmt.setReadBigInts(true);
  const columns = stmt.columns().map((c) => c.name);
  const objects = stmt.all(...(bind(params) as never[])) as Record<string, unknown>[];
  return { columns, rows: objects.map((o) => columns.map((c) => o[c])) };
}

function execute(db: DatabaseSync, sql: string, params: unknown[] = []): ExecResult {
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  // 有结果列（INSERT … RETURNING）用 all；其余用 run 才能拿到影响行数
  if (stmt.columns().length > 0) {
    const columns = stmt.columns().map((c) => c.name);
    const objects = stmt.all(...(bind(params) as never[])) as Record<string, unknown>[];
    return { columns, rows: objects.map((o) => columns.map((c) => o[c])), affected: 0 };
  }
  const r = stmt.run(...(bind(params) as never[]));
  const insertId = typeof r.lastInsertRowid === "bigint" ? r.lastInsertRowid.toString() : r.lastInsertRowid;
  return { affected: Number(r.changes), insertId };
}

/**
 * SQLite：一个文件两个句柄。读走只读打开的句柄——即使分级被绕过，
 * 这个句柄在数据库层面就写不了。
 */
export function openSqlite(path: string): Adapter {
  const d = dialectOf("sqlite");
  let ro: DatabaseSync;
  try {
    ro = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  } catch (e) {
    throw dbError(D, e, `打不开数据库文件：${path}`);
  }
  const rw = new DatabaseSync(path, { timeout: 5000 });

  const scalar = (sql: string, params: unknown[] = []): unknown => query(ro, sql, params).rows[0]?.[0];
  const kindOf = (table: string): TableInfo["kind"] => (scalar(`SELECT type FROM sqlite_master WHERE name = ?`, [table]) === "view" ? "view" : "table");

  const pkOf = (table: string): string[] =>
    query(ro, `SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`, [table]).rows.map((r) => String(r[0]));

  const columnsOf = (table: string): ColumnInfo[] => {
    const ddl = scalar(`SELECT sql FROM sqlite_master WHERE name = ?`, [table]);
    const isAuto = typeof ddl === "string" && /\bAUTOINCREMENT\b/i.test(ddl);
    return query(ro, `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY cid`, [table]).rows.map(
      (r): ColumnInfo => {
        const pkOrd = Number(r[4]);
        return {
          name: String(r[0]),
          type: String(r[1] ?? ""),
          nullable: Number(r[2]) === 0,
          default: r[3] === null || r[3] === undefined ? null : String(r[3]),
          primaryKey: pkOrd > 0,
          autoIncrement: isAuto && pkOrd > 0,
        };
      },
    );
  };

  /** table 上定义的外键，按列拆开 */
  const fksOf = (table: string): ForeignKeyInfo[] =>
    query(ro, `SELECT id, "from", "to", "table" FROM pragma_foreign_key_list(?) ORDER BY id, seq`, [table]).rows.flatMap(
      ([id, from, to, refTable]) => {
        const ref = String(refTable);
        const refColumn = to === null || to === undefined ? pkOf(ref)[0] : String(to);
        // 被引用的表没有主键时 SQLite 接受 NULL，这里无法确定指向哪一列
        return refColumn ? [{ name: `fk_${table}_${id}`, column: String(from), refSchema: "main", refTable: ref, refColumn }] : [];
      },
    );

  /** 全库的外键，带着定义它的表名 */
  const ownedFks = (): OwnedKey[] =>
    query(ro, LIST_TABLES).rows.flatMap(([name]) => fksOf(String(name)).map((f) => ({ ...f, table: String(name) })));

  const run = (sql: string, params: unknown[] = []): ExecResult => {
    try {
      return execute(rw, sql, params);
    } catch (e) {
      throw dbError(D, e, "SQLite 执行失败。");
    }
  };

  return {
    type: "sqlite",
    dialect: d,
    database: path,

    read: async (sql, params = []) => {
      assertReadStatement(sql);
      try {
        return query(ro, sql, params);
      } catch (e) {
        throw dbError(D, e, "SQLite 查询失败。");
      }
    },
    run: async (sql, params = []) => run(sql, params),

    transaction: async <T>(fn: (tx: Session) => Promise<T>) => {
      rw.exec("BEGIN");
      try {
        const out = await fn({ run: async (sql, params) => run(sql, params) });
        rw.exec("COMMIT");
        return out;
      } catch (e) {
        try {
          rw.exec("ROLLBACK");
        } catch {
          // 事务已经不在了
        }
        throw e;
      }
    },

    serverVersion: async () => String(scalar("SELECT sqlite_version()")),
    listDatabases: async () => [path],
    listSchemas: async () => ["main"],

    listTables: async () => {
      const objects = query(ro, LIST_OBJECTS).rows;
      // dbstat 不一定编译进来，拿不到就按未知处理
      const sizes = new Map<string, number>();
      try {
        for (const [name, size] of query(ro, `SELECT name, SUM(pgsize) FROM dbstat GROUP BY name`).rows) sizes.set(String(name), Number(size));
      } catch {
        sizes.clear();
      }
      return objects.map(([name, type]): TableInfo => {
        const table = String(name);
        let rows: number | null = null;
        try {
          rows = Number(scalar(`SELECT COUNT(*) FROM ${d.quote(table)}`));
        } catch {
          rows = null;
        }
        return {
          schema: "main",
          name: table,
          kind: type === "view" ? "view" : "table",
          rows,
          rowsExact: rows !== null,
          sizeBytes: sizes.get(table) ?? null,
          comment: null,
        };
      });
    },

    describeTable: async (_schema, table) => {
      const exists = query(ro, `SELECT 1 FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')`, [table]).rows.length > 0;
      if (!exists) fail("not_found", `表「${table}」不存在，可能已被删除或改名。`);
      const columns = columnsOf(table);
      const kind = kindOf(table);
      const primaryKey = columns.filter((c) => c.primaryKey).map((c) => c.name);
      let address: TableDetail["address"] = "none";
      if (primaryKey.length) address = "pk";
      else if (kind === "table") {
        try {
          query(ro, `SELECT rowid FROM ${d.quote(table)} LIMIT 0`);
          address = "rowid";
        } catch {
          // WITHOUT ROWID 的表
        }
      }
      const owned = ownedFks();
      const incoming = owned.filter((f) => f.refTable === table);
      return { schema: "main", name: table, kind, columns, foreignKeys: kind === "table" ? fksOf(table) : [], incoming, primaryKey, address, editable: kind === "table" };
    },

    listColumns: async () => query(ro, LIST_OBJECTS).rows.map(([name]): TableColumns => ({ table: String(name), columns: columnsOf(String(name)) })),

    listForeignKeys: async () => ownedFks(),

    databaseSize: async () => {
      try {
        return statSync(path).size;
      } catch {
        return null;
      }
    },
    dropDatabase: async () => fail("unsupported", "SQLite 没有删库操作，直接删除文件即可。"),

    close: async () => {
      try {
        ro.close();
      } catch {
        // 已关闭
      }
      try {
        rw.close();
      } catch {
        // 已关闭
      }
    },
  };
}
