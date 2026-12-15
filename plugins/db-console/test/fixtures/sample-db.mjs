// 一份可复现的样例数据库：有主键、外键、唯一约束、视图、没有主键的表，
// 冒烟测试和真机联调都用它。
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const CITIES = ["上海", "北京", "深圳", "杭州", "成都", "广州", "武汉", "南京"];
const STATUSES = ["paid", "paid", "paid", "shipped", "pending", "cancelled"];
const NAMES = ["林晚", "周叙", "沈青禾", "顾北", "陆知行", "苏砚", "江祈", "宋南枝", "唐见月", "许墨白", "韩屿", "秦昭", "叶栖迟", "白露", "程野"];
const PRODUCTS = [
  ["铅笔", "文具"], ["笔记本", "文具"], ["台灯", "家居"], ["键盘", "数码"], ["鼠标", "数码"], ["显示器", "数码"],
  ["背包", "服饰"], ["跑鞋", "运动"], ["水壶", "运动"], ["咖啡豆", "食品"], ["饼干", "食品"], ["茶叶", "食品"],
  ["小说", "图书"], ["画册", "图书"], ["台历", "文具"], ["椅子", "家居"], ["毛毯", "家居"], ["耳机", "数码"],
  ["手套", "服饰"], ["瑜伽垫", "运动"], ["毛巾", "家居"], ["保温杯", "家居"], ["灯具", "家居"], ["充电器", "数码"],
];

/** 带种子的伪随机数，保证每次生成的数据一样 */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createSampleDb(path) {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  const random = rng(20261211);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const date = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
  const day = (n) => `${date(n)} 00:00:00`;
  const moment = (n) => `${date(n)} ${String(Math.floor(random() * 24)).padStart(2, "0")}:${String(Math.floor(random() * 60)).padStart(2, "0")}:00`;

  db.exec(`
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      city TEXT,
      created_at TEXT,
      score REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      profile TEXT
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      total REAL NOT NULL,
      status TEXT NOT NULL,
      ordered_at TEXT NOT NULL
    );
    -- 没有主键、靠 rowid 定位的表
    CREATE TABLE events (
      kind TEXT NOT NULL,
      payload TEXT,
      happened_at TEXT
    );
    CREATE INDEX orders_customer ON orders(customer_id);
    CREATE VIEW order_summary AS
      SELECT o.id, c.name AS customer, p.name AS product, o.quantity, o.total, o.status
        FROM orders o
        JOIN customers c ON c.id = o.customer_id
        JOIN products p ON p.id = o.product_id;
  `);

  const customer = db.prepare(
    "INSERT INTO customers (id, name, email, city, created_at, score, is_active, profile) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (let i = 1; i <= 120; i++) {
    customer.run(
      i,
      `${pick(NAMES)}${i}`,
      `user${i}@example.com`,
      pick(CITIES),
      day(Math.floor(random() * 365)),
      Math.round(random() * 5000) / 100,
      random() < 0.85 ? 1 : 0,
      JSON.stringify({ level: Math.floor(random() * 5), tags: [pick(["vip", "new", "repeat", "beta"])] }),
    );
  }

  const product = db.prepare("INSERT INTO products (id, name, price, stock, category) VALUES (?, ?, ?, ?, ?)");
  PRODUCTS.forEach(([name, category], i) => {
    product.run(i + 1, name, Math.round((5 + random() * 995) * 100) / 100, Math.floor(random() * 500), category);
  });

  const order = db.prepare(
    "INSERT INTO orders (customer_id, product_id, quantity, total, status, ordered_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (let i = 0; i < 2000; i++) {
    const quantity = 1 + Math.floor(random() * 5);
    const price = 5 + random() * 995;
    order.run(1 + Math.floor(random() * 120), 1 + Math.floor(random() * PRODUCTS.length), quantity, Math.round(quantity * price * 100) / 100, pick(STATUSES), moment(Math.floor(random() * 365)));
  }

  const event = db.prepare("INSERT INTO events (kind, payload, happened_at) VALUES (?, ?, ?)");
  for (let i = 0; i < 40; i++) {
    event.run(pick(["click", "view", "share"]), JSON.stringify({ i, path: `/p/${Math.floor(random() * 30) + 1}` }), day(Math.floor(random() * 365)));
  }

  db.close();
  return path;
}
