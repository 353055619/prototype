import type { Overview } from "../shared/types.ts";
import { api, type Target } from "./api.ts";
import { useAsync, type AsyncState } from "./hooks.ts";
import { store, useStore } from "./store.ts";

/**
 * 数据库概况（指标 + 表清单）。看板和图表两个界面都要用：
 * 同一轮刷新里读到的直接复用，不重复去数每张表的行数。
 * 读到了就顺便记下连通情况，顶栏的状态点据此显示。
 */
export function useOverview(target: Target, key: string, tick: number): AsyncState<Overview> {
  const cached = useStore((s) => s.overview);
  const seed = cached && cached.key === key && cached.tick === tick ? cached : null;
  return useAsync(
    async () => {
      if (seed) return seed.data;
      const started = performance.now();
      try {
        const data = await api.overview(target);
        store.setOverview({ key, tick, data });
        store.setHealth({ key, ok: true, version: data.version, database: data.database, schema: data.schema, ms: Math.round(performance.now() - started) });
        return data;
      } catch (e) {
        store.setHealth({ key, ok: false, version: null, database: null, schema: null, ms: null });
        throw e;
      }
    },
    [key, tick],
    true,
    seed,
  );
}
