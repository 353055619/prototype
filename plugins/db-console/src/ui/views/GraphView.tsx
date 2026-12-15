import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { KeyRound, Maximize, Minus, Plus, Table2, Waypoints } from "lucide-react";
import type { ConnectionView } from "../../shared/types.ts";
import { api } from "../api.ts";
import { useAsync } from "../hooks.ts";
import { layoutGraph } from "../layout.ts";
import { store, targetKey, targetOf, useStore } from "../store.ts";
import { Button, Empty, ErrorBox, IconButton, LinkButton, Loading, Notice, cx } from "../ui.tsx";

/** 整图复位时四周留的空白 */
const PAD = 24;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

interface View {
  x: number;
  y: number;
  k: number;
}

export function GraphView(_props: { conn: ConnectionView }) {
  const nav = useStore((s) => s.nav);
  const tick = useStore((s) => s.refreshTick);
  const key = targetKey(nav);
  const target = useMemo(() => targetOf(nav), [nav]);
  const g = useAsync(() => api.graph(target), [key, tick]);
  const layout = useMemo(() => (g.data ? layoutGraph(g.data) : null), [g.data]);

  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  // 事件监听器里要读最新的平移缩放，留一份最新的
  const latest = useRef(view);
  latest.current = view;
  /** 鼠标停着或键盘 focus 的表：与它相连的线加粗 */
  const [hot, setHot] = useState<string | null>(null);
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const marker = `arrow-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const helpId = useId();

  /** 整图缩放到刚好放得下，居中 */
  const fit = useCallback(() => {
    const el = box.current;
    if (!el || !layout) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    const k = Math.max(MIN_SCALE, Math.min(1, (cw - PAD * 2) / layout.width, (ch - PAD * 2) / layout.height));
    setView({ k, x: (cw - layout.width * k) / 2, y: (ch - layout.height * k) / 2 });
  }, [layout]);

  // 第一次排好、或者面板被拉宽拉窄时复位
  useLayoutEffect(() => {
    fit();
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  /** 围绕某一点缩放：那一点在屏幕上不动 */
  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((v) => {
      const k = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.k * factor));
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
    });
  }, []);

  const zoomCenter = (factor: number) => {
    const el = box.current;
    if (el) zoomAt(factor, el.clientWidth / 2, el.clientHeight / 2);
  };

  // 滚轮要能拦住页面滚动，所以用非 passive 的监听器；React 的 onWheel 是 passive 的，拦不住
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const v = latest.current;
      // 触控板双指捏合会带着 ctrlKey
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - rect.left, e.clientY - rect.top);
      else setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, Boolean(layout)]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 点在表节点或按钮上不算拖拽
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    drag.current = { sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy }));
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 48;
    const pan: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const to = pan[e.key];
    if (to) {
      e.preventDefault();
      setView((v) => ({ ...v, x: v.x + to[0], y: v.y + to[1] }));
    } else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
      e.preventDefault();
      if (e.key === "0") fit();
      else zoomCenter(e.key === "-" ? 0.8 : 1.25);
    }
  };

  const data = g.data;
  if (!data) {
    return (
      <div className="content">
        {g.error ? <ErrorBox title="读不到表之间的关系" error={g.error} onRetry={g.reload} /> : <Loading label="正在读取表关系" slow={g.slow} />}
      </div>
    );
  }
  if (!layout || data.tables.length === 0) {
    return (
      <div className="content">
        <Empty icon={<Waypoints size={36} strokeWidth={1.5} />} title="这个库里还没有表，画不出关系图" actions={<Button onClick={() => store.openView("dashboard")}>回到看板</Button>}>
          建好表并声明外键之后，这里会画出谁引用谁。
        </Empty>
      </div>
    );
  }

  return (
    <div className="content">
      <div
        className="graph"
        ref={box}
        tabIndex={0}
        role="group"
        aria-label="表关系图，可平移缩放"
        aria-describedby={helpId}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      >
        <div className="graph__layer" style={{ width: layout.width, height: layout.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg className="wires" width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" style={{ fill: "var(--t2)" }} />
              </marker>
            </defs>
            {layout.edges.map((e) => {
              const lit = hot !== null && (e.from === hot || e.to === hot);
              return (
                <path key={e.key} d={e.d} fill="none" style={{ stroke: lit ? "var(--t1)" : "var(--t2)" }} strokeWidth={lit ? 2.5 : 1.5} markerEnd={`url(#${marker})`}>
                  <title>{e.label}</title>
                </path>
              );
            })}
          </svg>
          {layout.nodes.map((n) => (
            <button
              key={n.name}
              type="button"
              className={cx("node", hot === n.name && "is-hot")}
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
              aria-label={`打开表 ${n.name}`}
              onMouseEnter={() => setHot(n.name)}
              onMouseLeave={() => setHot(null)}
              onFocus={() => setHot(n.name)}
              onBlur={() => setHot(null)}
              onClick={() => store.openTable(n.name)}
            >
              <span className="node__head">
                <Table2 size={14} aria-hidden="true" />
                <span className="clip">{n.name}</span>
              </span>
              {n.rows.length === 0 && (
                <span className="node__col">
                  <span className="muted">无主键</span>
                </span>
              )}
              {n.rows.map((c) => (
                <span key={c} className="node__col">
                  <span className="key">
                    <KeyRound size={11} aria-hidden="true" />
                  </span>
                  <span className="mono clip">{c}</span>
                </span>
              ))}
              {n.more > 0 && (
                <span className="node__col">
                  <span className="muted">另有 {n.more} 个字段</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="graph__zoom" role="group" aria-label="缩放">
          <IconButton label="缩小" onClick={() => zoomCenter(0.8)}>
            <Minus size={16} />
          </IconButton>
          <IconButton label="放大" onClick={() => zoomCenter(1.25)}>
            <Plus size={16} />
          </IconButton>
          <IconButton label="整图复位" onClick={fit}>
            <Maximize size={16} />
          </IconButton>
        </div>
        <div className="graph__hint" id={helpId}>
          {isMac ? "按住 ⌘ 滚动滚轮缩放" : "按住 Ctrl 滚动滚轮缩放"}；拖拽或滚动平移，方向键也能移；点一张表查看它的数据
        </div>
      </div>

      {layout.edges.length === 0 ? (
        <Notice>这些表之间没有外键关系，所以只有表、没有连线。</Notice>
      ) : (
        <details className="raw">
          <summary>以列表查看 {layout.edges.length} 条外键</summary>
          <ul className="stack" style={{ gap: 2, marginTop: 8 }}>
            {layout.edges.map((e) => (
              <li key={e.key}>
                <LinkButton onClick={() => store.openTable(e.to)}>{e.label}</LinkButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
