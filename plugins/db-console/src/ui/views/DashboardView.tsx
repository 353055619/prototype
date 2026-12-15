import { useEffect, useMemo, useRef, useState } from "react";
import { CircleCheck, Eye, Inbox, Plus, Search, Table2 } from "lucide-react";
import type { ConnectionView, TableInfo } from "../../shared/types.ts";
import { formatBytes, formatCompact, formatCount, tailPath } from "../../shared/format.ts";
import { useOverview } from "../data.ts";
import { TYPE_NAME } from "../dbtype.tsx";
import { CreateTableDialog } from "../dialogs.tsx";
import { notifyModel } from "../host.ts";
import { useDebounced } from "../hooks.ts";
import { store, targetKey, targetOf, useStore } from "../store.ts";
import { Button, Empty, ErrorBox, Loading, Select, Tag, TextInput } from "../ui.tsx";

/** PostgreSQL 报的是"18.1 (Debian 18.1-1.pgdg120+1)"这种，只留版本号 */
function shortVersion(version: string | null): string | null {
  return version ? version.split(" (")[0] || version : null;
}

export function DashboardView({ conn }: { conn: ConnectionView }) {
  const nav = useStore((s) => s.nav);
  const tick = useStore((s) => s.refreshTick);
  const key = targetKey(nav);
  const target = useMemo(() => targetOf(nav), [nav]);
  const [creating, setCreating] = useState(false);

  const ov = useOverview(target, key, tick);

  // 每换一个库或模式告诉对话一次：用户说"这个库"时模型知道指哪个
  const told = useRef("");
  useEffect(() => {
    const data = ov.data;
    if (!data || told.current === key) return;
    told.current = key;
    const schema = data.schema !== "main" && data.schema !== data.database ? `（模式 ${data.schema}）` : "";
    notifyModel(
      `用户正在 ZCode 的数据库看板侧栏里查看连接「${conn.name}」（${TYPE_NAME[conn.type]}）里 ${data.database}${schema} 的看板：` +
        `${data.tableCount} 张表${data.viewCount ? `、${data.viewCount} 个视图` : ""}（${data.tables.slice(0, 30).map((t) => t.name).join("、")}）。` +
        "用户说「这个库」「这些表」时指的就是它。",
    );
  }, [ov.data, key, conn.name, conn.type]);

  const data = ov.data;
  const error = ov.error;

  // 第一批数据还没到
  if (!data) {
    return (
      <div className="content">
        {error ? (
          <ErrorBox
            title={`连不上「${conn.name}」`}
            error={error}
            onRetry={ov.reload}
            actions={
              error.code === "auth" ? (
                <Button onClick={() => store.openEditConnection(conn.id)}>填写密码</Button>
              ) : error.code === "not_found" ? (
                <Button onClick={() => store.openEditConnection(conn.id)}>修改连接</Button>
              ) : undefined
            }
          />
        ) : (
          <Loading label="正在读取数据库概况" slow={ov.slow} />
        )}
        {error && (
          <div>
            <Button variant="ghost" onClick={store.openConnections}>
              更换或修改连接
            </Button>
          </div>
        )}
      </div>
    );
  }

  const health = store.get().health;
  const ms = health?.key === key ? health.ms : null;
  const version = shortVersion(data.version);
  const ranked = data.tables.filter((t) => (t.rows ?? 0) > 0).sort((a, b) => (b.rows ?? 0) - (a.rows ?? 0)).slice(0, 10);

  return (
    <div className="content">
      {/* 刷新失败时留着上一次的数据，只在上面说明这一次没刷新成 */}
      {error && <ErrorBox title="这次没刷新成，下面是上一次读到的数据" error={error} onRetry={ov.reload} />}
      <div className="stack" style={{ gap: 6 }}>
        <div className="statusline statusline--ok">
          <CircleCheck size={14} aria-hidden="true" />
          <span>已连接</span>
          {version && (
            <>
              <span className="statusline__sep" aria-hidden="true">·</span>
              <span>
                {TYPE_NAME[conn.type]} {version}
              </span>
            </>
          )}
          {ms !== null && (
            <>
              <span className="statusline__sep" aria-hidden="true">·</span>
              <span className="num">{ms} 毫秒</span>
            </>
          )}
        </div>
        {conn.type === "sqlite" ? (
          <div className="rowline">
            <span className="muted nowrap">文件</span>
            <code className="mono clip" title={conn.path ?? undefined}>
              {tailPath(conn.path ?? "")}
            </code>
          </div>
        ) : (
          <div className="rowline" style={{ flexWrap: "wrap" }}>
            <span className="muted nowrap">位置</span>
            <code className="mono">
              {conn.host}:{conn.port}
            </code>
            <span className="muted" aria-hidden="true">/</span>
            <code className="mono">{data.database}</code>
            {data.schema !== "main" && data.schema !== data.database && (
              <>
                <span className="muted" aria-hidden="true">/</span>
                <code className="mono">{data.schema}</code>
              </>
            )}
          </div>
        )}
      </div>

      <dl className="stats" aria-label="数据库概况">
        <div className="stat">
          <dt className="stat__label">库大小</dt>
          <dd className="stat__value">{formatBytes(data.databaseSizeBytes)}</dd>
        </div>
        <div className="stat">
          <dt className="stat__label">表</dt>
          <dd className="stat__value">{formatCount(data.tableCount)}<span className="stat__unit"> 张</span></dd>
          <dd className="stat__sub">{data.viewCount ? `另有 ${data.viewCount} 个视图` : "没有视图"}</dd>
        </div>
        <div className="stat">
          <dt className="stat__label">总行数</dt>
          <dd className="stat__value">
            {data.rowsExact ? "" : "约 "}
            {formatCompact(data.totalRows)}
          </dd>
          <dd className="stat__sub">{data.rowsExact ? "逐表精确统计" : "数据库给出的估算值"}</dd>
        </div>
      </dl>

      {ranked.length >= 2 && (
        <section className="section" aria-labelledby="ranks-title">
          <div className="section__head">
            <h2 className="section__title" id="ranks-title">
              行数最多的 {ranked.length} 张表
            </h2>
          </div>
          <RankList tables={ranked} />
        </section>
      )}

      <section className="section" aria-labelledby="tables-title">
        <div className="section__head">
          <h2 className="section__title" id="tables-title">
            表与视图
          </h2>
          <Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setCreating(true)}>
            新建表
          </Button>
        </div>
        <TableList tables={data.tables} onCreate={() => setCreating(true)} />
      </section>

      {creating && (
        <CreateTableDialog
          target={target}
          db={conn.type}
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            ov.reload();
            store.openTable(name);
          }}
        />
      )}
    </div>
  );
}

