import { useEffect } from "react";
import {
  ArrowLeft,
  ChartColumn,
  ChevronDown,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Settings2,
  SquareTerminal,
  Trash2,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { SYSTEM_DATABASES, type ConnectionView } from "../shared/types.ts";
import { api, errorOf } from "./api.ts";
import { DbTypeIcon } from "./dbtype.tsx";
import { ChartView } from "./views/ChartView.tsx";
import { ConnectionsView } from "./views/ConnectionsView.tsx";
import { DashboardView } from "./views/DashboardView.tsx";
import { GraphView } from "./views/GraphView.tsx";
import { SqlView } from "./views/SqlView.tsx";
import { TableView } from "./views/TableView.tsx";
import { APPROVAL_POLL_MS, ApprovalBanner, ApprovalDialog, confirmAction } from "./Approvals.tsx";
import { useAsync } from "./hooks.ts";
import { store, targetKey, targetOf, useStore } from "./store.ts";
import { Button, IconButton, Loading, Menu, MenuItem, MenuLabel, MenuSep, Toasts, cx } from "./ui.tsx";

/* ------------------------------------------------------------ 启动 -- */

export function BootFailed({ title, message }: { title: string; message: string }) {
  return (
    <div className="content">
      <div className="state">
        <h1 className="state__title">{title}</h1>
        <div className="state__text">{message}</div>
        <div className="state__actions">
          <Button onClick={() => location.reload()}>重新加载面板</Button>
        </div>
      </div>
    </div>
  );
}

let polling = false;

/** 问服务端有没有新的待确认操作。失败不打扰用户，下一轮再问。 */
async function pollApprovals(): Promise<void> {
  if (polling || document.hidden) return;
  polling = true;
  try {
    store.setApprovals((await api.pending()).approvals);
  } catch {
    // 服务正忙或还没起来
  } finally {
    polling = false;
  }
}

async function loadConnections(): Promise<void> {
  try {
    store.setConnections((await api.connections()).connections);
  } catch (e) {
    store.setBootError(errorOf(e).message);
  }
}

/* ------------------------------------------------------------ 骨架 -- */

export function Panel() {
  const nav = useStore((s) => s.nav);
  const connections = useStore((s) => s.connections);
  const bootError = useStore((s) => s.bootError);
  const live = useStore((s) => s.live);
  const active = connections?.find((c) => c.id === nav.conn) ?? null;

  useEffect(() => {
    void loadConnections();
    const timer = setInterval(() => void pollApprovals(), APPROVAL_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void pollApprovals();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (bootError) {
    return (
      <>
        <header className="topbar">
          <h1 className="topbar__title">数据库看板</h1>
        </header>
        <div className="content">
          <div className="state" role="alert">
            <h2 className="state__title">面板连不上数据库服务</h2>
            <div className="state__text">{bootError}</div>
            <div className="state__actions">
              <Button onClick={() => void loadConnections()}>重试</Button>
            </div>
          </div>
        </div>
        <Toasts />
      </>
    );
  }

  return (
    <>
      {connections ? <TopBar active={active} empty={connections.length === 0} /> : <SimpleBar />}
      {connections && (
        <>
          {active && nav.view !== "table" && nav.view !== "sql" && nav.view !== "connections" && <ViewNav />}
          <Body active={active} />
        </>
      )}
      {!connections && (
        <div className="content">
          <Loading label="正在启动" />
        </div>
      )}
      <ApprovalBanner />
      <ApprovalDialog />
      <Toasts />
      <div className="sr-only" role="status" aria-live="polite">
        {live}
      </div>
    </>
  );
}

function SimpleBar() {
  return (
    <header className="topbar">
      <h1 className="topbar__title">数据库看板</h1>
    </header>
  );
}

function Body({ active }: { active: ConnectionView | null }) {
  const nav = useStore((s) => s.nav);
  if (!active) return <ConnectionsView />;
  switch (nav.view) {
    case "connections":
      return <ConnectionsView />;
    case "sql":
      return <SqlView conn={active} />;
    case "graph":
      return <GraphView conn={active} />;
    case "chart":
      return <ChartView conn={active} />;
    case "table":
      return nav.table ? <TableView conn={active} table={nav.table} /> : <DashboardView conn={active} />;
    default:
      return <DashboardView conn={active} />;
  }
}

const ROOT_TABS: Array<{ view: "dashboard" | "graph" | "chart"; label: string; icon: LucideIcon }> = [
  { view: "dashboard", label: "看板", icon: LayoutDashboard },
  { view: "graph", label: "关系图", icon: Waypoints },
  { view: "chart", label: "图表", icon: ChartColumn },
];

function ViewNav() {
  const view = useStore((s) => s.nav.view);
  return (
    <nav className="viewnav" aria-label="视图">
      {ROOT_TABS.map((t) => (
        <button key={t.view} type="button" className="viewnav__tab" aria-current={view === t.view ? "true" : undefined} onClick={() => store.openView(t.view)}>
          <t.icon size={15} aria-hidden="true" />
          {t.label}
        </button>
      ))}
    </nav>
  );
}

function TopBar({ active, empty }: { active: ConnectionView | null; empty: boolean }) {
  const nav = useStore((s) => s.nav);
  const history = useStore((s) => s.history);
  const connFormOpen = useStore((s) => s.connFormOpen);
  const busy = useStore((s) => s.busy) > 0;

  const isConnections = nav.view === "connections";
  const drill = nav.view === "table" || nav.view === "sql" || (isConnections && (Boolean(active) || history.length > 0));
  const isTable = nav.view === "table";
  const title = isTable ? (nav.table ?? "") : nav.view === "sql" ? "SQL 控制台" : isConnections ? "连接管理" : "数据库看板";

  return (
    <header className={cx("topbar", !drill && active && "topbar--root")}>
      {drill ? (
        <>
          <IconButton label="返回" onClick={store.back}>
            <ArrowLeft size={18} />
          </IconButton>
          <h1 className={cx("topbar__title", isTable && "topbar__title--code")} title={title}>
            {title}
          </h1>
        </>
      ) : active ? (
        <>
          {/* 根视图的标题是连接名，给读屏留一个页面主标题 */}
          <h1 className="sr-only">数据库看板</h1>
          <ConnectionMenu active={active} />
        </>
      ) : (
        <>
          <span />
          <h1 className="topbar__title">数据库看板</h1>
        </>
      )}
      <div className="topbar__actions">
        {isConnections ? (
          // 一个连接都没有时，空状态里已经有"新建连接"按钮，顶栏不再重复放一个
          !connFormOpen && !empty && (
            <Button variant="primary" icon={<Plus size={15} aria-hidden="true" />} onClick={store.openNewConnectionForm}>
              新建连接
            </Button>
          )
        ) : (
          <>
            <IconButton label="刷新" onClick={store.refresh}>
              <RefreshCw size={16} />
            </IconButton>
            <IconButton label="SQL 控制台" onClick={store.openSql}>
              <SquareTerminal size={16} />
            </IconButton>
          </>
        )}
      </div>
      {busy && <div className="progress" aria-hidden="true" />}
    </header>
  );
}

/** 切换连接；PostgreSQL / MySQL 还能切库，PostgreSQL 再切模式。都收在一个入口里，窄栏放得下。 */
function ConnectionMenu({ active }: { active: ConnectionView }) {
  const nav = useStore((s) => s.nav);
  const connections = useStore((s) => s.connections) ?? [];
  const health = useStore((s) => s.health);
  const key = targetKey(nav);
  const server = active.type !== "sqlite";

  const dbs = useAsync(() => api.databases(active.id), [active.id], true);
  const schemas = useAsync(() => api.schemas(targetOf(nav)), [active.id, nav.database], active.type === "postgres");

  // 库与模式的当前值以最近一次成功连接时服务端报的为准
  const liveHealth = health?.key === key ? health : null;
  const currentDb = liveHealth?.database ?? nav.database ?? active.database ?? "";
  const currentSchema = liveHealth?.schema ?? nav.schema ?? (active.type === "postgres" ? "public" : "");
  const systemDbs = SYSTEM_DATABASES[active.type] ?? [];

  const dot = liveHealth && (liveHealth.ok ? "dot dot--ok" : "dot dot--bad");

  return (
    <Menu
      label="切换连接"
      triggerClass="chip"
      trigger={
        <>
          {dot && <span className={dot} aria-hidden="true" />}
          <span className="chip__name clip">{active.name}</span>
          <ChevronDown className="chip__caret" size={14} aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <>
          <MenuLabel>连接</MenuLabel>
          {connections.map((c) => (
            <MenuItem
              key={c.id}
              checked={c.id === active.id}
              icon={<DbTypeIcon type={c.type} />}
              onSelect={() => {
                store.useConnection(c.id);
                close();
              }}
            >
              {c.name}
            </MenuItem>
          ))}
          <MenuItem
            icon={<Settings2 size={16} />}
            onSelect={() => {
              store.openConnections();
              close();
            }}
          >
            管理连接
          </MenuItem>

          {server && (
            <>
              <MenuSep />
              <MenuLabel>库</MenuLabel>
              {dbs.error && <div className="menu__hint">没取到库列表：{dbs.error.message}</div>}
              {(dbs.data?.databases ?? []).map((name) => (
                <MenuItem
                  key={name}
                  checked={name === currentDb}
                  onSelect={() => {
                    if (name !== currentDb) store.useDatabase(name);
                    close();
                  }}
                >
                  {name}
                </MenuItem>
              ))}
              {currentDb && !systemDbs.includes(currentDb) && (
                <MenuItem
                  danger
                  icon={<Trash2 size={16} />}
                  onSelect={() => {
                    close();
                    void confirmAction(targetOf(nav), { type: "dropDatabase", database: currentDb });
                  }}
                >
                  删除当前库 {currentDb}
                </MenuItem>
              )}
            </>
          )}

          {active.type === "postgres" && (
            <>
              <MenuSep />
              <MenuLabel>模式</MenuLabel>
              {schemas.error && <div className="menu__hint">没取到模式列表：{schemas.error.message}</div>}
              {(schemas.data?.schemas ?? []).map((name) => (
                <MenuItem
                  key={name}
                  checked={name === currentSchema}
                  onSelect={() => {
                    if (name !== currentSchema) store.useSchema(name);
                    close();
                  }}
                >
                  {name}
                </MenuItem>
              ))}
            </>
          )}
        </>
      )}
    </Menu>
  );
}
