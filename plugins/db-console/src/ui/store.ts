import { useSyncExternalStore } from "react";
import type { ApprovalView, ConnectionView, Overview } from "../shared/types.ts";

export type ViewName = "connections" | "dashboard" | "graph" | "chart" | "sql" | "table";
export type TableTab = "data" | "structure";
export type Theme = "light" | "dark";

/** 面板当前所在的位置 */
export interface Nav {
  conn: string | null;
  /** PostgreSQL / MySQL：当前用的库，空表示连接的默认库 */
  database: string | null;
  /** PostgreSQL：当前模式 */
  schema: string | null;
  view: ViewName;
  table: string | null;
  tab: TableTab;
  /** SQL 控制台里还没执行的内容，重开面板后接着写 */
  sql: string;
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
  detail?: string;
}

/** 宿主支持哪些可选能力；不支持的对应功能直接关掉 */
export interface Features {
  widgetState: boolean;
  updateModelContext: boolean;
  message: boolean;
}

/** 最近一次连通情况。key 是它对应的连接 + 库 + 模式，换了目标就不再沿用。 */
export interface Health {
  key: string;
  ok: boolean;
  version: string | null;
  /** 实际连上的库与模式 */
  database: string | null;
  schema: string | null;
  ms: number | null;
}

export interface State {
  nav: Nav;
  /** 逐级进入时路过的地方，返回时逐层退回 */
  history: Nav[];
  /** null 表示还没加载 */
  connections: ConnectionView[] | null;
  /** 连接列表取不回来时的原因 */
  bootError: string | null;
  health: Health | null;
  /** 正在进行的取数有几件，大于零时顶栏显示进度条 */
  busy: number;
  /** 最近一次读到的看板数据：看板与图表两个界面共用，切页签时不用再数一遍行数 */
  overview: { key: string; tick: number; data: Overview } | null;
  /** 连接管理界面正停在新建或编辑表单上 */
  connFormOpen: boolean;
  approvals: ApprovalView[];
  /** 确认对话框打开，且轮到这一条；null 表示取第一条待确认的 */
  approval: { open: boolean; token: string | null };
  toasts: Toast[];
  features: Features;
  theme: Theme;
  /** 顶栏的刷新：当前界面拿它当依赖重新取数 */
  refreshTick: number;
  /** 让连接管理界面打开"新建连接"表单 */
  formTick: number;
  /** 表单打开时要编辑的连接；null 表示新建 */
  editId: string | null;
  /** 给读屏软件的播报 */
  live: string;
}

export const emptyNav = (): Nav => ({ conn: null, database: null, schema: null, view: "connections", table: null, tab: "data", sql: "" });

/* ------------------------------------------------------------ 存与取 -- */

const SAVED_VIEWS: ViewName[] = ["dashboard", "graph", "chart", "sql", "table"];

/** 面板重开时要恢复的位置。内容不对就当没存过。 */
export function navFromSaved(raw: unknown): Nav | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || typeof r.conn !== "string") return null;
  const view = SAVED_VIEWS.includes(r.view as ViewName) ? (r.view as ViewName) : "dashboard";
  return {
    conn: r.conn,
    database: typeof r.database === "string" ? r.database : null,
    schema: typeof r.schema === "string" ? r.schema : null,
    view,
    table: view === "table" && typeof r.table === "string" ? r.table : null,
    tab: r.tab === "structure" ? "structure" : "data",
    sql: typeof r.sql === "string" ? r.sql.slice(0, 20_000) : "",
  };
}

function navToSave(nav: Nav): Record<string, unknown> {
  return { v: 1, conn: nav.conn, database: nav.database, schema: nav.schema, view: nav.view, table: nav.table, tab: nav.tab, sql: nav.sql };
}

let state: State = {
  nav: emptyNav(),
  history: [],
  connections: null,
  bootError: null,
  health: null,
  busy: 0,
  overview: null,
  connFormOpen: false,
  approvals: [],
  approval: { open: false, token: null },
  toasts: [],
  features: { widgetState: false, updateModelContext: false, message: false },
  theme: "light",
  refreshTick: 0,
  formTick: 0,
  editId: null,
  live: "",
};

const listeners = new Set<() => void>();
let persist: ((saved: Record<string, unknown>) => void) | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let approvalSig = "";
let seq = 0;

function set(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function schedulePersist(): void {
  if (!persist) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persist?.(navToSave(state.nav));
  }, 300);
}

function samePlace(a: Nav, b: Nav): boolean {
  return a.conn === b.conn && a.database === b.database && a.schema === b.schema && a.view === b.view && a.table === b.table && a.tab === b.tab;
}

/** mode：push 记一笔历史（返回时回到来处）；replace 原地替换；reset 清空历史（根视图之间切换）。 */
function go(draft: Partial<Nav>, mode: "push" | "replace" | "reset" = "push"): void {
  const cur = state.nav;
  const next: Nav = { ...cur, ...draft };
  let history = state.history;
  if (mode === "push" && !samePlace(cur, next)) history = [...history, cur].slice(-12);
  else if (mode === "reset") history = [];
  set({ nav: next, history, connFormOpen: next.view === "connections" ? state.connFormOpen : false });
  schedulePersist();
}

