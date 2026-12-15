import { basename } from "node:path";
import type { Cell, ChartResult, ChartSpec, ColumnDef, CreateTableDef, Overview, PageRequest, PageResult, SchemaGraph, StatementOutcome, TableDetail } from "../shared/types.ts";
import type { Adapter } from "./adapters/types.ts";
import { Sql, assertIdentifier, isNumericClass, parseInput, renderDefault, type Dialect } from "./dialect.ts";
import { UserError, fail } from "./errors.ts";
import { upper } from "./guard.ts";
import { assertIntact, decodeCell, encodeCell, zipRow } from "./values.ts";

/** 没有主键的表用它承载行地址，不与真实字段重名 */
export const ADDRESS = "__db_console_address__";

const MAX_PAGE_SIZE = 200;
const MAX_FILTER_COLUMNS = 12;
const MAX_FILTER_CHARS = 200;

/** 行地址表达式：SQLite 用 rowid，PostgreSQL 用 ctid */
function addressExpr(address: "rowid" | "ctid"): string {
  return address === "rowid" ? "rowid" : "ctid::text";
}

function physicalAddress(detail: TableDetail): "rowid" | "ctid" | null {
  return detail.address === "rowid" || detail.address === "ctid" ? detail.address : null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.trunc(n) || lo));
}

function columnOf(detail: TableDetail, name: string): TableDetail["columns"][number] {
  const col = detail.columns.find((c) => c.name === name);
  if (!col) fail("not_found", `字段「${name}」不存在，可能已被删除或改名。`);
  return col;
}

function assertEditable(detail: TableDetail): void {
  if (!detail.editable) fail("readonly", "视图不能修改，请到它基于的表里改。");
}

/** 把定位一行的条件追加到 q 上。拼不出任何条件时直接报错，绝不退化成全表操作。 */
function appendKey(q: Sql, detail: TableDetail, key: Record<string, Cell>): void {
  const d = q.d;
  const parts: string[] = [];
  if (detail.address === "pk") {
    for (const col of detail.primaryKey) {
      const cell = key[col];
      if (!cell) fail("bad_key", `缺少定位这一行所需的主键值（${col}）。`);
      assertIntact(cell, col);
      parts.push(`${d.quote(col)} = ${d.ph(q.params.length)}`);
      q.params.push(decodeCell(cell, d.type));
    }
  } else if (detail.address === "rowid" || detail.address === "ctid") {
    const cell = key[ADDRESS];
    if (!cell) fail("bad_key", "缺少定位这一行所需的行地址。");
    assertIntact(cell, ADDRESS);
    parts.push(`${addressExpr(detail.address)} = ${d.ph(q.params.length)}`);
    q.params.push(decodeCell(cell, d.type));
  }
  if (!parts.length) fail("no_key", "这张表没有主键，无法定位到单独一行。");
  q.raw(parts.join(" AND "));
}

export async function overview(a: Adapter, schema: string): Promise<Overview> {
  const [tables, version, databaseSizeBytes] = await Promise.all([a.listTables(schema), a.serverVersion(), a.databaseSize()]);
  const real = tables.filter((t) => t.kind === "table");
  const known = real.every((t) => t.rows !== null);
  return {
    database: a.type === "sqlite" ? basename(a.database) : a.database,
    schema,
    version: version || null,
    databaseSizeBytes,
    tableCount: real.length,
    viewCount: tables.length - real.length,
    totalRows: known ? real.reduce((sum, t) => sum + (t.rows ?? 0), 0) : null,
    rowsExact: tables.every((t) => t.rowsExact),
    tables,
  };
}

function filterClause(d: Dialect, detail: TableDetail, filter: string | null): { text: string; params: unknown[] } | null {
  const kw = (filter ?? "").trim();
  if (!kw) return null;
  if (kw.length > MAX_FILTER_CHARS) fail("bad_input", `筛选关键字最多 ${MAX_FILTER_CHARS} 个字符。`);
  const cols = detail.columns.slice(0, MAX_FILTER_COLUMNS);
  if (!cols.length) return null;
  // 用 ~ 作转义符，用户输入里的 ~ % _ 一律转义，不能当通配符用
  const pattern = `%${kw.replace(/[~%_]/g, (m) => "~" + m)}%`;
  const text = cols.map((c, i) => `${d.castText(d.quote(c.name))} ${d.like()} ${d.ph(i)} ESCAPE '~'`).join(" OR ");
  return { text, params: cols.map(() => pattern) };
}