/** 条形排行：表名、长度按比例的条、行数。纯文字加数字，条只是装饰。 */
function RankList({ tables }: { tables: TableInfo[] }) {
  const max = tables[0]?.rows ?? 1;
  return (
    <ol className="ranks">
      {tables.map((t) => {
        const rows = t.rows ?? 0;
        return (
          <li key={t.name}>
            <button type="button" className="rank" onClick={() => store.openTable(t.name)} title={`${t.name}：${formatCount(rows)} 行${t.rowsExact ? "" : "（约）"}`}>
              <span className="rank__name clip">{t.name}</span>
              <span className="rank__track" aria-hidden="true">
                <span className="rank__bar" style={{ width: `${Math.max(2, (rows / max) * 100)}%` }} />
              </span>
              <span className="rank__num">
                {t.rowsExact ? "" : "约 "}
                {formatCompact(rows)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

type SortKey = "rows" | "size" | "name";

function TableList({ tables, onCreate }: { tables: TableInfo[]; onCreate: () => void }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("rows");
  const query = useDebounced(q.trim().toLowerCase(), 200);

  const shown = useMemo(() => {
    const list = query
      ? tables.filter((t) => t.name.toLowerCase().includes(query) || (t.comment ?? "").toLowerCase().includes(query))
      : tables;
    const byName = (a: TableInfo, b: TableInfo) => a.name.localeCompare(b.name);
    // 行数或大小未知（null）的排在最后
    const desc = (pick: (t: TableInfo) => number | null) => (a: TableInfo, b: TableInfo) => (pick(b) ?? -1) - (pick(a) ?? -1) || byName(a, b);
    const by: Record<SortKey, (a: TableInfo, b: TableInfo) => number> = {
      rows: desc((t) => t.rows),
      size: desc((t) => t.sizeBytes),
      name: byName,
    };
    return [...list].sort(by[sort]);
  }, [tables, query, sort]);

  if (tables.length === 0) {
    return (
      <Empty icon={<Inbox size={36} strokeWidth={1.5} />} title="这个库里还没有表" actions={<Button variant="primary" icon={<Plus size={15} aria-hidden="true" />} onClick={onCreate}>新建一张表</Button>}>
        先建一张表，之后就能在这里浏览和修改它的数据。
      </Empty>
    );
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <span className="search">
          <Search size={14} aria-hidden="true" />
          <TextInput type="search" aria-label="搜索表名或注释" placeholder="搜索表名" value={q} onChange={(e) => setQ(e.target.value)} />
        </span>
        <Select aria-label="排序方式" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="rows">按行数</option>
          <option value="size">按大小</option>
          <option value="name">按名称</option>
        </Select>
      </div>
      <div className="rows">
        {shown.length === 0 && (
          <Empty title={`没有名称包含「${q.trim()}」的表`} actions={<Button onClick={() => setQ("")}>清除搜索</Button>}>
            换个关键字试试，或者按表注释里的词搜。
          </Empty>
        )}
        {shown.map((t) => (
          <div className="row" key={t.name}>
            <span className="row__icon">{t.kind === "view" ? <Eye size={16} aria-hidden="true" /> : <Table2 size={16} aria-hidden="true" />}</span>
            <button type="button" className="row__main" onClick={() => store.openTable(t.name)} title={t.comment ?? undefined}>
              <span className="row__title">
                <span className="row__name clip">{t.name}</span>
                {t.kind === "view" && <Tag>视图</Tag>}
              </span>
              <span className="row__meta clip">
                {formatCount(t.rows)} 行
                {t.rowsExact ? "" : "（约）"}
                {t.sizeBytes !== null ? ` · ${formatBytes(t.sizeBytes)}` : ""}
                {t.comment ? ` · ${t.comment}` : ""}
              </span>
            </button>
            <span className="row__actions" />
          </div>
        ))}
      </div>
    </div>
  );
}
