import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { DB_TYPES, type ConnectionRecord, type ConnectionView, type DbType } from "../shared/types.ts";
import { fail } from "./errors.ts";
import type { SecretStore } from "./keychain.ts";

export interface ConnectionInput {
  id?: string | null;
  name?: string | null;
  type?: DbType | null;
  path?: string | null;
  host?: string | null;
  port?: number | string | null;
  user?: string | null;
  /** undefined / null：保持原密码不变；空串：清除密码；其它：替换 */
  password?: string | null;
  database?: string | null;
  ssl?: boolean | null;
}

interface ConfigFile {
  version: 1;
  connections: ConnectionRecord[];
}

const DEFAULT_PORTS: Record<DbType, number> = { sqlite: 0, postgres: 5432, mysql: 3306 };

export function defaultDataDir(): string {
  return resolve(homedir(), ".zcode", "plugin-data", "db-console");
}

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function port(v: unknown, type: DbType): number {
  const n = v === null || v === undefined || v === "" ? DEFAULT_PORTS[type] : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail("bad_input", `端口必须是 1 到 65535 的整数，收到的是「${String(v)}」。`);
  return n;
}

const emptyRecord = (): ConnectionRecord => {
  const now = new Date().toISOString();
  return { id: randomUUID(), name: "", type: "sqlite", path: null, host: null, port: null, user: null, database: null, ssl: false, createdAt: now, updatedAt: now };
};

/**
 * 把界面传来的字段合并成一条完整配置并校验。existing 为空表示新建；
 * 没传的字段沿用 existing 里的值。只管字段，不落盘、不碰密码。
 */
export function toRecord(input: ConnectionInput, existing: ConnectionRecord | null): ConnectionRecord {
  const record: ConnectionRecord = existing ? { ...existing, updatedAt: new Date().toISOString() } : emptyRecord();

  const type = (input.type ?? record.type) as DbType;
  if (!DB_TYPES.includes(type)) fail("bad_input", "不支持的数据库类型。");
  record.type = type;
  record.name = text(input.name) ?? record.name;
  if (record.name.length > 100) fail("bad_input", "连接名字最多 100 个字符。");

  if (type === "sqlite") {
    record.path = text(input.path) ?? record.path;
    if (!record.path) fail("bad_input", "请填写 SQLite 数据库文件的路径。");
    record.path = resolve(record.path.replace(/^~(?=$|\/)/, homedir()));
    if (!existsSync(record.path) || !statSync(record.path).isFile()) {
      fail("not_found", `找不到数据库文件：${record.path}`);
    }
    record.host = null;
    record.port = null;
    record.user = null;
    record.database = null;
    record.ssl = false;
  } else {
    const isNew = !record.user && !record.host;
    record.host = text(input.host) ?? record.host ?? "127.0.0.1";
    if (/[\s/\\@]/.test(record.host)) fail("bad_input", "主机名里不能有空格或 / \\ @ 符号。");
    record.port = port(input.port ?? record.port, type);
    record.user = text(input.user) ?? record.user;
    if (!record.user) fail("bad_input", "请填写数据库账号。");
    record.database = text(input.database) ?? record.database ?? null;
    // 没明说时：MySQL 默认加密（容器和云库都自带证书），PostgreSQL 默认不加密（本地库通常没开）
    record.ssl = input.ssl === null || input.ssl === undefined ? (isNew ? type === "mysql" : Boolean(record.ssl)) : Boolean(input.ssl);
    record.path = null;
  }
  return record;
}

export class ConnectionRegistry {
  constructor(
    readonly file: string,
    private readonly secrets: SecretStore,
  ) {}

  private load(): ConfigFile {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<ConfigFile>;
      if (raw && Array.isArray(raw.connections)) return { version: 1, connections: raw.connections };
    } catch {
      // 首次使用或文件不可读：从空列表开始
    }
    return { version: 1, connections: [] };
  }

  private write(config: ConfigFile): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private async view(c: ConnectionRecord): Promise<ConnectionView> {
    const secret = c.type === "sqlite" ? null : await this.secrets.get(c.id);
    return { ...c, hasPassword: secret !== null && secret !== "" };
  }

  /** 每次都从磁盘读：多个会话可能同时各开了一个服务进程 */
  async list(): Promise<ConnectionView[]> {
    return Promise.all(this.load().connections.map((c) => this.view(c)));
  }

  get(id: string): ConnectionRecord {
    const c = this.load().connections.find((x) => x.id === id);
    if (!c) fail("not_found", "这个连接已被删除。");
    return c;
  }

  async password(id: string): Promise<string | null> {
    return this.secrets.get(id);
  }

  async save(input: ConnectionInput): Promise<ConnectionView> {
    const config = this.load();
    const existing = input.id ? config.connections.find((x) => x.id === input.id) : null;
    if (input.id && !existing) fail("not_found", "要修改的连接已被删除。");
    // 名字先于其它字段校验：新建时最常见的漏填就是它
    if (!text(input.name) && !existing?.name) fail("bad_input", "请给连接起个名字。");
    const record = toRecord(input, existing ?? null);
    if (!record.name) fail("bad_input", "请给连接起个名字。");

    // SQLite 没有密码；其它情况不传 password 就保持原样，传空串表示清除
    const password = input.password;
    if (record.type === "sqlite") {
      await this.secrets.delete(record.id);
    } else if (password !== undefined && password !== null) {
      if (password === "") await this.secrets.delete(record.id);
      else await this.secrets.set(record.id, password);
    }

    const index = config.connections.findIndex((x) => x.id === record.id);
    if (index >= 0) config.connections[index] = record;
    else config.connections.push(record);
    this.write(config);
    return this.view(record);
  }

  async remove(id: string): Promise<void> {
    const config = this.load();
    if (!config.connections.some((x) => x.id === id)) fail("not_found", "这个连接已被删除。");
    config.connections = config.connections.filter((x) => x.id !== id);
    this.write(config);
    await this.secrets.delete(id).catch(() => {});
  }
}