export async function readPage(a: Adapter, table: string, detail: TableDetail, req: PageRequest): Promise<PageResult> {
  const d = a.dialect;
  const page = clamp(req.page, 1, 1_000_000);
  const pageSize = clamp(req.pageSize, 1, MAX_PAGE_SIZE);
  const addr = physicalAddress(detail);

  const q = new Sql(d).raw("SELECT ").raw(detail.columns.map((c) => d.quote(c.name)).join(", "));
  if (addr) q.raw(", ").raw(addressExpr(addr)).raw(" AS ").id(ADDRESS);
  q.raw(" FROM ").id(table);
  const filter = filterClause(d, detail, req.filter);
  if (filter) {
    q.raw(" WHERE (").raw(filter.text).raw(")");
    q.params.push(...filter.params);
  }
  const order: string[] = [];
  if (req.sort) {
    const col = columnOf(detail, req.sort);
    order.push(`${d.quote(col.name)} ${req.dir === "desc" ? "DESC" : "ASC"}`);
  }
  // 翻页要稳定：排序列值相同的行之间再按行地址排一次
  if (detail.address === "pk") for (const k of detail.primaryKey) order.push(`${d.quote(k)} ASC`);
  else if (addr) order.push(`${addressExpr(addr)} ASC`);
  if (order.length) q.raw(" ORDER BY ").raw(order.join(", "));
  q.raw(" LIMIT ").value(pageSize).raw(" OFFSET ").value((page - 1) * pageSize);

  const count = new Sql(d).raw("SELECT COUNT(*) FROM ").id(table);
  if (filter) {
    count.raw(" WHERE (").raw(filter.text).raw(")");
    count.params.push(...filter.params);
  }
  const [res, totalRes] = await Promise.all([a.read(q.text, q.params), a.read(count.text, count.params)]);
  const total = Number(totalRes.rows[0]?.[0] ?? 0);

  const addressIdx = res.columns.indexOf(ADDRESS);
  const dataColumns = detail.columns.map((c) => c.name);
  const rows = res.rows.map((r) => zipRow(dataColumns, dataColumns.map((c) => r[res.columns.indexOf(c)])));
  const keys = res.rows.map((r) => {
    if (detail.address === "pk") {
      const out: Record<string, Cell> = {};
      for (const k of detail.primaryKey) out[k] = encodeCell(r[res.columns.indexOf(k)], "key");
      return out;
    }
    return { [ADDRESS]: encodeCell(r[addressIdx], "key") } satisfies Record<string, Cell>;
  });
  return { columns: detail.columns.map((c) => ({ name: c.name, type: c.type })), rows, keys, total, page, pageSize, address: detail.address };
}

export async function updateRow(
  a: Adapter,
  table: string,
  detail: TableDetail,
  key: Record<string, Cell>,
  changes: Record<string, string | null>,
): Promise<{ affected: number }> {
  assertEditable(detail);
  const d = a.dialect;
  const pairs: Array<readonly [string, unknown]> = [];
  for (const [name, text] of Object.entries(changes)) {
    const col = columnOf(detail, name);
    if (detail.address === "pk" && detail.primaryKey.includes(col.name)) {
      fail("bad_input", `「${col.name}」是主键，不能在这里修改。`);
    }
    pairs.push([col.name, text === null ? null : parseInput(d, col.type, text)]);
  }
  if (!pairs.length) fail("bad_input", "没有要修改的字段。");
  const q = new Sql(d).raw("UPDATE ").id(table).raw(" SET ").assignments(pairs).raw(" WHERE ");
  appendKey(q, detail, key);
  const res = await a.run(q.text, q.params);
  if (res.affected === 0) fail("gone", "这一行已经不存在，可能刚被删除。请刷新后重试。");
  return { affected: res.affected };
}

export async function insertRow(
  a: Adapter,
  table: string,
  detail: TableDetail,
  values: Record<string, string | null>,
): Promise<{ affected: number; key: Record<string, Cell> | null }> {
  assertEditable(detail);
  const d = a.dialect;
  const parsed = Object.entries(values).map(([name, text]) => {
    const col = columnOf(detail, name);
    return { col, value: text === null ? null : parseInput(d, col.type, text) };
  });
  if (!parsed.length) fail("bad_input", "至少要填一个字段。");
  const q = new Sql(d)
    .raw("INSERT INTO ")
    .id(table)
    .raw(" (")
    .raw(parsed.map((p) => d.quote(p.col.name)).join(", "))
    .raw(") VALUES ")
    .tuple(parsed.map((p) => p.value));
  if (d.type === "postgres" && detail.address !== "none") {
    const returning = detail.primaryKey.length ? detail.primaryKey.map((c) => d.quote(c)).join(", ") : `${addressExpr("ctid")} AS ${d.quote(ADDRESS)}`;
    q.raw(" RETURNING ").raw(returning);
  }
  const res = await a.run(q.text, q.params);
  return { affected: 1, key: insertedKey(d, detail, parsed, res) };
}

