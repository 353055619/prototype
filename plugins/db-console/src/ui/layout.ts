import type { SchemaGraph } from "../shared/types.ts";

export interface GraphNode {
  name: string;
  kind: "table" | "view";
  x: number;
  y: number;
  w: number;
  h: number;
  /** 节点里列出的字段（主键） */
  rows: string[];
  /** 没列出来的字段数 */
  more: number;
}

export interface GraphEdge {
  key: string;
  /** 被引用的表 */
  from: string;
  /** 定义这个外键的表 */
  to: string;
  /** 读得懂的说明，也是连线的数据表替代 */
  label: string;
  d: string;
}

export interface GraphLayout {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

export const NODE_W = 188;
const PAD = 24;
const GAP_X = 72;
const GAP_Y = 20;
const HEAD_H = 30;
const ROW_H = 20;
/** 节点里最多列几个主键字段 */
const MAX_ROWS = 5;
/** 最多排几列。外键成环时层数会一直往后推，封顶后环上的表落在同一列，连线从顶上绕过去 */
const MAX_LAYER = 6;

/**
 * 表关系图的分层布局：被引用的表排在左边，引用它的表排在右边。
 * 不看 DOM，位置全部算出来，所以节点框和连线的端点能严格对上。
 */
export function layoutGraph(g: SchemaGraph): GraphLayout {
  const fks = g.foreignKeys.filter((f) => f.table !== f.refTable);
  const info = new Map(g.tables.map((t) => [t.name, t]));
  const sorted = [...g.tables].sort((a, b) => a.name.localeCompare(b.name));

  const layer = new Map<string, number>(sorted.map((t) => [t.name, 0]));
  // 不成环时表数轮以内一定稳定；成环时要推到封顶才停，所以按列数上限给轮数
  for (let round = 0; round < MAX_LAYER + 2; round++) {
    let moved = false;
    for (const f of fks) {
      const parent = layer.get(f.refTable);
      const child = layer.get(f.table);
      if (parent === undefined || child === undefined) continue;
      const want = Math.min(MAX_LAYER, parent + 1);
      if (child < want) {
        layer.set(f.table, want);
        moved = true;
      }
    }
    if (!moved) break;
  }

  const layers: string[][] = [];
  for (const t of sorted) {
    const l = layer.get(t.name) ?? 0;
    (layers[l] ??= []).push(t.name);
  }

  const nodes: GraphNode[] = [];
  /** 每张表中心的纵坐标，给下一列排顺序用 */
  const centerY = new Map<string, number>();

  layers.forEach((names, l) => {
    // 父表在上一列的，按父表的平均高度排，连线少交叉；其余按名字
    const score = (name: string): number => {
      const ys = fks
        .filter((f) => f.table === name && layer.get(f.refTable) === l - 1)
        .map((f) => centerY.get(f.refTable))
        .filter((y): y is number => y !== undefined);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Number.MAX_SAFE_INTEGER;
    };
    const order = [...names].sort((a, b) => score(a) - score(b) || a.localeCompare(b));

    let y = PAD;
    for (const name of order) {
      const t = info.get(name);
      const total = t?.columnCount ?? 0;
      const rows = (t?.primaryKey ?? []).slice(0, MAX_ROWS);
      const more = Math.max(0, total - rows.length);
      const h = HEAD_H + Math.max(1, rows.length) * ROW_H + (more > 0 ? ROW_H : 0);
      nodes.push({ name, kind: t?.kind ?? "table", x: PAD + l * (NODE_W + GAP_X), y, w: NODE_W, h, rows, more });
      centerY.set(name, y + h / 2);
      y += h + GAP_Y;
    }
  });

  const nodeOf = new Map(nodes.map((n) => [n.name, n]));
  // 连线接在对应字段那一行；那一行没列出来就接在表头
  const port = (n: GraphNode, column: string): number => {
    const i = n.rows.indexOf(column);
    return i >= 0 ? n.y + HEAD_H + i * ROW_H + ROW_H / 2 : n.y + HEAD_H / 2;
  };

  const edges: GraphEdge[] = [];
  for (const f of fks) {
    const parent = nodeOf.get(f.refTable);
    const child = nodeOf.get(f.table);
    // 被引用的表不在这个模式里（或不存在的表），画不出来
    if (!parent || !child) continue;
    const label = `${f.table}.${f.column} → ${f.refTable}.${f.refColumn}`;
    let d: string;
    if (child.x > parent.x) {
      const x1 = parent.x + parent.w;
      const x2 = child.x;
      const y1 = port(parent, f.refColumn);
      const y2 = port(child, f.column);
      const dx = Math.max(24, (x2 - x1) / 2);
      d = `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    } else {
      // 成环或同列：从两张表的顶上绕过去
      const lift = 18;
      const cx1 = parent.x + parent.w / 2;
      const cx2 = child.x + child.w / 2;
      d = `M${cx1} ${parent.y} C${cx1} ${parent.y - lift}, ${cx2} ${child.y - lift}, ${cx2} ${child.y}`;
    }
    edges.push({ key: `${f.table}.${f.column}`, from: f.refTable, to: f.table, label, d });
  }

  const right = nodes.reduce((m, n) => Math.max(m, n.x + n.w), PAD);
  const bottom = nodes.reduce((m, n) => Math.max(m, n.y + n.h), PAD);
  return { nodes, edges, width: right + PAD, height: bottom + PAD };
}
