/** 面向用户的错误：code 供界面分支，message 是给用户看的原因。 */
export class UserError extends Error {
  code: string;
  detail: string | undefined;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = "UserError";
    this.code = code;
    this.detail = detail;
  }
}

export function fail(code: string, message: string, detail?: string): never {
  throw new UserError(code, message, detail);
}

interface DbErrorLike {
  message?: string;
  code?: string | number;
  errno?: number;
  sqlState?: string;
  detail?: string;
  hint?: string;
  constraint?: string;
  table?: string;
  column?: string;
}

/** 把数据库原始报错翻译成用户能读懂的原因，原文保留在 detail 里。 */
export function dbError(dialect: string, e: unknown, fallback: string): UserError {
  const err = (e ?? {}) as DbErrorLike;
  const raw = [err.message, err.detail, err.hint].filter(Boolean).join(" ");
  const text = raw.toLowerCase();

  const pick = (code: string, message: string): UserError => new UserError(code, message, raw || fallback);

  if (dialect === "postgres") {
    const c = String(err.code ?? "");
    if (c === "23505") return pick("conflict", "已有相同的值，违反唯一约束。");
    if (c === "23503") return pick("constraint", "其它表的数据引用着这条记录，不能这样改。");
    if (c === "23502") return pick("constraint", "有必填字段没有填值。");
    if (c === "22P02" || c === "22007" || c === "22008") return pick("invalid", "填写的值格式不对，数据库无法识别。");
    if (c === "42601") return pick("syntax", "SQL 语法有误。");
    if (c === "42P01") return pick("not_found", "表不存在，可能已被删除或改名。");
    if (c === "42703") return pick("not_found", "字段不存在，可能已被删除或改名。");
    if (c === "3D000") return pick("not_found", "数据库不存在。");
    if (c === "28P01") return pick("auth", "账号或密码不对。");
    if (c === "3D000" || c === "42501") return pick("denied", "该账号没有权限执行这个操作。");
    if (c === "57014") return pick("timeout", "语句执行超时，已中断。");
    if (c === "25006") return pick("readonly", "数据库拒绝了写入：当前是只读会话。");
    if (c === "55P03") return pick("busy", "数据正被其它连接占用，请稍后再试。");
    if (c === "ECONNREFUSED" || text.includes("econnrefused")) return pick("unreachable", "连不上数据库，请检查地址、端口，以及数据库服务是否在运行。");
    if (text.includes("timeout")) return pick("timeout", "连接或查询超时。");
    if (text.includes("password authentication failed")) return pick("auth", "账号或密码不对。");
    if (text.includes("does not exist")) return pick("not_found", "对象不存在，可能已被删除或改名。");
  } else if (dialect === "mysql") {
    const n = Number(err.errno ?? err.code);
    if (n === 1062) return pick("conflict", "已有相同的值，违反唯一约束。");
    if (n === 1451 || n === 1452) return pick("constraint", "其它表的数据引用着这条记录，不能这样改。");
    if (n === 1048 || n === 1364) return pick("constraint", "有必填字段没有填值。");
    if (n === 1064) return pick("syntax", "SQL 语法有误。");
    if (n === 1146) return pick("not_found", "表不存在，可能已被删除或改名。");
    if (n === 1054) return pick("not_found", "字段不存在，可能已被删除或改名。");
    if (n === 1049) return pick("not_found", "数据库不存在。");
    if (n === 1045 || n === 1044) return pick("auth", "账号、密码或权限不对。");
    if (n === 1142) return pick("denied", "该账号没有权限执行这个操作。");
    if (n === 3024) return pick("timeout", "语句执行超时，已中断。");
    if (n === 1792 || text.includes("read-only transaction")) return pick("readonly", "数据库拒绝了写入：当前是只读会话。");
    if (text.includes("econnrefused")) return pick("unreachable", "连不上数据库，请检查地址、端口，以及数据库服务是否在运行。");
    if (text.includes("ETIMEDOUT") || text.includes("timeout")) return pick("timeout", "连接或查询超时。");
  } else {
    if (text.includes("unique")) return pick("conflict", "已有相同的值，违反唯一约束。");
    if (text.includes("foreign key")) return pick("constraint", "其它表的数据引用着这条记录，不能这样改。");
    if (text.includes("notnull") || text.includes("not null")) return pick("constraint", "有必填字段没有填值。");
    if (text.includes("syntax error")) return pick("syntax", "SQL 语法有误。");
    if (text.includes("no such table")) return pick("not_found", "表不存在，可能已被删除或改名。");
    if (text.includes("no such column")) return pick("not_found", "字段不存在，可能已被删除或改名。");
    if (text.includes("readonly") || text.includes("read-only")) return pick("readonly", "数据库拒绝了写入：当前是以只读方式打开的。");
    if (text.includes("database is locked") || text.includes("busy")) return pick("busy", "数据库文件正被其它程序占用，请稍后再试。");
    if (text.includes("file is not a database")) return pick("invalid", "这个文件不是有效的 SQLite 数据库。");
    if (text.includes("unable to open")) return pick("unreachable", "打不开数据库文件，请检查路径和读取权限。");
  }
  return pick("db_error", fallback);
}