function insertedKey(
  d: Dialect,
  detail: TableDetail,
  parsed: Array<{ col: TableDetail["columns"][number]; value: unknown }>,
  res: { rows?: unknown[][]; columns?: string[]; insertId?: number | string | null },
): Record<string, Cell> | null {
  const supplied = (col: string): unknown => {
    const hit = parsed.find((p) => p.col.name === col);
    return hit ? hit.value : undefined;
  };
  if (detail.address === "pk") {
    // PostgreSQL：RETURNING 带回真实的主键值
    if (d.type === "postgres" && res.rows?.[0]) {
      return Object.fromEntries(detail.primaryKey.map((col, i) => [col, encodeCell(res.rows?.[0]?.[i], "key")]));
    }
    if (detail.primaryKey.every((col) => supplied(col) !== undefined)) {
      return Object.fromEntries(detail.primaryKey.map((col) => [col, encodeCell(supplied(col), "key")]));
    }
    // 自增主键：驱动给出的最后插入 id（SQLite 的 INTEGER PRIMARY KEY 就是 rowid）
    if (detail.primaryKey.length === 1 && res.insertId !== null && res.insertId !== undefined) {
      const col = columnOf(detail, detail.primaryKey[0] ?? "");
      if (col.autoIncrement || (d.type === "sqlite" && isNumericClass(d.classOf(col.type)))) {
        return { [col.name]: encodeCell(BigInt(res.insertId), "key") };
      }
    }
    return null;
  }
  if (detail.address === "rowid" && res.insertId !== null && res.insertId !== undefined) {
    return { [ADDRESS]: encodeCell(BigInt(res.insertId), "key") };
  }
  if (detail.address === "ctid" && res.rows?.[0]) {
    return { [ADDRESS]: encodeCell(res.rows[0][0], "key") };
  }
  return null;
}

export async function deleteRow(a: Adapter, table: string, detail: TableDetail, key: Record<string, Cell>): Promise<{ affected: number }> {
  assertEditable(detail);
  const q = new Sql(a.dialect).raw("DELETE FROM ").id(table).raw(" WHERE ");
  appendKey(q, detail, key);
  const res = await a.run(q.text, q.params);
  if (res.affected === 0) fail("gone", "这一行已经不存在，可能刚被删除。请刷新后重试。");
  return { affected: res.affected };
}

/* ------------------------------------------------------------------ DDL -- */

export function createTableSql(d: Dialect, def: CreateTableDef): string {
  const table = assertIdentifier(def.table, "表名");
  const defs: string[] = [];
  const constraints: string[] = [];
  const pkColumns: string[] = [];
  const seen = new Set<string>();

  if (def.autoIncrementPk) {
    const ai = d.autoIncrement(d.quote("id"));
    defs.push(ai.column);
    if (ai.tableConstraint) constraints.push(ai.tableConstraint);
    seen.add("id");
  }
  const pkCount = def.columns.filter((x) => x.primaryKey).length;
  for (const c of def.columns) {
    const name = assertIdentifier(c.name, "字段名");
    if (seen.has(name)) fail("bad_input", `字段名「${name}」重复了。`);
    seen.add(name);
    const type = d.ddlType(c);
    // 复合主键必须写成表级约束，不能在每列后面各写一个 PRIMARY KEY
    const inlinePk = c.primaryKey && pkCount === 1;
    defs.push(
      `${d.quote(name)} ${type}${renderDefault(d, type, c)}${c.nullable || c.primaryKey ? "" : " NOT NULL"}${inlinePk ? " PRIMARY KEY" : ""}`,
    );
    if (c.primaryKey) pkColumns.push(name);
  }
  if (def.autoIncrementPk && pkColumns.length) fail("bad_input", "已有自增主键 id，不要再把别的字段设为主键。");
  if (pkColumns.length > 1) constraints.push(`PRIMARY KEY (${pkColumns.map((c) => d.quote(c)).join(", ")})`);
  if (!defs.length) fail("bad_input", "至少要有一个字段。");
  return `CREATE TABLE ${d.quote(table)} (\n  ${[...defs, ...constraints].join(",\n  ")}\n)`;
}

