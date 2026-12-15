import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefCallback, type RefObject } from "react";
import { errorOf, type ApiError } from "./api.ts";
import { store } from "./store.ts";

export interface AsyncState<T> {
  data: T | null;
  error: ApiError | null;
  /** 正在取数，包括后台刷新 */
  loading: boolean;
  /** 超过 15 秒还没回来 */
  slow: boolean;
  /** 这一批的第一次数据还没到 */
  initial: boolean;
  reload: () => void;
}

/** 界面先按"很快回来"画；过了这个时间补一句"比平时慢" */
const SLOW_MS = 15_000;

/**
 * 取一块数据。deps 变了就重新取，上一批的数据不冒充这一批的；
 * 同一批的刷新期间继续显示旧数据，不闪成加载态。
 * fn 每次渲染都取最新的，靠 deps 决定什么时候重跑。
 * seed 是别处已经取到的同一批数据：有它就直接显示，不用再等一次。
 */
export function useAsync<T>(fn: () => Promise<T>, deps: ReadonlyArray<unknown>, enabled = true, seed?: { key: string; data: T } | null): AsyncState<T> {
  const key = deps.map((d) => String(d)).join("\u0001");
  const [shot, setShot] = useState<{ key: string; data: T } | null>(() => (seed && seed.key === key ? { key, data: seed.data } : null));
  const [failure, setFailure] = useState<{ key: string; error: ApiError } | null>(null);
  const [load, setLoad] = useState<{ key: string; on: boolean }>({ key: "", on: enabled });
  const [slow, setSlow] = useState(false);
  const [tick, setTick] = useState(0);
  const latest = useRef(fn);
  latest.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setSlow(false);
    setLoad({ key, on: true });
    store.begin();
    const slowTimer = setTimeout(() => {
      if (alive) setSlow(true);
    }, SLOW_MS);
    latest
      .current()
      .then(
        (data) => {
          if (!alive) return;
          setShot({ key, data });
          setFailure(null);
        },
        (e: unknown) => {
          if (!alive) return;
          setFailure({ key, error: errorOf(e) });
        },
      )
      .finally(() => {
        clearTimeout(slowTimer);
        store.end();
        if (alive) {
          setSlow(false);
          setLoad({ key, on: false });
        }
      });
    return () => {
      alive = false;
      clearTimeout(slowTimer);
    };
  }, [key, tick, enabled]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const data = shot?.key === key ? shot.data : null;
  const error = failure?.key === key ? failure.error : null;
  const loading = enabled && (load.key === key ? load.on : true);
  return { data, error, loading, slow: slow && loading, initial: loading && data === null, reload };
}

/** 元素的内容宽度：图表按实际像素画，文字才不糊。
 *  元素可能晚于组件才出现（数据到了才画出来），所以用回调式的 ref：元素挂上来那一刻再开始量。 */
export function useElementWidth<T extends HTMLElement>(): [RefCallback<T>, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    const update = () => setWidth(Math.floor(el.clientWidth));
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, width];
}

/** 弹层打开时：点外面或按 Esc 关闭 */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open, ref, onClose]);
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
