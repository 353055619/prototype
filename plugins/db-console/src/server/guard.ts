import type { DbType, Risk } from "../shared/types.ts";
import { UserError } from "./errors.ts";

export class GuardError extends UserError {}

export type TokenType = "word" | "string" | "ident" | "number" | "param" | "op" | "comment";

export interface Token {
  t: TokenType;
  v: string;
  s: number;
  e: number;
}

export interface NormalizedSql {
  text: string;
  tokens: Token[];
}

const OPS = "+-/<>=~!@#%^&|`?:";
const WORD_START = /[A-Za-z_\u0080-\uffff]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const NUMBER = /^(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/;
const NUMBER_SUFFIX = /^[A-Za-z_][A-Za-z0-9_]*/;
const DOLLAR = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/;

const READ_HEADS = new Set(["SELECT", "WITH", "SHOW", "DESCRIBE", "DESC"]);
const WRITE_HEADS = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE", "CREATE", "ALTER", "DROP", "TRUNCATE", "GRANT", "REVOKE", "COPY",
  "CALL", "DO", "VACUUM", "REINDEX", "SET", "USE", "BEGIN", "START", "COMMIT", "ROLLBACK", "SAVEPOINT", "LOCK",
]);

/**
 * 在 SELECT / WITH 里出现即判定为写的保留字。只收三种库里都不能未加引号当标识符用、
 * 且不是内置函数名的词——TRUNCATE 是 PostgreSQL 的取整函数，所以只在语句开头才判它。
 */
const RESERVED_WRITES = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "CREATE", "ALTER", "DROP", "GRANT", "REVOKE", "COPY", "INTO",
]);

/** 有副作用或会拖住会话的函数：只读会话挡不住它们，所以在分级时就拒绝 */
const BLOCKED_FUNCTIONS: Record<DbType, Set<string>> = {
  postgres: new Set([
    "pg_terminate_backend", "pg_cancel_backend", "pg_sleep", "pg_sleep_for", "pg_sleep_until",
    "pg_read_file", "pg_read_binary_file", "pg_stat_file", "pg_ls_dir", "pg_ls_logdir", "pg_ls_waldir",
    "pg_ls_archive_statusdir", "pg_ls_tmpdir", "pg_ls_logicalsnapdir", "pg_ls_logicalmapsdir", "pg_ls_replslotdir",
    "lo_import", "lo_export", "lo_unlink", "lo_truncate", "lo_truncate64", "set_config", "pg_reload_conf",
    "pg_rotate_logfile", "pg_switch_wal", "pg_walfile_name", "pg_walfile_name_offset", "pg_create_restore_point",
    "pg_start_backup", "pg_stop_backup", "pg_backup_start", "pg_backup_stop", "pg_file_write", "pg_file_rename",
    "pg_file_unlink", "pg_log_backend_memory_contexts", "pg_advisory_lock", "pg_advisory_lock_shared",
    "pg_advisory_xact_lock", "pg_advisory_xact_lock_shared", "pg_try_advisory_lock",
    "pg_try_advisory_lock_shared", "pg_try_advisory_xact_lock", "pg_try_advisory_xact_lock_shared",
    "pg_advisory_unlock_all", "nextval", "setval", "dblink", "dblink_exec",
  ]),
  mysql: new Set(["sleep", "benchmark", "load_file", "get_lock", "release_lock", "release_all_locks", "is_free_lock", "is_used_lock"]),
  sqlite: new Set(["load_extension", "randomblob", "zeroblob"]),
};

const SQLITE_PRAGMAS = new Set([
  "table_info", "table_xinfo", "foreign_key_list", "index_list", "index_info", "index_xinfo", "column_list",
  "database_list", "function_list", "pragma_list", "compile_options", "collation_list", "module_list", "table_list",
  "page_count", "page_size", "max_page_count", "encoding", "user_version", "application_id", "schema_version",
  "journal_mode", "locking_mode", "synchronous", "foreign_keys", "cache_size", "freelist_count", "auto_vacuum",
  "busy_timeout", "wal_autocheckpoint", "case_sensitive_like", "defer_foreign_keys", "full_column_names",
  "ignore_check_constraints", "legacy_alter_table", "recursive_triggers", "reverse_unordered_selects", "secure_delete",
]);

