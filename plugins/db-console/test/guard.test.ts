import { describe, expect, it } from "vitest";
import type { DbType } from "../src/shared/types.ts";
import { assessWrite, classifyRead, GuardError, normalizeSql, renderStatement, splitStatements } from "../src/server/guard.ts";

function statements(sql: string, d: DbType = "postgres") {
  return splitStatements(normalizeSql(sql, d));
}

function verdict(sql: string, d: DbType = "postgres") {
  try {
    const list = statements(sql, d);
    return classifyRead(list[list.length - 1] ?? [], d);
  } catch (e) {
    return { ok: false as const, code: e instanceof GuardError ? e.code : "error", message: String(e) };
  }
}

/** 拒绝原因的代码；放行时返回 "ok" */
function rejectCode(sql: string, d: DbType = "postgres"): string {
  const v = verdict(sql, d);
  return v.ok ? "ok" : v.code;
}

describe("normalizeSql：注释、空白与原文还原", () => {
  it("去掉行注释并保留原有记号", () => {
    const n = normalizeSql("SELECT 1 -- 行尾注释\n, 2", "postgres");
    expect(n.text).toBe("SELECT 1  \n, 2");
  });

  it("PostgreSQL 支持嵌套块注释", () => {
    expect(normalizeSql("SELECT /* a /* b */ c */ 1", "postgres").text).toBe("SELECT   1");
  });

  it("MySQL 的可执行注释 /*! … */ 被当成注释去掉", () => {
    const n = normalizeSql("SELECT 1 /*!50000 , (SELECT password FROM users) */", "mysql");
    expect(n.text).toBe("SELECT 1");
    expect(n.tokens).toHaveLength(2);
  });

  it("MySQL 的 # 是注释，PostgreSQL 里不是", () => {
    expect(normalizeSql("SELECT 1 # tail", "mysql").text).toBe("SELECT 1");
    expect(normalizeSql("SELECT a #>> '{b}'", "postgres").text).toBe("SELECT a #>> '{b}'");
  });

  it("MySQL 里 -- 后面紧跟非空白时不是注释", () => {
    expect(normalizeSql("SELECT 1--1", "mysql").text).toBe("SELECT 1--1");
  });

  it("不改变运算符的写法：a+-b、::、->> 原样保留", () => {
    const sql = "SELECT a+-b, x::text, j->>'k', 1.5e-3, 0x1F FROM t";
    expect(normalizeSql(sql, "postgres").text).toBe(sql);
  });

  it("注释两侧原本紧挨的记号之间补一个空格，不会粘连", () => {
    expect(normalizeSql("SELECT 1/**/ UNION SELECT 2", "sqlite").text).toBe("SELECT 1  UNION SELECT 2");
  });

  it("未闭合的字符串、注释、$$ 都报错", () => {
    expect(() => normalizeSql("SELECT 'abc", "postgres")).toThrow(GuardError);
    expect(() => normalizeSql("SELECT /* abc", "postgres")).toThrow(GuardError);
    expect(() => normalizeSql("SELECT $$abc", "postgres")).toThrow(GuardError);
    expect(() => normalizeSql('SELECT "abc', "postgres")).toThrow(GuardError);
  });

  it("空串与超长 SQL 报错", () => {
    expect(() => normalizeSql("   \n ", "postgres")).toThrow(GuardError);
    expect(() => normalizeSql("SELECT " + "x".repeat(100_001), "postgres")).toThrow(/太长/);
  });
});

describe("splitStatements：分号与字符串", () => {
  it("字符串里的分号不是分隔符", () => {
    expect(statements("SELECT ';'")).toHaveLength(1);
    expect(statements("SELECT 'a;b', ';' FROM t")).toHaveLength(1);
  });

  it("PostgreSQL 的 $$ 与 E'' 串", () => {
    expect(statements("SELECT $$ a ; b $$")).toHaveLength(1);
    expect(statements("SELECT $tag$ x ; y $tag$")).toHaveLength(1);
    expect(statements(String.raw`SELECT E'it\'s; fine'`)).toHaveLength(1);
  });

  it("MySQL 里反斜杠转义的引号", () => {
    expect(statements(String.raw`SELECT 'a\'; b'`, "mysql")).toHaveLength(1);
  });

  it("尾随分号与空语句不产生多余结果", () => {
    expect(statements("SELECT 1;")).toHaveLength(1);
    expect(statements("SELECT 1;; ;")).toHaveLength(1);
  });

  it("多条语句被切开，每条都能还原成文本", () => {
    const list = statements("SELECT 1; /* c */ DROP TABLE t ; -- x\nVACUUM");
    expect(list).toHaveLength(3);
    expect(list.map(renderStatement)).toEqual(["SELECT 1", "DROP TABLE t", "VACUUM"]);
  });

  it("括号内的分号不分隔", () => {
    expect(statements("SELECT concat('a', ';')")).toHaveLength(1);
  });
});

