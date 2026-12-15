import { describe, expect, it } from "vitest";
import type { SchemaGraph } from "../src/shared/types.ts";
import { layoutGraph, NODE_W } from "../src/ui/layout.ts";

/** tables 里的表都带 id 主键、共 3 个字段；fks 是 [引用方表, 引用方字段, 被引用表, 被引用字段] */
function graph(tables: string[], fks: Array<[string, string, string, string]>, pks: Record<string, string[]> = {}): SchemaGraph {
  return {
    tables: tables.map((name) => ({ name, kind: "table", primaryKey: pks[name] ?? ["id"], columnCount: 3 })),
    foreignKeys: fks.map(([table, column, refTable, refColumn]) => ({ name: `${table}_${column}`, table, column, refSchema: "main", refTable, refColumn })),
  };
}

const byName = (g: SchemaGraph) => new Map(layoutGraph(g).nodes.map((n) => [n.name, n]));

describe("关系图布局", () => {
  it("被引用的表在左，引用它的表在右", () => {
    const n = byName(graph(["orders", "customers", "products"], [["orders", "customer_id", "customers", "id"], ["orders", "product_id", "products", "id"]]));
    const orders = n.get("orders")!;
    expect(n.get("customers")!.x).toBeLessThan(orders.x);
    expect(n.get("products")!.x).toBeLessThan(orders.x);
    // 两张被引用的表在同一列，上下排开，不重叠
    const [a, b] = [n.get("customers")!, n.get("products")!];
    expect(a.x).toBe(b.x);
    expect(a.y + a.h).toBeLessThanOrEqual(b.y);
  });

  it("多级引用一级一级往右排", () => {
    const n = byName(graph(["a", "b", "c"], [["b", "a_id", "a", "id"], ["c", "b_id", "b", "id"]]));
    expect(n.get("a")!.x).toBeLessThan(n.get("b")!.x);
    expect(n.get("b")!.x).toBeLessThan(n.get("c")!.x);
  });

  it("没有外键的表排在第一列", () => {
    const n = byName(graph(["lonely", "orders", "customers"], [["orders", "customer_id", "customers", "id"]]));
    expect(n.get("lonely")!.x).toBe(n.get("customers")!.x);
  });

  it("连线从被引用表的右边出发，落在引用表的左边，高度对得上字段所在的行", () => {
    const out = layoutGraph(graph(["orders", "customers"], [["orders", "customer_id", "customers", "id"]]));
    expect(out.edges).toHaveLength(1);
    const parent = out.nodes.find((x) => x.name === "customers")!;
    const child = out.nodes.find((x) => x.name === "orders")!;
    // 被引用的是主键 id，列在第一行：那一行的正中是表头 30 加半行 10
    expect(out.edges[0]!.d.startsWith(`M${parent.x + NODE_W} ${parent.y + 40} C`)).toBe(true);
    // 引用方那一列不是主键、没列出来，所以接在表头正中
    expect(out.edges[0]!.d.endsWith(`${child.x} ${child.y + 15}`)).toBe(true);
    expect(out.edges[0]!.label).toBe("orders.customer_id → customers.id");
  });

  it("外键成环时两张表落在同一列，连线从顶上绕过去，不会无限往右排", () => {
    const out = layoutGraph(graph(["a", "b"], [["a", "b_id", "b", "id"], ["b", "a_id", "a", "id"]]));
    const [a, b] = out.nodes;
    expect(a!.x).toBe(b!.x);
    for (const e of out.edges) {
      const parent = out.nodes.find((x) => x.name === e.from)!;
      const child = out.nodes.find((x) => x.name === e.to)!;
      expect(e.d.startsWith(`M${parent.x + NODE_W / 2} ${parent.y} C`)).toBe(true);
      expect(e.d.endsWith(`${child.x + NODE_W / 2} ${child.y}`)).toBe(true);
    }
    // 正好停在封顶的那一列，没有再往右
    expect(a!.x).toBe(24 + 6 * (NODE_W + 72));
    expect(out.width).toBe(24 * 2 + 6 * (NODE_W + 72) + NODE_W);
  });

  it("引用的表不在图里时不画这条线", () => {
    const out = layoutGraph(graph(["orders"], [["orders", "x_id", "ghost", "id"]]));
    expect(out.edges).toHaveLength(0);
    expect(out.nodes).toHaveLength(1);
  });

  it("所有节点都在画布范围内，同一列里互不重叠", () => {
    const g = graph(
      ["a", "b", "c", "d", "e", "f"],
      [
        ["b", "a_id", "a", "id"],
        ["c", "a_id", "a", "id"],
        ["d", "b_id", "b", "id"],
        ["d", "c_id", "c", "id"],
        ["e", "a_id", "a", "id"],
        ["f", "e_id", "e", "id"],
      ],
      { a: [], d: ["x", "y", "z", "w", "v", "u", "t"] },
    );
    const out = layoutGraph(g);
    for (const n of out.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.y).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w).toBeLessThanOrEqual(out.width);
      expect(n.y + n.h).toBeLessThanOrEqual(out.height);
    }
    const column = out.nodes.filter((n) => n.name === "b" || n.name === "c");
    expect(column[0]!.y + column[0]!.h).toBeLessThanOrEqual(column[1]!.y);
  });

  it("节点高度跟着列出的字段走：没有主键占一行，字段多了留一行写还有几个", () => {
    const g = graph(["nopk", "wide", "small"], [], { nopk: [], wide: ["a", "b", "c", "d", "e", "f", "g"], small: ["id"] });
    g.tables = g.tables.map((t) => ({ ...t, columnCount: t.name === "wide" ? 12 : 3 }));
    const n = byName(g);
    // 表头 30 + 一行"无主键" 20 + "另有 3 个字段" 20
    expect([n.get("nopk")!.h, n.get("nopk")!.more]).toEqual([70, 3]);
    // 表头 30 + 5 个主键 100 + "另有 5 个字段" 20
    expect([n.get("wide")!.h, n.get("wide")!.rows, n.get("wide")!.more]).toEqual([150, ["a", "b", "c", "d", "e"], 7]);
    expect([n.get("small")!.h, n.get("small")!.more]).toEqual([70, 2]);
  });
});