export const store = {
  get: (): State => state,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  configure(features: Features, saved: Nav | null): void {
    if (saved) state = { ...state, nav: saved };
    set({ features });
  },
  onPersist(fn: (saved: Record<string, unknown>) => void): void {
    persist = fn;
  },
  setTheme(theme: Theme): void {
    if (theme !== state.theme) set({ theme });
  },
  setLive(text: string): void {
    if (text !== state.live) set({ live: text });
  },

  /* -- 连接 -- */
  setConnections(connections: ConnectionView[]): void {
    const nav = state.nav;
    // 记住的连接已经被删掉：回到连接管理
    if (nav.conn && !connections.some((c) => c.id === nav.conn)) set({ connections, bootError: null, nav: emptyNav() });
    else set({ connections, bootError: null });
  },
  setBootError(message: string | null): void {
    set({ bootError: message });
  },
  /** 有取数开始或结束 */
  begin(): void {
    set({ busy: state.busy + 1 });
  },
  end(): void {
    set({ busy: Math.max(0, state.busy - 1) });
  },
  setHealth(health: Health): void {
    set({ health });
  },
  setOverview(overview: NonNullable<State["overview"]>): void {
    set({ overview });
  },
  setConnForm(open: boolean): void {
    if (open !== state.connFormOpen) set({ connFormOpen: open });
  },
  useConnection(id: string): void {
    go({ conn: id, database: null, schema: null, view: "dashboard", table: null }, "reset");
  },
  useDatabase(database: string): void {
    go({ database, schema: null, table: null }, "replace");
  },
  useSchema(schema: string): void {
    go({ schema, table: null }, "replace");
  },

  /* -- 导航 -- */
  openView(view: "dashboard" | "graph" | "chart"): void {
    go({ view, table: null }, "reset");
  },
  openTable(table: string, tab: TableTab = "data"): void {
    go({ view: "table", table, tab });
  },
  openSql(): void {
    go({ view: "sql" }, "push");
  },
  openConnections(): void {
    go({ view: "connections" }, "push");
  },
  back(): void {
    const prev = state.history[state.history.length - 1];
    set({ nav: prev ?? { ...state.nav, view: "dashboard", table: null }, history: prev ? state.history.slice(0, -1) : [] });
    schedulePersist();
  },
  setTab(tab: TableTab): void {
    go({ tab }, "replace");
  },
  setSql(sql: string): void {
    go({ sql }, "replace");
  },
  refresh(): void {
    set({ refreshTick: state.refreshTick + 1 });
  },
  openNewConnectionForm(): void {
    set({ formTick: state.formTick + 1, connFormOpen: true, editId: null, nav: { ...state.nav, view: "connections" } });
  },
  /** 打开某个连接的编辑表单 */
  openEditConnection(id: string): void {
    set({ formTick: state.formTick + 1, connFormOpen: true, editId: id, nav: { ...state.nav, view: "connections" } });
  },

  /* -- 待确认的写操作 -- */
  setApprovals(approvals: ApprovalView[]): void {
    const sig = JSON.stringify(approvals.map((a) => [a.token, a.status]));
    if (sig === approvalSig) return;
    approvalSig = sig;
    set({ approvals });
  },
  /** 把一条结果并进列表（确认之后），新的在前 */
  putApproval(approval: ApprovalView): void {
    approvalSig = "";
    set({ approvals: [approval, ...state.approvals.filter((a) => a.token !== approval.token)] });
  },
  openApproval(token: string | null): void {
    set({ approval: { open: true, token } });
  },
  closeApproval(): void {
    set({ approval: { open: false, token: null } });
  },

  /* -- 提示 -- */
  toast(text: string, kind: Toast["kind"] = "info", detail?: string): void {
    set({ toasts: [...state.toasts, { id: ++seq, kind, text, detail }].slice(-4) });
  },
  dismissToast(id: number): void {
    set({ toasts: state.toasts.filter((t) => t.id !== id) });
  },
};

/**
 * 取状态。选择器只返回状态里已有的引用或基础类型的值（不要现场拼新对象），
 * 否则快照每次都不一样，React 会报错。
 */
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(state));
}

/** 当前的连接 + 库 + 模式，拼成工具调用要的参数 */
export function targetOf(nav: Nav): { connection: string; database?: string; schema?: string } {
  return {
    connection: nav.conn ?? "",
    ...(nav.database ? { database: nav.database } : {}),
    ...(nav.schema ? { schema: nav.schema } : {}),
  };
}

/** 把目标压成一个字符串，用来判断"还是不是同一个库" */
export function targetKey(nav: Nav): string {
  return `${nav.conn ?? ""}\u0001${nav.database ?? ""}\u0001${nav.schema ?? ""}`;
}

export function describePlace(nav: Nav, name: string): string {
  const parts = [name];
  if (nav.database) parts.push(nav.database);
  if (nav.schema) parts.push(nav.schema);
  return parts.join(" / ");
}