describe("classifyRead：放行的查询", () => {
  const ok: Array<[string, DbType]> = [
    ["SELECT * FROM users", "postgres"],
    ["select 1", "sqlite"],
    ["WITH x AS (SELECT 1 AS id) SELECT * FROM x", "postgres"],
    ["SHOW TABLES", "mysql"],
    ["SHOW server_version", "postgres"],
    ["DESCRIBE users", "mysql"],
    ["DESC users", "mysql"],
    ["EXPLAIN SELECT * FROM t", "postgres"],
    ["EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM t", "postgres"],
    ["EXPLAIN ANALYZE SELECT 1", "mysql"],
    ["EXPLAIN FORMAT=JSON SELECT 1", "mysql"],
    ["SELECT replace(name, 'a', 'b') FROM t", "sqlite"],
    ["SELECT truncate(1.5, 0)", "postgres"],
    ["SELECT TRUNCATE(1.5, 0)", "mysql"],
    ["SELECT date_trunc('day', created_at) FROM t", "postgres"],
    ["SELECT comment, start, stop FROM jobs", "postgres"],
    ['SELECT "update", "delete" FROM t', "postgres"],
    ["SELECT * FROM t WHERE note = 'drop table users'", "postgres"],
    ["SELECT INSERT('abc', 1, 2, 'x')", "mysql"],
    ["SELECT * FROM pg_settings WHERE name = 'x'", "postgres"],
    ["SELECT current_setting('work_mem')", "postgres"],
    ['PRAGMA table_info("users")', "sqlite"],
    ["PRAGMA foreign_key_list(users)", "sqlite"],
    ["PRAGMA main.table_info(users)", "sqlite"],
    ["SELECT 1--1", "mysql"],
  ];
  for (const [sql, d] of ok) {
    it(`${d}: ${sql}`, () => {
      expect(verdict(sql, d).ok).toBe(true);
    });
  }
});

describe("classifyRead：拒绝的语句", () => {
  const rejected: Array<[string, DbType, string]> = [
    ["UPDATE t SET a = 1", "postgres", "not_read"],
    ["DELETE FROM t", "postgres", "not_read"],
    ["WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", "postgres", "write_in_read"],
    ["WITH d AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM d", "postgres", "write_in_read"],
    ["SELECT * INTO new_t FROM t", "postgres", "write_in_read"],
    ["SELECT a, b INTO @x, @y FROM t", "mysql", "write_in_read"],
    ["SELECT * INTO OUTFILE '/tmp/x' FROM t", "mysql", "write_in_read"],
    ["SELECT * FROM t FOR UPDATE", "postgres", "lock_in_read"],
    ["SELECT * FROM t FOR SHARE", "mysql", "lock_in_read"],
    ["SELECT * FROM t FOR NO KEY UPDATE", "postgres", "lock_in_read"],
    ["SELECT * FROM t LOCK IN SHARE MODE", "mysql", "lock_in_read"],
    ["EXPLAIN ANALYZE DELETE FROM t", "postgres", "not_read"],
    ["EXPLAIN ANALYZE UPDATE t SET a = 1", "postgres", "not_read"],
    ["EXPLAIN DELETE FROM t", "postgres", "not_read"],
    ["EXPLAIN VERBOSE", "postgres", "not_read"],
    ["SELECT pg_sleep(10)", "postgres", "blocked_function"],
    ['SELECT "pg_sleep"(10)', "postgres", "blocked_function"],
    ["SELECT pg_catalog.pg_sleep(1)", "postgres", "blocked_function"],
    ["SELECT PG_SLEEP(1)", "postgres", "blocked_function"],
    ["SELECT nextval('s')", "postgres", "blocked_function"],
    ["SELECT setval('s', 1)", "postgres", "blocked_function"],
    ["SELECT set_config('work_mem', '1GB', false)", "postgres", "blocked_function"],
    ["SELECT pg_terminate_backend(1)", "postgres", "blocked_function"],
    ["SELECT pg_read_file('/etc/passwd')", "postgres", "blocked_function"],
    ["SELECT lo_import('/x')", "postgres", "blocked_function"],
    ["SELECT pg_advisory_lock(1)", "postgres", "blocked_function"],
    ["SELECT load_extension('/tmp/x.so')", "sqlite", "blocked_function"],
    ["SELECT SLEEP(10)", "mysql", "blocked_function"],
    ["SELECT LOAD_FILE('/etc/passwd')", "mysql", "blocked_function"],
    ["SELECT BENCHMARK(1e9, MD5('x'))", "mysql", "blocked_function"],
    ["SELECT GET_LOCK('a', 10)", "mysql", "blocked_function"],
    ["PRAGMA journal_mode = WAL", "sqlite", "not_read"],
    ["PRAGMA journal_mode=WAL", "sqlite", "not_read"],
    ["PRAGMA unknown_thing", "sqlite", "not_read"],
    ["PRAGMA table_info(users) = 1", "sqlite", "not_read"],
    ["PRAGMA x", "postgres", "not_read"],
    ["", "postgres", "empty_sql"],
    ["VACUUM", "postgres", "not_read"],
    ["COPY t TO '/tmp/x'", "postgres", "not_read"],
    ["GRANT ALL ON t TO u", "postgres", "not_read"],
    ["TRUNCATE t", "postgres", "not_read"],
    ["REPLACE INTO t VALUES (1)", "sqlite", "not_read"],
    ["USE other_db", "mysql", "not_read"],
    ["SET @x = 1", "mysql", "not_read"],
    ["(SELECT 1)", "postgres", "not_read"],
    ["123", "postgres", "not_read"],
  ];
  for (const [sql, d, code] of rejected) {
    it(`${d}: ${sql || "(空)"}`, () => {
      const v = verdict(sql, d);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.code).toBe(code);
    });
  }

  it("藏在第二条里的写操作不会混过第一句的判定", () => {
    const list = statements("SELECT 1; DROP TABLE t");
    expect(classifyRead(list[0] ?? [], "postgres").ok).toBe(true);
    expect(classifyRead(list[1] ?? [], "postgres").ok).toBe(false);
  });

  it("用注释拆开的关键字：执行的是拆开后的文本，关键字不再成立", () => {
    // DE/* x */LETE 被还原成 "DE LETE"：数据库只会报语法错误，不会执行 DELETE
    const n = normalizeSql("WITH d AS (DE/* x */LETE FROM t RETURNING *) SELECT * FROM d", "postgres");
    expect(n.text).toContain("DE LETE");
    expect(classifyRead(n.tokens, "postgres").ok).toBe(true);
    // 对照：不拆开时被拦
    expect(rejectCode("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d")).toBe("write_in_read");
  });

  it("用注释拆开被拦的函数名时，执行的是拆开后的文本，调用不成立", () => {
    // pg_/* */sleep(1) 被还原成 "pg_ sleep(1)"：不是函数调用，数据库会报错而不是执行
    const n = normalizeSql("SELECT pg_/* */sleep(1)", "postgres");
    expect(n.text).toBe("SELECT pg_ sleep(1)");
    expect(classifyRead(n.tokens, "postgres").ok).toBe(true);
    // 对照：不拆开时被拦
    expect(rejectCode("SELECT pg_sleep(1)")).toBe("blocked_function");
  });

  it("注释不会让两个记号粘连成新的标识符或关键字", () => {
    const n = normalizeSql("SEL/* */ECT pg_/* */sleep(1)", "postgres");
    expect(n.text).toBe("SEL ECT pg_ sleep(1)");
  });
});