export function addColumnSql(d: Dialect, table: string, c: ColumnDef): string {
  const name = assertIdentifier(c.name, "字段名");
  const type = d.ddlType(c);
  // SQLite 不允许给新列指定 CURRENT_TIMESTAMP 这类非常量默认值，只能省略
  const skipDefault = d.type === "sqlite" && (c.defaultKind === "now" || c.defaultKind === "uuid");
  const col: ColumnDef = skipDefault ? { ...c, defaultKind: "none", defaultText: null } : c;
  return `ALTER TABLE ${d.quote(table)} ADD COLUMN ${d.quote(name)} ${type}${renderDefault(d, type, col)}${c.nullable ? "" : " NOT NULL"}`;
}

export function renameColumnSql(d: Dialect, table: string, from: string, to: string): string {
  return `ALTER TABLE ${d.quote(table)} RENAME COLUMN ${d.quote(from)} TO ${d.quote(assertIdentifier(to, "新字段名"))}`;
}

export function dropColumnSql(d: Dialect, table: string, column: string): string {
  return `ALTER TABLE ${d.quote(table)} DROP COLUMN ${d.quote(column)}`;
}

export function truncateSql(d: Dialect, table: string): string[] {
  return [d.type === "sqlite" ? `DELETE FROM ${d.quote(table)}` : `TRUNCATE TABLE ${d.quote(table)}`];
}

export function dropTableSql(d: Dialect, table: string): string[] {
  return [`DROP TABLE ${d.quote(table)}`];
}

export function dropDatabaseSql(d: Dialect, name: string): string {
  return `DROP DATABASE ${d.quote(name)}`;
}

/* ---------------------------------------------------------------- charts -- */

export async function chart(a: Adapter, schema: string, table: string, spec: ChartSpec): Promise<ChartResult> {
  const d = a.dialect;
  const detail = await a.describeTable(schema, table);
  const dim = columnOf(detail, spec.dimension);
  // 日期函数处理不了的值会得到 NULL、被下面的 WHERE 滤掉。SQLite 的日期多半是文本存的，
  // 所以文本列也允许按时间汇总，不按类型硬拦。
  if (spec.granularity && ["integer", "decimal", "boolean", "json", "binary"].includes(d.classOf(dim.type))) {
    fail("bad_input", `「${dim.name}」不是日期字段，不能按时间汇总。`);
  }
  const dimExpr = spec.granularity ? d.dateLabel(d.quote(dim.name), spec.granularity) : d.quote(dim.name);

  let metric: string;
  if (spec.metric.column) {
    const col = columnOf(detail, spec.metric.column);
    if (spec.metric.agg !== "min" && spec.metric.agg !== "max" && !isNumericClass(d.classOf(col.type))) {
      fail("bad_input", `「${col.name}」不是数值字段，只能取最小值或最大值。`);
    }
    metric = `${spec.metric.agg.toUpperCase()}(${d.quote(col.name)})`;
  } else {
    metric = "COUNT(*)";
  }

  const series = Boolean(spec.granularity);
  const limit = clamp(spec.limit || 20, 1, 100);
  const q = new Sql(d)
    .raw("SELECT ")
    .raw(dimExpr)
    .raw(" AS ")
    .id("__label")
    .raw(", ")
    .raw(metric)
    .raw(" AS ")
    .id("__value")
    .raw(" FROM ")
    .id(table)
    .raw(" WHERE ")
    .raw(dimExpr)
    .raw(" IS NOT NULL GROUP BY ")
    .raw(dimExpr)
    .raw(" ORDER BY ")
    .raw(series ? `${d.quote("__label")} ASC` : `${d.quote("__value")} DESC`)
    .raw(" LIMIT ")
    .value(series ? 1000 : limit);
  const res = await a.read(q.text, q.params);
  const points = res.rows.map((r) => {
    const raw = r[1];
    return { label: String(r[0]), value: raw === null || raw === undefined ? null : Number(raw) };
  });

  // 饼图、柱状图只取前 N 项时，把剩下的合成"其它"，但只对可加总的指标有意义
  let others: number | null = null;
  const additive = !spec.metric.column || spec.metric.agg === "sum";
  if (!series && additive && points.length >= limit) {
    const total = await a.read(`SELECT ${metric} FROM ${d.quote(table)}`, []);
    const all = Number(total.rows[0]?.[0] ?? 0);
    const shown = points.reduce((s, p) => s + (p.value ?? 0), 0);
    if (all - shown > 0) others = all - shown;
  }
  return { points, truncated: !series && points.length >= limit, others, sql: q.text };
}

