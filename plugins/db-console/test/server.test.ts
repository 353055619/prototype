import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DbType } from "../src/shared/types.ts";
import { ApprovalStore, APPROVAL_TTL_MS, type ApprovalRecord } from "../src/server/approvals.ts";
import { Sql, assertIdentifier, dialectOf, parseInput, renderDefault, stringLiteral } from "../src/server/dialect.ts";
import { UserError } from "../src/server/errors.ts";
import { assertReadStatement } from "../src/server/guard.ts";
import { MacKeychain, MemorySecrets } from "../src/server/keychain.ts";
import { ConnectionRegistry } from "../src/server/registry.ts";
import { decodeCell, encodeCell, zipRow } from "../src/server/values.ts";
import { createSampleDb } from "./fixtures/sample-db.mjs";

let temp = "";
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "db-console-unit-"));
});
afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

const code = (e: unknown): string => (e instanceof UserError ? e.code : String(e));

describe("ConnectionRegistry", () => {
  it("保存、列出、读取", async () => {
    const file = join(temp, "nested", "connections.json");
    const reg = new ConnectionRegistry(file, new MemorySecrets());
    expect(await reg.list()).toEqual([]);
    const db = createSampleDb(join(temp, "s.db"));
    const saved = await reg.save({ name: "样例", type: "sqlite", path: db });
    expect(saved.type).toBe("sqlite");
    expect(saved.path).toBe(db);
    expect(saved.hasPassword).toBe(false);
    expect((await reg.list()).map((c) => c.name)).toEqual(["样例"]);
    expect(reg.get(saved.id).name).toBe("样例");
    // 目录不存在时自动创建；文件只对自己可读
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("密码只进钥匙串，配置文件里没有", async () => {
    const file = join(temp, "connections.json");
    const secrets = new MemorySecrets();
    const reg = new ConnectionRegistry(file, secrets);
    const saved = await reg.save({ name: "生产库", type: "postgres", host: "10.0.0.9", port: "5433", user: "app", password: "S3cret-密码", database: "app" });
    expect(saved.port).toBe(5433);
    expect(saved.hasPassword).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("S3cret");
    expect(text).not.toContain("password");
    expect(await secrets.get(saved.id)).toBe("S3cret-密码");
    expect(JSON.parse(text).connections[0]).not.toHaveProperty("password");
    expect(await reg.password(saved.id)).toBe("S3cret-密码");
  });

  it("修改：不传密码保持原样，传空串清除", async () => {
    const secrets = new MemorySecrets();
    const reg = new ConnectionRegistry(join(temp, "c.json"), secrets);
    const saved = await reg.save({ name: "库", type: "mysql", user: "root", password: "pw-1" });
    expect(saved.ssl).toBe(true); // MySQL 默认加密
    const renamed = await reg.save({ id: saved.id, name: "新名字" });
    expect([renamed.name, renamed.hasPassword, await secrets.get(saved.id)]).toEqual(["新名字", true, "pw-1"]);
    const replaced = await reg.save({ id: saved.id, password: "pw-2" });
    expect([replaced.hasPassword, await secrets.get(saved.id)]).toEqual([true, "pw-2"]);
    const cleared = await reg.save({ id: saved.id, password: "" });
    expect([cleared.hasPassword, await secrets.get(saved.id)]).toEqual([false, null]);
    // PostgreSQL 默认不加密
    expect((await reg.save({ name: "pg", type: "postgres", user: "u" })).ssl).toBe(false);
  });

  it("非法输入被拒绝", async () => {
    const reg = new ConnectionRegistry(join(temp, "c.json"), new MemorySecrets());
    await expect(reg.save({ name: "", type: "sqlite", path: "/tmp/x.db" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ name: "x", type: "sqlite", path: join(temp, "nope.db") })).rejects.toMatchObject({ code: "not_found" });
    await expect(reg.save({ name: "x", type: "postgres", user: "u", port: "70000" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ name: "x", type: "postgres", user: "u", port: "abc" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ name: "x", type: "postgres", user: "" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ name: "x", type: "postgres", user: "u", host: "h; rm -rf /" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ name: "x", type: "oracle" as DbType, user: "u" })).rejects.toMatchObject({ code: "bad_input" });
    await expect(reg.save({ id: "nope", name: "x" })).rejects.toMatchObject({ code: "not_found" });
    expect(() => reg.get("nope")).toThrow(/已被删除/);
  });

  it("删除连接时一并清掉密码", async () => {
    const secrets = new MemorySecrets();
    const reg = new ConnectionRegistry(join(temp, "c.json"), secrets);
    const saved = await reg.save({ name: "库", type: "mysql", user: "root", password: "pw" });
    await reg.remove(saved.id);
    expect(await reg.list()).toEqual([]);
    expect(await secrets.get(saved.id)).toBeNull();
    await expect(reg.remove(saved.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe.skipIf(process.platform !== "darwin")("MacKeychain（真实钥匙串，测试条目用完即删）", () => {
  const service = "zcode.db-console.selftest";
  const keychain = new MacKeychain(service);
  const accounts: string[] = [];

  afterEach(async () => {
    for (const account of accounts.splice(0)) await keychain.delete(account);
  });

  const fresh = (tag: string): string => {
    const account = `${tag}-${process.pid}-${accounts.length}-${Math.random().toString(36).slice(2, 8)}`;
    accounts.push(account);
    return account;
  };

  /** 绕开被测类，直接问 `security` 某个条目在不在 */
  const entryExists = (entry: string) =>
    new Promise<boolean>((resolve) => {
      execFile("security", ["find-generic-password", "-s", service, "-a", entry, "-w"], (err) => resolve(!err));
    });

  it("写入、读回、删除", async () => {
    const account = `u1-${Date.now()}`;
    accounts.push(account);
    expect(await keychain.get(account)).toBeNull();
    await keychain.set(account, "p@ss w\"rd'$`\\x;y;z");
    expect(await keychain.get(account)).toBe("p@ss w\"rd'$`\\x;y;z");
    await keychain.set(account, "换了一个");
    expect(await keychain.get(account)).toBe("换了一个");
    await keychain.delete(account);
    expect(await keychain.get(account)).toBeNull();
    await keychain.delete(account); // 重复删除不报错
  });

  it("包含换行的密码被拒绝，不会写出半截", async () => {
    const account = fresh("u2");
    await expect(keychain.set(account, "a\nb")).rejects.toMatchObject({ code: "bad_password" });
    expect(await keychain.get(account)).toBeNull();
  });

  it("中文、制表符、表情这类密码原样存取", async () => {
    for (const password of ["中文密码", "tab\there", "p@ss w\"rd'$`\\x;y;z", " deadbeef ", "密码-with-😀", "e4b8ad"]) {
      const account = fresh("u-nontext");
      await keychain.set(account, password);
      expect(await keychain.get(account)).toBe(password);
    }
  });

  it("恰好长得像十六进制的密码不会被解错", async () => {
    const account = fresh("u-hexlike");
    await keychain.set(account, "deadbeef");
    expect(await keychain.get(account)).toBe("deadbeef");
  });

  it("密码在两种存法之间切换时，另一种存法上不留旧密码", async () => {
    const account = fresh("u-switch");
    await keychain.set(account, "旧密码");
    expect([await keychain.get(account), await entryExists(`conn:${account}`), await entryExists(`hex:${account}`)]).toEqual(["旧密码", false, true]);
    await keychain.set(account, "ascii");
    expect([await keychain.get(account), await entryExists(`hex:${account}`)]).toEqual(["ascii", false]);
    await keychain.set(account, "新密码");
    expect([await keychain.get(account), await entryExists(`conn:${account}`), await entryExists(`hex:${account}`)]).toEqual(["新密码", false, true]);
  });

  it("注册表 + 钥匙串一起工作", async () => {
    const reg = new ConnectionRegistry(join(temp, "c.json"), keychain);
    const saved = await reg.save({ name: "库", type: "postgres", user: "u", password: "钥匙串里的密码" });
    accounts.push(saved.id);
    expect(await reg.password(saved.id)).toBe("钥匙串里的密码");
    expect(readFileSync(join(temp, "c.json"), "utf8")).not.toContain("钥匙串里的密码");
    await reg.remove(saved.id);
    expect(await keychain.get(saved.id)).toBeNull();
    expect([await entryExists(`conn:${saved.id}`), await entryExists(`hex:${saved.id}`)]).toEqual([false, false]);
  });
});

describe("ApprovalStore", () => {
  const base = {
    connectionId: "c1",
    connectionName: "样例",
    database: null,
    origin: "panel" as const,
    title: "删除表 t",
    risk: "high" as const,
    statements: ['DROP TABLE "t"'],
    heads: [],
    confirmText: null,
    action: { type: "dropTable" as const, table: "t" },
  };

  it("确认后才执行，令牌只能用一次", async () => {
    const store = new ApprovalStore();
    const rec = store.create(base);
    let runs = 0;
    expect(store.list().map((r) => r.status)).toEqual(["pending"]);
    const done = await store.resolve(rec.token, true, async () => (runs++, [{ affected: 0, detail: "已执行" }]));
    expect([runs, done.status, done.result]).toEqual([1, "approved", { affected: 0, detail: "已执行" }]);
    await expect(store.resolve(rec.token, true, async () => (runs++, []))).rejects.toMatchObject({ code: "conflict" });
    expect(runs).toBe(1);
  });

  it("拒绝不执行", async () => {
    const store = new ApprovalStore();
    const rec = store.create(base);
    let runs = 0;
    expect((await store.resolve(rec.token, false, async () => (runs++, []))).status).toBe("rejected");
    expect(runs).toBe(0);
  });

  it("过期后不能再确认", async () => {
    let now = 1_000_000;
    const store = new ApprovalStore(() => now);
    const rec = store.create(base);
    expect(rec.expiresAt).toBe(now + APPROVAL_TTL_MS);
    now += APPROVAL_TTL_MS + 1;
    expect(store.list().map((r) => r.status)).toEqual(["expired"]);
    await expect(store.resolve(rec.token, true, async () => [])).rejects.toMatchObject({ code: "conflict" });
    expect(ApprovalStore.toView(rec).status).toBe("expired");
  });

  it("执行失败时把原因带回来，不卡住", async () => {
    const store = new ApprovalStore();
    const rec = store.create(base);
    const done = await store.resolve(rec.token, true, async () => {
      throw new UserError("constraint", "其它表引用着它。", "detail");
    });
    expect([done.status, done.error]).toEqual(["failed", "其它表引用着它。\ndetail"]);
    const view = ApprovalStore.toView(done);
    expect([view.status, view.result, view.error]).toEqual(["failed", null, "其它表引用着它。\ndetail"]);
  });

  it("未知令牌；处理完的结果保留一段时间后清掉", async () => {
    let now = 1_000_000;
    const store = new ApprovalStore(() => now);
    await expect(store.resolve("nope", true, async () => [])).rejects.toMatchObject({ code: "not_found" });
    const a = store.create({ ...base, origin: "agent" });
    const b = store.create(base);
    expect(store.list().map((r: ApprovalRecord) => r.token)).toEqual([b.token, a.token]); // 新的在前
    await store.resolve(a.token, false, async () => []);
    expect(store.list().map((r) => r.status)).toEqual(["pending", "rejected"]); // 待处理的在前
    now += APPROVAL_TTL_MS + 1; // 过了有效期
    expect(store.list().map((r) => r.status)).toEqual(["expired", "rejected"]); // 刚处理过的还留着，能看结果
    now += APPROVAL_TTL_MS + 1; // 保留期也过了
    expect(store.list()).toEqual([]);
  });
});

describe("单元格编解码", () => {
  it("各种值的往返", () => {
    const roundtrip = (v: unknown, d: DbType = "sqlite") => decodeCell(encodeCell(v, "key"), d);
    expect(encodeCell(null)).toEqual({ k: "null" });
    expect(encodeCell(42n)).toEqual({ k: "num", v: 42 });
    expect(encodeCell(-7)).toEqual({ k: "num", v: -7 });
    expect(encodeCell(1.5)).toEqual({ k: "num", v: 1.5 });
    expect(encodeCell(9007199254740993n)).toEqual({ k: "num", v: "9007199254740993" });
    expect(encodeCell(true)).toEqual({ k: "bool", v: true });
    expect(encodeCell("中文")).toEqual({ k: "str", v: "中文" });
    expect(encodeCell(NaN)).toEqual({ k: "str", v: "NaN" });
    expect(roundtrip(9007199254740993n)).toBe("9007199254740993");
    expect(roundtrip(Buffer.from([1, 2, 3]))).toEqual(Buffer.from([1, 2, 3]));
    expect(roundtrip("abc")).toBe("abc");
    expect(roundtrip(null)).toBeNull();
    expect(decodeCell(encodeCell(new Date("2026-05-06T07:08:09.000Z")), "postgres")).toEqual(new Date("2026-05-06T07:08:09.000Z"));
    expect(encodeCell({ a: 1 })).toEqual({ k: "obj", v: '{"a":1}' });
  });

  it("展示模式截断长值，定位模式不截断", () => {
    const long = "x".repeat(2000);
    expect(encodeCell(long)).toEqual({ k: "str", v: "x".repeat(400), truncated: true });
    expect(encodeCell(long, "key")).toEqual({ k: "str", v: long });
    const bytes = Buffer.alloc(500, 7);
    expect(encodeCell(bytes)).toMatchObject({ k: "bin", size: 500 });
    expect(Buffer.byteLength((encodeCell(bytes) as { v: string }).v, "base64")).toBe(48);
    expect(encodeCell(bytes, "key")).toMatchObject({ k: "bin", size: 500 });
    expect((encodeCell(bytes, "key") as { v: string }).v).toBe(bytes.toString("base64"));
    // 不把代理对切成两半：切在两个码元之间就保留，切在一对中间就退一格
    expect((encodeCell("😀".repeat(300)) as { v: string }).v).toBe("😀".repeat(200));
    const odd = encodeCell(`x${"😀".repeat(300)}`) as { v: string };
    expect([odd.v.length, odd.v.endsWith("😀")]).toEqual([399, true]);
  });

  it("重名列依次加序号", () => {
    const row = zipRow(["a", "b", "a", ""], [1, null, "x", 2]);
    expect(Object.keys(row)).toEqual(["a", "b", "a_2", "col_4"]);
    expect(row.a).toEqual({ k: "num", v: 1 });
    expect(row.b).toEqual({ k: "null" });
    expect(row.a_2).toEqual({ k: "str", v: "x" });
  });
});

describe("方言", () => {
  const types: DbType[] = ["sqlite", "postgres", "mysql"];

  it("标识符里的引号被转义", () => {
    for (const t of types) {
      const d = dialectOf(t);
      const q = t === "mysql" ? "`" : '"';
      const name = `a${q}b`;
      expect(d.quote(name)).toBe(`${q}a${q}${q}b${q}`);
    }
  });

  it("占位符", () => {
    expect([0, 1, 2].map((i) => dialectOf("postgres").ph(i))).toEqual(["$1", "$2", "$3"]);
    expect([0, 1].map((i) => dialectOf("mysql").ph(i))).toEqual(["?", "?"]);
  });

  it("用户起的名字：合法与非法", () => {
    expect(assertIdentifier("users_2026", "表名")).toBe("users_2026");
    expect(assertIdentifier(" 客户表 ", "表名")).toBe("客户表");
    expect(assertIdentifier("a$b", "表名")).toBe("a$b");
    for (const bad of ["", "1abc", "a b", "a;b", "a.b", 'a"b', "x".repeat(64), null]) {
      expect(() => assertIdentifier(bad, "表名")).toThrow(/表名/);
    }
  });

  it("字符串字面量", () => {
    expect(stringLiteral(dialectOf("postgres"), "it's")).toBe("'it''s'");
    expect(stringLiteral(dialectOf("mysql"), String.raw`it\'s`)).toBe(String.raw`'it\\''s'`);
  });

  it("类型判定：三种库对同类字段的归类", () => {
    const cases: Array<[DbType, string, string]> = [
      ["sqlite", "INTEGER", "integer"],
      ["sqlite", "BIGINT", "integer"],
      ["sqlite", "REAL", "decimal"],
      ["sqlite", "NUMERIC(10,2)", "decimal"],
      ["sqlite", "TEXT", "text"],
      ["sqlite", "VARCHAR(20)", "text"],
      ["sqlite", "BOOLEAN", "boolean"],
      ["sqlite", "DATETIME", "date"],
      ["sqlite", "JSON", "json"],
      ["sqlite", "BLOB", "binary"],
      ["sqlite", "", "other"],
      ["postgres", "integer", "integer"],
      ["postgres", "bigint", "integer"],
      ["postgres", "numeric(8,2)", "decimal"],
      ["postgres", "double precision", "decimal"],
      ["postgres", "text", "text"],
      ["postgres", "character varying(40)", "text"],
      ["postgres", "boolean", "boolean"],
      ["postgres", "date", "date"],
      ["postgres", "timestamp with time zone", "date"],
      ["postgres", "jsonb", "json"],
      ["postgres", "text[]", "json"],
      ["postgres", "bytea", "binary"],
      ["postgres", "uuid", "text"],
      ["postgres", "interval", "other"],
      ["mysql", "int", "integer"],
      ["mysql", "bigint unsigned", "integer"],
      ["mysql", "decimal(10,2)", "decimal"],
      ["mysql", "double", "decimal"],
      ["mysql", "varchar(255)", "text"],
      ["mysql", "text", "text"],
      ["mysql", "tinyint(1)", "boolean"],
      ["mysql", "date", "date"],
      ["mysql", "datetime", "date"],
      ["mysql", "timestamp", "date"],
      ["mysql", "json", "json"],
      ["mysql", "blob", "binary"],
      ["mysql", "geometry", "other"],
    ];
    for (const [t, type, cls] of cases) expect(dialectOf(t).classOf(type), `${t} ${type}`).toBe(cls);
  });

  it("输入按字段类型解析", () => {
    const pg = dialectOf("postgres");
    const my = dialectOf("mysql");
    const sq = dialectOf("sqlite");
    expect(parseInput(sq, "INTEGER", "12")).toBe(12);
    expect(parseInput(sq, "INTEGER", "true")).toBe(1);
    expect(parseInput(sq, "INTEGER", "False")).toBe(0);
    expect(parseInput(sq, "REAL", "12.5")).toBe("12.5");
    expect(parseInput(sq, "NUMERIC(10,2)", "9007199254740993")).toBe("9007199254740993");
    expect(parseInput(pg, "boolean", "TRUE")).toBe(true);
    expect(parseInput(pg, "boolean", "0")).toBe(false);
    expect(parseInput(pg, "jsonb", '{"a":[1,2]}')).toBe('{"a":[1,2]}');
    expect(parseInput(pg, "bytea", "AQID")).toEqual(Buffer.from([1, 2, 3]));
    expect(parseInput(my, "datetime", "2026-05-06 07:08:09")).toBe("2026-05-06 07:08:09");
    expect(parseInput(pg, "text", "  原样  ")).toBe("原样");
    for (const [d, type, text] of [
      [sq, "INTEGER", "abc"], [sq, "REAL", ""], [pg, "boolean", "maybe"], [pg, "jsonb", "{bad"], [pg, "bytea", "not base64!"], [my, "int", "12; DROP"],
    ] as const) {
      expect(() => parseInput(d, type, text), `${type} ${text}`).toThrow(/收到的是|要填|base64/);
    }
    expect(parseInput(pg, "boolean", "yes")).toBe(true);
  });

  it("默认值只接受字面量与两种内置取值", () => {
    const c = (extra: Partial<Parameters<typeof renderDefault>[2]> = {}) => ({
      name: "a", type: "text" as const, length: null, precision: null, scale: null, nullable: true, primaryKey: false,
      defaultKind: "none" as const, defaultText: null, ...extra,
    });
    expect(renderDefault(dialectOf("sqlite"), "TEXT", c())).toBe("");
    // 引号被写成两个，整段仍是同一个字符串，后面的 DROP 不可能变成一条独立语句
    expect(renderDefault(dialectOf("sqlite"), "TEXT", c({ defaultKind: "value", defaultText: "'); DROP TABLE t; --" }))).toBe(` DEFAULT '''); DROP TABLE t; --'`);
    expect(renderDefault(dialectOf("mysql"), "TEXT", c({ defaultKind: "value", defaultText: "hi" }))).toBe(" DEFAULT ('hi')");
    expect(renderDefault(dialectOf("mysql"), "TEXT", c({ defaultKind: "now" }))).toBe(" DEFAULT CURRENT_TIMESTAMP");
    expect(renderDefault(dialectOf("sqlite"), "TEXT", c({ defaultKind: "uuid" }))).toBe("");
    expect(renderDefault(dialectOf("postgres"), "uuid", c({ defaultKind: "uuid" }))).toBe(" DEFAULT gen_random_uuid()");
    expect(renderDefault(dialectOf("postgres"), "integer", c({ defaultKind: "value", defaultText: "42" }))).toBe(" DEFAULT 42");
    expect(renderDefault(dialectOf("postgres"), "boolean", c({ defaultKind: "value", defaultText: "true" }))).toBe(" DEFAULT TRUE");
    expect(() => renderDefault(dialectOf("postgres"), "integer", c({ defaultKind: "value", defaultText: "1; DROP TABLE t" }))).toThrow(/默认值/);
    expect(() => renderDefault(dialectOf("postgres"), "boolean", c({ defaultKind: "value", defaultText: "maybe" }))).toThrow(/默认值/);
  });

  it("拼 SQL：标识符加引号，值走参数", () => {
    const d = dialectOf("postgres");
    const q = new Sql(d).raw("UPDATE ").id('us"ers').raw(" SET ").assignments([["name", "x"], ["score", 1.5]]).raw(" WHERE ").id("id").raw(" = ").value(7);
    expect(q.text).toBe('UPDATE "us""ers" SET "name" = $1, "score" = $2 WHERE "id" = $3');
    expect(q.params).toEqual(["x", 1.5, 7]);
    const ins = new Sql(dialectOf("mysql")).raw("INSERT INTO ").id("t").raw(" (").id("a").raw(", ").id("b").raw(") VALUES ").tuple([1, null]);
    expect([ins.text, ins.params]).toEqual(["INSERT INTO `t` (`a`, `b`) VALUES (?, ?)", [1, null]]);
  });
});

describe("只读通道的入口哨兵", () => {
  it("查询放行", () => {
    for (const sql of ["SELECT 1", "  select 1", "WITH x AS (SELECT 1) SELECT * FROM x", "SHOW TABLES", "DESCRIBE t", "EXPLAIN SELECT 1", "(SELECT 1)", "/* c */ SELECT 1", "-- c\nSELECT 1", "/* a */ /* b */ (SELECT 1)"]) {
      expect(() => assertReadStatement(sql), sql).not.toThrow();
    }
  });

  it("不是查询就不碰数据库，包括藏在注释后面的", () => {
    for (const sql of ["", "   ", "UPDATE t SET a = 1", "DELETE FROM t", "DROP TABLE t", "INSERT INTO t VALUES (1)", "CREATE TABLE t (a int)", "TRUNCATE t", "/* ok */ DROP TABLE t", "-- c\nDROP TABLE t", "PRAGMA journal_mode = WAL", "/* 没闭合 DROP TABLE t"]) {
      expect(() => assertReadStatement(sql), sql || "(空)").toThrow(/只读通道不执行/);
    }
    expect(code(((): unknown => { try { assertReadStatement("DROP TABLE t"); } catch (e) { return e; } })())).toBe("readonly");
  });
});