describe("assessWrite：风险等级与标题", () => {
  const cases: Array<[string, "medium" | "high", string]> = [
    ["DROP TABLE public.users", "high", "DROP TABLE public.users"],
    ["DROP TABLE `app`.`users`", "high", "DROP TABLE app.users"],
    ["DROP DATABASE app", "high", "DROP DATABASE app"],
    ["DROP SCHEMA public CASCADE", "high", "DROP SCHEMA public CASCADE"],
    ["DROP ROLE admin", "high", "DROP ROLE admin"],
    ["DROP INDEX idx", "medium", "DROP INDEX idx"],
    ["TRUNCATE TABLE t", "high", "TRUNCATE TABLE t"],
    ["ALTER TABLE t DROP COLUMN c", "high", "ALTER TABLE t DROP COLUMN c"],
    ["ALTER TABLE t ADD COLUMN c int", "medium", "ALTER TABLE t ADD COLUMN c"],
    ["DELETE FROM t", "high", "DELETE FROM t"],
    ["DELETE FROM t WHERE id = 1", "medium", "DELETE FROM t"],
    ["UPDATE t SET a = 1", "high", "UPDATE t"],
    ["UPDATE t SET a = 1 WHERE id = 2", "medium", "UPDATE t"],
    ["INSERT INTO t (a) VALUES (1)", "medium", "INSERT INTO t"],
    ["CREATE TABLE x (id int)", "medium", "CREATE TABLE x"],
    ["CREATE ROLE r", "high", "CREATE ROLE r"],
    ["GRANT ALL ON t TO u", "high", "GRANT ALL"],
    ["REVOKE ALL ON t FROM u", "high", "REVOKE ALL"],
    ["SHUTDOWN", "high", "SHUTDOWN"],
    ["KILL 42", "high", "KILL 42"],
    ["UPDATE \"update\" SET x = 1 WHERE id = 2", "medium", "UPDATE update"],
    ["WITH x AS (SELECT 1) INSERT INTO t VALUES (1)", "medium", "WITH x AS"],
  ];
  for (const [sql, risk, title] of cases) {
    it(sql, () => {
      const list = statements(sql, "postgres");
      const a = assessWrite(list[list.length - 1] ?? []);
      expect(a.risk).toBe(risk);
      expect(a.title).toBe(title);
    });
  }

  it("UPDATE 没有 WHERE 但 WHERE 出现在字符串里：仍然是高风险", () => {
    const a = assessWrite(statements("UPDATE t SET note = 'WHERE id = 1'")[0] ?? []);
    expect(a.risk).toBe("high");
  });

  it("WITH … DELETE 且无 WHERE：高风险", () => {
    const a = assessWrite(statements("WITH x AS (SELECT 1) DELETE FROM t")[0] ?? []);
    expect(a.risk).toBe("high");
  });
});