export async function schemaGraph(a: Adapter, schema: string): Promise<SchemaGraph> {
  const [columns, foreignKeys] = await Promise.all([a.listColumns(schema), a.listForeignKeys(schema)]);
  const tables = await a.listTables(schema);
  const kinds = new Map(tables.map((t) => [t.name, t.kind]));
  return {
    tables: columns.map((c) => ({
      name: c.table,
      kind: kinds.get(c.table) ?? "table",
      primaryKey: c.columns.filter((x) => x.primaryKey).map((x) => x.name),
      columnCount: c.columns.length,
    })),
    foreignKeys,
  };
}

/* -------------------------------------------------------- arbitrary SQL -- */

const TX_CONTROL = new Set(["BEGIN", "START", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE", "VACUUM", "CHECKPOINT", "DISCARD"]);

interface Head {
  words: string[];
}

/** 这些语句不能包在事务里跑，只能一条条直接执行 */
function needsNoTransaction(heads: Head[]): boolean {
  return heads.some((h) => {
    const [first, second] = h.words;
    if (first && TX_CONTROL.has(first)) return true;
    if ((first === "CREATE" || first === "DROP") && second === "DATABASE") return true;
    if (first === "ALTER" && second === "SYSTEM") return true;
    return false;
  });
}

function isTransactionContextError(e: unknown): boolean {
  if (!(e instanceof UserError)) return false;
  const text = `${e.message} ${e.detail ?? ""}`.toLowerCase();
  return /transaction block|inside a transaction|in a read-only|no transaction is active|within a transaction|implicit commit|cannot commit|sql function/i.test(text);
}

/** 逐条执行写语句。能包事务的包成事务（全成或全败），不能的就直接执行。 */
export async function runStatements(a: Adapter, statements: string[], heads: Array<{ words: string[] }> = []): Promise<StatementOutcome[]> {
  if (!statements.length) fail("bad_input", "没有要执行的 SQL。");
  const single = async (): Promise<StatementOutcome[]> => {
    const out: StatementOutcome[] = [];
    for (const [i, sql] of statements.entries()) {
      try {
        out.push(describe(i, await a.run(sql)));
      } catch (e) {
        throw noteFailure(i, statements.length, e);
      }
    }
    return out;
  };
  if (statements.length === 1 || needsNoTransaction(heads)) return single();
  try {
    return await a.transaction(async (tx) => {
      const out: StatementOutcome[] = [];
      for (const [i, sql] of statements.entries()) out.push(describe(i, await tx.run(sql)));
      return out;
    });
  } catch (e) {
    if (isTransactionContextError(e)) return single();
    throw noteFailure(statements.length - 1, statements.length, e);
  }
}

function describe(_index: number, r: { affected: number }): StatementOutcome {
  return { affected: r.affected, detail: r.affected > 0 ? `影响了 ${r.affected.toLocaleString("en-US")} 行` : "已执行" };
}

function noteFailure(index: number, total: number, e: unknown): unknown {
  if (!(e instanceof UserError) || total <= 1) return e;
  const err = new UserError(e.code, `第 ${index + 1} 条语句执行失败：${e.message}`, e.detail);
  return err;
}

/** 只读查询，最多带回 maxRows + 1 行用于判断是否被截断 */
export async function queryRows(
  a: Adapter,
  sql: string,
  statement: { words: string[] },
  maxRows: number,
): Promise<{ columns: string[]; rows: Record<string, Cell>[]; truncated: boolean; sql: string }> {
  const head = statement.words[0] ?? "";
  let text = sql;
  // 只有 SELECT / WITH 能在外面再套一层 LIMIT；SHOW、PRAGMA 这些原样执行
  if (head === "SELECT" || head === "WITH") {
    text = `SELECT * FROM (${sql}) AS ${a.dialect.quote("__db_console_q")} LIMIT ${maxRows + 1}`;
  }
  const res = await a.read(text, []);
  const truncated = res.rows.length > maxRows;
  return { columns: res.columns, rows: res.rows.slice(0, maxRows).map((r) => zipRow(res.columns, r)), truncated, sql: text };
}

/** 语句开头的词，大写；字符串与带引号的名字不算。 */
export function statementHead(tokens: Array<{ t: string; v: string }>): Head {
  const words: string[] = [];
  for (const t of tokens) {
    if (t.t === "word") words.push(upper(t));
    if (words.length >= 4) break;
  }
  return { words };
}