function isWhitespace(c: string | undefined): boolean {
  return c !== undefined && /\s/.test(c);
}

/** 词单元用原始文本；注释单元只记位置。 */
function lex(sql: string, d: DbType): Token[] {
  const out: Token[] = [];
  const n = sql.length;
  let i = 0;

  const push = (t: TokenType, s: number, e: number) => out.push({ t, v: sql.slice(s, e), s, e });

  /** 从 s + 1 起读完一个 '…' 串 */
  const scanSingleQuoted = (s: number, backslash: boolean): number => {
    let j = s + 1;
    while (j < n) {
      if (backslash && sql[j] === "\\") {
        j += 2;
        continue;
      }
      if (sql[j] === "'") {
        if (sql[j + 1] === "'") {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    throw new GuardError("unterminated_string", "有字符串没有闭合。");
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    if (isWhitespace(c)) {
      i++;
      continue;
    }

    // 注释：-- 到行尾；# 到行尾（仅 MySQL）
    if (c === "-" && next === "-" && (d !== "mysql" || i + 2 >= n || isWhitespace(sql[i + 2]))) {
      let j = sql.indexOf("\n", i);
      if (j < 0) j = n;
      push("comment", i, j);
      i = j;
      continue;
    }
    if (c === "#" && d === "mysql") {
      let j = sql.indexOf("\n", i);
      if (j < 0) j = n;
      push("comment", i, j);
      i = j;
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (d === "postgres" && sql.startsWith("/*", j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith("*/", j)) {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      if (depth > 0) throw new GuardError("unterminated_comment", "有注释没有闭合。");
      push("comment", i, j);
      i = j;
      continue;
    }

    // PostgreSQL 的 $$…$$ 与 $tag$…$tag$
    if (c === "$" && d === "postgres") {
      const m = DOLLAR.exec(sql.slice(i, i + 200));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        if (close < 0) throw new GuardError("unterminated_string", "有 $$ 字符串没有闭合。");
        push("string", i, close + m[0].length);
        i = close + m[0].length;
        continue;
      }
    }

    // 字符串
    if (c === "'") {
      const end = scanSingleQuoted(i, d === "mysql");
      push("string", i, end);
      i = end;
      continue;
    }

    // 单词：可能是关键字、标识符，或带前缀的字符串（E'…'、N'…'、X'…'）
    if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < n && WORD_CHAR.test(sql[j])) j++;
      if (sql[j] === "'") {
      // 带前缀的字符串：E'…'（PostgreSQL，反斜杠是转义符）、N'…'、X'…'，以及 MySQL 的字符集前缀
      const escape = d === "mysql" || /^e$/i.test(sql.slice(i, j));
      const end = scanSingleQuoted(j, escape);
        push("string", i, end);
        i = end;
        continue;
      }
      push("word", i, j);
      i = j;
      continue;
    }

    // 带引号的标识符（MySQL 里双引号默认是字符串）
    if (c === '"' || c === "`") {
      const closeCh = c;
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new GuardError("unterminated_string", "有引号没有闭合。");
        if (sql[j] === closeCh) {
          if (sql[j + 1] === closeCh) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      push(c === "`" ? "ident" : d === "mysql" ? "string" : "ident", i, j);
      i = j;
      continue;
    }

    // 数字
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(next ?? ""))) {
      const m = NUMBER.exec(sql.slice(i, i + 80));
      const len = m ? m[0].length : 1;
      const suffix = NUMBER_SUFFIX.exec(sql.slice(i + len, i + len + 64));
      const end = i + len + (suffix ? suffix[0].length : 0);
      push("number", i, end);
      i = end;
      continue;
    }

    // $1 这类参数
    if (c === "$" && /[0-9]/.test(next ?? "")) {
      let j = i + 2;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      push("param", i, j);
      i = j;
      continue;
    }

    if (OPS.includes(c)) {
      let j = i + 1;
      // 连续的运算符字符是一个记号，但不能吞掉后面新开始的注释
      while (j < n && OPS.includes(sql[j]) && !sql.startsWith("--", j) && !sql.startsWith("/*", j)) j++;
      // 末尾的 + - 紧挨着字母或数字时不属于运算符（a+-b 即 a + (-b)）
      if (j - i > 1 && (sql[j - 1] === "+" || sql[j - 1] === "-") && (WORD_START.test(sql[j] ?? "") || /[0-9]/.test(sql[j] ?? ""))) {
        j--;
      }
      push("op", i, j);
      i = j;
      continue;
    }

    // 其余单个符号（括号、逗号、分号、点等）
    push("op", i, i + 1);
    i++;
  }
  return out;
}

/** 去掉注释并重新拼出要执行的文本。注释替换成一个空格，其余保留原样。 */
export function normalizeSql(sql: string, d: DbType): NormalizedSql {
  if (typeof sql !== "string" || !sql.trim()) {
    throw new GuardError("empty_sql", "没有要执行的 SQL。");
  }
  if (sql.length > 100_000) {
    throw new GuardError("too_long", "SQL 太长（最多 100000 个字符）。");
  }
  const all = lex(sql, d);
  const tokens = all.filter((t) => t.t !== "comment");
  let text = "";
  let cursor = 0;
  for (const t of all) {
    if (t.t === "comment") {
      text += sql.slice(cursor, t.s) + " ";
      cursor = t.e;
    }
  }
  text += sql.slice(cursor);
  return { text: text.trim(), tokens };
}

/** 在顶层的分号处切开。 */
export function splitStatements(norm: NormalizedSql): Token[][] {
  const out: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  for (const t of norm.tokens) {
    if (t.t === "op" && t.v === "(") depth++;
    if (t.t === "op" && t.v === ")") depth--;
    if (t.t === "op" && t.v === ";" && depth <= 0) {
      if (current.length) out.push(current);
      current = [];
      continue;
    }
    current.push(t);
  }
  if (current.length) out.push(current);
  return out;
}

/** 一条语句在规范化文本里的样子。 */
export function renderStatement(tokens: Token[]): string {
  if (!tokens.length) return "";
  return tokens[0].v + tokens.slice(1).map((t, i) => (t.s === tokens[i].e ? "" : " ") + t.v).join("");
}

/** 只读通道允许的语句开头 */
const READ_CHANNEL_HEADS = new Set(["SELECT", "WITH", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "VALUES", "TABLE"]);

/**
 * 只读通道的入口哨兵：不是查询就不碰数据库。
 *
 * 这是分级之外的第二道闸。MySQL 上尤其需要——它的 DDL 会隐式提交事务、
 * 把只读事务提前结束再照常执行，数据库自身拦不住。
 */
export function assertReadStatement(sql: string): void {
  let s = sql;
  // 去掉开头的空白、注释与括号
  for (let guard = 0; guard < 20; guard++) {
    const t = s.trimStart();
    if (t.startsWith("/*")) {
      const end = t.indexOf("*/");
      if (end < 0) break;
      s = t.slice(end + 2);
    } else if (t.startsWith("--") || (t.startsWith("#") && !t.startsWith("#>"))) {
      const end = t.indexOf("\n");
      if (end < 0) {
        s = "";
        break;
      }
      s = t.slice(end + 1);
    } else if (t.startsWith("(")) {
      s = t.slice(1);
    } else {
      s = t;
      break;
    }
  }
  const head = /^[A-Za-z]+/.exec(s)?.[0]?.toUpperCase() ?? "";
  if (!READ_CHANNEL_HEADS.has(head)) {
    throw new GuardError("readonly", "这条语句不是查询，只读通道不执行。");
  }
}

/** 词单元的大写形式；其它类型的单元返回空串 */
export function upper(t: { t: string; v: string }): string {
  return t.t === "word" ? t.v.toUpperCase() : "";
}

export type ReadVerdict = { ok: true; head: string } | { ok: false; code: string; message: string };

/** 这条语句是否可以不经确认、在只读会话里执行。 */
export function classifyRead(tokens: Token[], d: DbType): ReadVerdict {
  if (!tokens.length) return { ok: false, code: "empty_sql", message: "没有要执行的 SQL。" };
  let start = 0;
  let head = upper(tokens[0]);
  if (!head) return { ok: false, code: "not_read", message: "只允许查询语句（SELECT、WITH、SHOW、DESCRIBE、EXPLAIN）。" };

  // EXPLAIN [ANALYZE] [(…)] <语句>：按被解释的语句判定
  if (head === "EXPLAIN") {
    start = tokens.findIndex((t, i) => i > 0 && (READ_HEADS.has(upper(t)) || WRITE_HEADS.has(upper(t))));
    if (start < 0) return { ok: false, code: "not_read", message: "EXPLAIN 后面没有可识别的语句。" };
    head = upper(tokens[start]);
  }

  const reject = (code: string, message: string): ReadVerdict => ({ ok: false, code, message });

  if (head === "PRAGMA") {
    if (d !== "sqlite") return reject("not_read", "PRAGMA 只在 SQLite 里可用。");
    const rest = tokens.slice(start + 1);
    const isWord = (t: Token | undefined): t is Token => t?.t === "word";
    const isDot = (t: Token | undefined): boolean => t?.t === "op" && t.v === ".";
    // PRAGMA 名字 [schema.]name，后面最多跟一个不带赋值的参数
    let k: number;
    let name: string;
    if (isWord(rest[0]) && isDot(rest[1]) && isWord(rest[2])) {
      name = rest[2].v.toLowerCase();
      k = 3;
    } else if (isWord(rest[0])) {
      name = rest[0].v.toLowerCase();
      k = 1;
    } else {
      return reject("not_read", "无法识别这个 PRAGMA。");
    }
    const tail = rest.slice(k);
    const isAtom = (t: Token | undefined): boolean => t?.t === "word" || t?.t === "ident" || t?.t === "number" || t?.t === "string";
    const argOk =
      tail.length === 0 ||
      (tail.length === 1 && tail[0]?.t === "ident") ||
      (tail.length === 3 && tail[0]?.t === "op" && tail[0].v === "(" && isAtom(tail[1]) && tail[2]?.t === "op" && tail[2].v === ")");
    return SQLITE_PRAGMAS.has(name) && argOk
      ? { ok: true, head: "PRAGMA" }
      : reject("not_read", `不允许执行 PRAGMA ${name}，只能查看白名单内的只读 PRAGMA。`);
  }

  if (head === "SHOW" || head === "DESCRIBE" || head === "DESC" || head === "EXPLAIN") {
    return { ok: true, head };
  }

  if (!READ_HEADS.has(head)) {
    return reject("not_read", `「${head}」不是查询语句。要执行写操作请用 db_execute，它会先请用户确认。`);
  }

  // SELECT / WITH：逐个词检查。字符串和带引号的名字不会被当成关键字，
  // 但带引号的函数名照样要查——"pg_sleep"(5) 是合法调用。
  const blocked = BLOCKED_FUNCTIONS[d];
  for (let i = start + 1; i < tokens.length; i++) {
    const t = tokens[i];
    const w = upper(t);
    const nextIsParen = tokens[i + 1]?.t === "op" && tokens[i + 1].v.startsWith("(");
    if (RESERVED_WRITES.has(w)) {
      // MySQL 的 INSERT(str, pos, len, newstr) 是字符串函数
      if (d === "mysql" && w === "INSERT" && nextIsParen) continue;
      return reject("write_in_read", `查询语句里出现了写入或改结构的保留字 ${w}，不能当作查询执行。`);
    }
    if (w === "FOR" && ["UPDATE", "SHARE", "NO", "KEY"].includes(upper(tokens[i + 1] ?? t))) {
      return reject("lock_in_read", "查询里不允许加锁读取（FOR UPDATE / FOR SHARE）。");
    }
    if (w === "LOCK" && upper(tokens[i + 1] ?? t) === "IN") {
      return reject("lock_in_read", "查询里不允许加锁读取（LOCK IN SHARE MODE）。");
    }
    if ((t.t === "word" || t.t === "ident") && blocked.has(bareName(t).toLowerCase()) && nextIsParen) {
      return reject("blocked_function", `函数 ${bareName(t)}() 有副作用或会拖住会话，不能在查询里调用。`);
    }
  }
  return { ok: true, head };
}

/** 去掉标识符外层的引号 */
function bareName(t: Token): string {
  return t.t === "ident" ? t.v.slice(1, -1).replaceAll(t.v[0] + t.v[0], t.v[0]) : t.v;
}

/** 标题在遇到这些词时结束；DELETE 的 FROM 除外 */
const TITLE_STOP = new Set(["SET", "VALUES", "WHERE", "RETURNING", "SELECT", "USING", "ON", "TO", "IF", "FOR"]);

export interface WriteAssessment {
  risk: Risk;
  /** 给人看的一句话标题，例如 "DROP TABLE public.users" */
  title: string;
}

/** 非查询语句的风险等级。任何写操作都要确认，这里的等级只影响确认框有多严。 */
export function assessWrite(tokens: Token[]): WriteAssessment {
  const words: string[] = [];
  for (const t of tokens) {
    if (t.t === "word") words.push(t.v.toUpperCase());
  }
  const first = words[0] ?? "";
  const second = words[1] ?? "";
  const has = (w: string) => words.includes(w);

  let risk: Risk = "medium";
  const isDml = first === "DELETE" || first === "UPDATE" || (first === "WITH" && (has("DELETE") || has("UPDATE")));
  if (first === "DROP" && ["TABLE", "DATABASE", "DB", "SCHEMA", "ROLE", "USER", "OWNED"].includes(second)) risk = "high";
  else if (first === "TRUNCATE") risk = "high";
  else if (first === "ALTER" && has("DROP")) risk = "high";
  else if (isDml && !has("WHERE")) risk = "high";
  else if (first === "GRANT" || first === "REVOKE") risk = "high";
  else if (["CREATE", "ALTER", "DROP"].includes(first) && (second === "ROLE" || second === "USER")) risk = "high";
  else if (has("SHUTDOWN") || first === "KILL" || first === "RESTART" || first === "REASSIGN") risk = "high";

  // 标题：动词 + 对象 + 名称，到左括号、逗号或 SET / WHERE 之类为止，最多 6 段
  const parts: string[] = [];
  for (let i = 0; i < tokens.length && parts.length < 6; i++) {
    const t = tokens[i];
    if (t.t === "op") {
      if (t.v === "(" || t.v === ",") break;
      if (t.v !== ".") break;
      if (parts.length) {
        const prev = parts.pop();
        const nextTok = tokens[i + 1];
        if (prev !== undefined && nextTok && (nextTok.t === "word" || nextTok.t === "ident")) {
          parts.push(`${prev}.${bareName(nextTok)}`);
          i++;
        } else if (prev !== undefined) {
          parts.push(prev);
        }
      }
      continue;
    }
    if (t.t === "word" && parts.length && TITLE_STOP.has(t.v.toUpperCase())) {
      if (words[0] === "DELETE" && t.v.toUpperCase() === "FROM") {
        parts.push("FROM");
        continue;
      }
      break;
    }
    if (t.t === "word" || t.t === "ident" || t.t === "number") parts.push(bareName(t));
  }
  const title = parts.join(" ") || first || "SQL";
  return { risk, title: title.length > 80 ? title.slice(0, 77) + "…" : title };
}
