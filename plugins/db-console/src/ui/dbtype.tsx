import { Database, HardDrive, Server, type LucideIcon } from "lucide-react";
import type { DbType } from "../shared/types.ts";

export const TYPE_NAME: Record<DbType, string> = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL" };

const TYPE_ICON: Record<DbType, LucideIcon> = { sqlite: HardDrive, postgres: Database, mysql: Server };

/** 连接类型的小图标：本地文件 / 数据库 / 服务器 */
export function DbTypeIcon({ type, size = 16 }: { type: DbType; size?: number }) {
  const Icon = TYPE_ICON[type];
  return <Icon size={size} aria-hidden="true" />;
}
