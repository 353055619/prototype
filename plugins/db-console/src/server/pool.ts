import { statSync } from "node:fs";
import type { ConnectionRecord } from "../shared/types.ts";
import { openMysql } from "./adapters/mysql.ts";
import { openPostgres, type ServerTarget } from "./adapters/postgres.ts";
import { openSqlite } from "./adapters/sqlite.ts";
import type { Adapter } from "./adapters/types.ts";
import { fail } from "./errors.ts";

const IDLE_MS = 5 * 60_000;

interface Entry {
  adapter: Adapter;
  lastUsed: number;
}

/**
 * 按连接 + 库缓存适配器。同一个库反复打开只建一次连接池，
 * 空闲五分钟的池会被回收。
 */
export class AdapterManager {
  private readonly cache = new Map<string, Entry>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly secretOf: (connectionId: string) => Promise<string | null>) {}

  private async create(conn: ConnectionRecord, database: string | null, secretOf = this.secretOf): Promise<Adapter> {
    switch (conn.type) {
      case "sqlite": {
        if (!conn.path) fail("bad_input", "这个连接没有配置数据库文件路径。");
        if (!statSync(conn.path, { throwIfNoEntry: false })?.isFile()) {
          fail("not_found", `找不到数据库文件：${conn.path}`);
        }
        return openSqlite(conn.path);
      }
      case "postgres": {
        const target: ServerTarget = {
          host: conn.host ?? "127.0.0.1",
          port: conn.port ?? 5432,
          user: conn.user ?? "",
          password: await secretOf(conn.id),
          ssl: conn.ssl,
        };
        return openPostgres(target, database ?? conn.database ?? "postgres");
      }
      case "mysql":
        return openMysql({
          host: conn.host ?? "127.0.0.1",
          port: conn.port ?? 3306,
          user: conn.user ?? "",
          password: await secretOf(conn.id),
          ssl: conn.ssl,
          database: database ?? conn.database ?? null,
        });
      default:
        fail("bad_type", "不支持的数据库类型。");
    }
  }

  /** 用还没保存的参数试连：不进缓存，调用方用完即关 */
  probe(conn: ConnectionRecord, password: string | null): Promise<Adapter> {
    return this.create(conn, null, async () => password);
  }

  /** database 省略时用连接的默认库 */
  async open(conn: ConnectionRecord, database?: string | null): Promise<Adapter> {
    const db = database ?? conn.database ?? null;
    const key = `${conn.id}\0${db ?? ""}`;
    const hit = this.cache.get(key);
    if (hit) {
      hit.lastUsed = Date.now();
      return hit.adapter;
    }
    const adapter = await this.create(conn, db);
    this.cache.set(key, { adapter, lastUsed: Date.now() });
    this.arm();
    return adapter;
  }

  /**
   * 删库要在一个没连着目标库的连接上执行：PostgreSQL 连到维护库 postgres，
   * MySQL 不选库。调用方要先 close(conn.id) 放掉指向目标库的连接。
   */
  async openMaintenance(conn: ConnectionRecord): Promise<Adapter> {
    if (conn.type === "sqlite") fail("unsupported", "SQLite 没有删库操作，直接删除文件即可。");
    if (conn.type === "mysql") {
      return openMysql({
        host: conn.host ?? "127.0.0.1",
        port: conn.port ?? 3306,
        user: conn.user ?? "",
        password: await this.secretOf(conn.id),
        ssl: conn.ssl,
        database: null,
      });
    }
    return openPostgres(
      {
        host: conn.host ?? "127.0.0.1",
        port: conn.port ?? 5432,
        user: conn.user ?? "",
        password: await this.secretOf(conn.id),
        ssl: conn.ssl,
      },
      "postgres",
    );
  }

  async close(connectionId?: string): Promise<void> {
    for (const [key, entry] of [...this.cache]) {
      if (!connectionId || key.startsWith(`${connectionId}\0`)) {
        this.cache.delete(key);
        await entry.adapter.close().catch(() => {});
      }
    }
  }

  private arm(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of [...this.cache]) {
        if (now - entry.lastUsed > IDLE_MS) {
          this.cache.delete(key);
          void entry.adapter.close().catch(() => {});
        }
      }
      if (!this.cache.size && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }, 60_000);
    this.timer.unref();
  }
}
