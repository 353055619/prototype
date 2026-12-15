// 界面走查：用 Playwright 驱动本地预览（pnpm dev），按场景逐个操作、断言并截图。
//   node scripts/ui-walk.mjs [场景名...]      不写场景名就全跑（empty 会删掉预置连接，所以排在最后）
// 截图落在系统临时目录的 db-console-shots/ 下。控制台报错、页面异常、断言不过都算失败。
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);

/** Playwright 在 npx 缓存里；没有就退回常规解析 */
function loadPlaywright() {
  const base = join(homedir(), ".npm", "_npx");
  if (existsSync(base)) {
    for (const dir of readdirSync(base)) {
      const p = join(base, dir, "node_modules", "playwright");
      if (existsSync(join(p, "package.json"))) return require(p);
    }
  }
  return require("playwright");
}

const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
const BASE = process.env.BASE || "http://127.0.0.1:4317";
const OUT = join(tmpdir(), "db-console-shots");
mkdirSync(OUT, { recursive: true });

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: CHROME, headless: true });

const problems = [];
let shot = 0;

const must = (ok, message) => {
  if (!ok) problems.push(`[断言] ${message}`);
};
const textOf = async (frame, selector) => (await frame.locator(selector).allTextContents()).join(" | ");

async function rpc(name, args = {}) {
  const res = await fetch(`${BASE}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "tools/call", params: { name, arguments: args } }) });
  return (await res.json()).result?.structuredContent;
}

/** 打开外壳页，面板在 iframe 里。返回的面板操作对象都作用在 iframe 内部。 */
async function openPanel({ width = 720, theme = "light", vars = false, height = 900, nocaps = false } = {}) {
  const context = await browser.newContext({ viewport: { width: width + 380, height }, colorScheme: theme, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`[console] ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`[pageerror] ${e.message}`));
  const q = new URLSearchParams({ theme, width: String(width), ...(vars ? { vars: "1" } : {}), ...(nocaps ? { nocaps: "1" } : {}) });
  await page.goto(`${BASE}/?${q}`, { waitUntil: "load" });
  const frame = page.frameLocator("#frame");
  await frame.locator(".topbar").waitFor({ timeout: 15000 });
  return { context, page, frame };
}

/** 只截面板那一块，不带外壳 */
async function shoot(page, name) {
  const file = join(OUT, `${String(++shot).padStart(2, "0")}-${name}.png`);
  await page.locator("#frame").screenshot({ path: file });
  return file;
}

/** 等面板把数据取回来 */
async function settled(frame) {
  await frame.locator(".progress").waitFor({ state: "detached", timeout: 20000 }).catch(() => {});
  await frame.locator(".skeleton").first().waitFor({ state: "detached", timeout: 20000 }).catch(() => {});
}

const clickText = (frame, selector, name) => frame.locator(selector, { hasText: name }).first().click();

/** 在面板文档里执行一段代码 */
const inPanel = (page, fn, arg) => page.frames().find((f) => f.url().endsWith("/panel.html")).evaluate(fn, arg);

/** 出错时把所有打开的面板截下来，记下面板上的文字，方便定位 */
async function recordFailure(name, e) {
  const detail = [];
  for (const context of browser.contexts()) {
    const page = context.pages()[0];
    if (!page) continue;
    const frame = page.frames().find((f) => f.url().endsWith("/panel.html"));
    try {
      await page.locator("#frame").screenshot({ path: join(OUT, `FAIL-${name}.png`) });
      detail.push(String(await frame.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 400));
    } catch (inner) {
      detail.push(`（截不到图：${String(inner?.message ?? inner).split("\n")[0]}）`);
    }
  }
  problems.push(`[异常] ${name}：${String(e?.message ?? e).split("\n")[0]}`);
  // 出错在本脚本的第几行
  const where = String(e?.stack ?? "").split("\n").find((l) => l.includes("ui-walk.mjs"));
  if (where) problems.push(`        位置：${where.trim()}`);
  for (const d of detail) problems.push(`        面板上当时显示：${d}`);
}

async function scenario(name, run) {
  const before = problems.length;
  try {
    await run();
  } catch (e) {
    await recordFailure(name, e);
  }
  console.log(`${problems.length === before ? "通过" : "有问题"}  ${name}`);
}

/* ------------------------------------------------------------ 场景 -- */

const seed = await (await fetch(`${BASE}/seed`)).json();

/** 看板：三种宽度 × 深浅色 × 宿主是否传主题变量 */
async function dashboard() {
  for (const [width, theme, vars] of [[720, "light", false], [400, "light", false], [720, "dark", false], [400, "dark", true], [360, "light", true]]) {
    const { context, page, frame } = await openPanel({ width, theme, vars, height: 1000 });
    const name = `dashboard-${width}-${theme}${vars ? "-vars" : ""}`;
    await settled(frame);
    await frame.locator(".stats").waitFor({ timeout: 15000 });
    await shoot(page, name);
    must((await textOf(frame, ".section__title")).includes("表与视图"), `${name}：看不到表清单标题`);
    must((await frame.locator(".rank").count()) === 5, `${name}：行数排行应有 5 行`);
    must((await frame.locator(".rank__bar").first().evaluate((el) => el.getBoundingClientRect().width)) > 100, `${name}：排行条没有画出来`);
    must((await frame.locator(".stat").count()) === 3, `${name}：指标应有 3 项`);
    must((await frame.locator(".topbar .iconbtn").count()) === 2, `${name}：顶栏应有刷新和 SQL 两个按钮`);
    const iconRight = await frame.locator(".topbar .iconbtn").last().evaluate((el) => Math.round(el.getBoundingClientRect().right));
    must(Math.abs(iconRight - (width - 16)) <= 2, `${name}：顶栏按钮应贴右（${iconRight}，预期 ${width - 16}）`);
    await context.close();
  }
}

/** 表详情：数据网格、排序、筛选、翻页、改格子、删行、新增、结构 */
async function table() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await clickText(frame, ".row__main", "orders");
  await frame.locator("table.data tbody tr").first().waitFor();
  await settled(frame);
  await shoot(page, "table-data-720");
  must((await frame.locator("table.data tbody tr").count()) === 50, "数据网格第一页应有 50 行");
  must((await textOf(frame, ".pager")).includes("1 / 40"), "分页应显示第 1 / 40 页");

  // 排序：点"total"表头两次，从升序变降序。点在格子的角上，确认整格都能点
  const gap = await inPanel(page, () => {
    const th = [...document.querySelectorAll("th")].find((t) => t.textContent.trim() === "total");
    const a = th.getBoundingClientRect();
    const b = th.querySelector(".thbtn").getBoundingClientRect();
    return Math.max(Math.abs(a.left - b.left), Math.abs(a.right - b.right), Math.abs(a.top - b.top), Math.abs(a.bottom - b.bottom));
  });
  must(gap <= 1.01, `排序按钮没有铺满表头格（差 ${gap.toFixed(1)}px）`);
  await frame.locator("th", { hasText: "total" }).first().click({ position: { x: 2, y: 2 } });
  await settled(frame);
  must((await frame.locator('th[aria-sort="ascending"]').count()) === 1, "点一次表头后应是升序");
  await frame.locator("th", { hasText: "total" }).first().click({ position: { x: 2, y: 2 } });
  await settled(frame);
  must((await frame.locator('th[aria-sort="descending"]').count()) === 1, "点两次表头后应是降序");
  await shoot(page, "table-sorted-720");

  // 筛选
  await frame.locator('input[type="search"]').fill("paid");
  await page.waitForTimeout(900);
  await settled(frame);
  await shoot(page, "table-filtered-720");
  const count = await textOf(frame, ".muted.num");
  must(count.includes("共 1,008 行"), `筛选 paid 后应显示共 1,008 行，实际「${count}」`);
  await clickText(frame, ".btn", "清除筛选").catch(() => {});
  if (await frame.locator('input[type="search"]').count()) await frame.locator('input[type="search"]').fill("");
  await page.waitForTimeout(900);
  await settled(frame);

  // 翻页
  await frame.locator('button[aria-label="下一页"]').click();
  await settled(frame);
  must((await textOf(frame, ".pager")).includes("2 / 40"), "点下一页后应是第 2 / 40 页");

  // 改格子：双击第二行 total 列
  const cell = frame.locator('table.data tbody tr').nth(1).locator("td").nth(4);
  await cell.dblclick();
  await frame.locator("dialog[open]").waitFor();
  await shoot(page, "table-cell-editor-720");
  must((await textOf(frame, "dialog .dlg__title")).includes("修改 orders.total"), "应打开改格子的对话框");
  await page.keyboard.press("Escape");
  await frame.locator("dialog[open]").waitFor({ state: "detached" });

  // 删行：点垃圾桶出现"确认删除"，再点取消
  await frame.locator('table.data tbody tr').nth(2).locator('button[aria-label^="删除第"]').click();
  must((await frame.locator(".rowconfirm").count()) === 1, "点删除后应出现确认删除");
  await shoot(page, "table-row-confirm-720");
  await frame.locator('button[aria-label="取消删除"]').click();
  must((await frame.locator(".rowconfirm").count()) === 0, "取消后不该还有确认删除");

  // 新增一行
  await frame.locator(".toolbar .btn", { hasText: "新增一行" }).click();
  await frame.locator("dialog[open]").waitFor();
  await shoot(page, "table-insert-720");
  await page.keyboard.press("Escape");

  // 结构
  await clickText(frame, ".viewnav__tab", "结构");
  await frame.locator("table.struct tbody tr").first().waitFor();
  await shoot(page, "table-structure-720");
  must((await frame.locator("table.struct tbody tr").count()) === 7, "orders 应有 7 个字段");
  must((await frame.locator("table.struct .linkbtn").count()) === 2, "结构里应有 2 个外键链接");
  await clickText(frame, "table.struct .linkbtn", "customers.id");
  await frame.locator(".topbar__title", { hasText: "customers" }).waitFor();
  await frame.locator("table.data tbody tr").first().waitFor();
  must((await frame.locator("table.struct").count()) === 0, "从外键链接过去应落在 customers 的数据页");

  // 窄屏深色
  await context.close();
  const narrow = await openPanel({ width: 400, theme: "dark", vars: true, height: 900 });
  await settled(narrow.frame);
  await clickText(narrow.frame, ".row__main", "orders");
  await narrow.frame.locator("table.data tbody tr").first().waitFor();
  await settled(narrow.frame);
  await shoot(narrow.page, "table-data-400-dark");
  must((await narrow.frame.locator("table.data tbody tr").count()) === 50, "窄屏第一页也应有 50 行");
  // 新增一行在顶部工具栏里就能点到，不用滚到数据底部
  const addTop = await inPanel(narrow.page, () => Math.round(document.querySelector('.toolbar .iconbtn[aria-label="新增一行"]').getBoundingClientRect().top));
  must(addTop < 220, `窄屏下"新增一行"应在网格上方（离顶 ${addTop}px）`);
  await narrow.frame.locator('.toolbar .iconbtn[aria-label="新增一行"]').click();
  await narrow.frame.locator("dialog[open]").waitFor();
  must((await textOf(narrow.frame, "dialog .dlg__title")).includes("新增一行"), "点顶部的新增按钮应打开新增对话框");
  await shoot(narrow.page, "table-insert-400-dark");
  await narrow.page.keyboard.press("Escape");
  await clickText(narrow.frame, ".viewnav__tab", "结构");
  await narrow.frame.locator("table.struct tbody tr").first().waitFor();
  await shoot(narrow.page, "table-structure-400-dark");
  await narrow.context.close();
}

/** 关系图 */
async function graph() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await clickText(frame, ".viewnav__tab", "关系图");
  await frame.locator(".node").first().waitFor({ timeout: 15000 });
  await shoot(page, "graph-720-light");
  must((await frame.locator(".node").count()) === 5, "关系图应有 5 个表节点");
  must((await frame.locator(".wires > path").count()) === 2, "样例库应有 2 条外键连线");
  await clickText(frame, "details summary", "以列表查看");
  await shoot(page, "graph-list-720-light");
  await context.close();

  for (const [width, theme, vars] of [[400, "dark", true], [360, "light", false]]) {
    const s = await openPanel({ width, theme, vars, height: 900 });
    await settled(s.frame);
    await clickText(s.frame, ".viewnav__tab", "关系图");
    await s.frame.locator(".node").first().waitFor({ timeout: 15000 });
    await shoot(s.page, `graph-${width}-${theme}`);
    // 节点应该在画布里面
    const inside = await inPanel(s.page, () => {
      const box = document.querySelector(".graph").getBoundingClientRect();
      return [...document.querySelectorAll(".node")].every((n) => {
        const r = n.getBoundingClientRect();
        return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
      });
    });
    must(inside, `${width} 宽的关系图：节点跑出了画布`);
    await s.context.close();
  }
}

/** 图表：柱状、折线、饼图 */
async function chart() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await clickText(frame, ".viewnav__tab", "图表");
  await frame.locator("svg.chart").first().waitFor({ timeout: 15000 });
  // 默认按取值少的字段分组，而不是按编号这种每行都不同的字段
  const dimension = frame.getByLabel("按什么分组", { exact: true });
  must((await dimension.inputValue()) === "city", `图表页默认应按 city 分组，实际「${await dimension.inputValue()}」`);
  await shoot(page, "chart-bar-720-light");
  must((await textOf(frame, ".chart")).length > 0, "柱状图应有文字标签");

  // 按编号分组看不出规律：应提醒换字段
  await dimension.selectOption("id");
  await frame.locator(".notice", { hasText: "看不出规律" }).waitFor({ timeout: 15000 });
  await shoot(page, "chart-tiny-groups-720-light");
  await dimension.selectOption("city");
  await frame.locator(".notice", { hasText: "看不出规律" }).waitFor({ state: "detached", timeout: 15000 });

  // 饼图：环形图按自己的尺寸画，图例在面板里看得见
  await clickText(frame, ".seg__opt", "饼图");
  await frame.locator(".legend__item").first().waitFor({ timeout: 15000 });
  await shoot(page, "chart-pie-720-light");
  must((await frame.locator(".legend__item").count()) > 1, "饼图应有图例");
  const pieBox = await inPanel(page, () => ({
    donut: Math.round(document.querySelector(".pie svg").getBoundingClientRect().width),
    legendTop: Math.round(document.querySelector(".legend").getBoundingClientRect().top),
  }));
  must(pieBox.donut <= 240, `环形图不该撑满整栏（宽 ${pieBox.donut}px）`);
  must(pieBox.legendTop < 700, `饼图的图例应紧跟在图旁边（离面板顶 ${pieBox.legendTop}px）`);

  // 折线图：按天看订单走势
  await frame.getByLabel("表", { exact: true }).selectOption("orders");
  await dimension.selectOption("ordered_at");
  await frame.getByLabel("时间粒度", { exact: true }).selectOption("day");
  await clickText(frame, ".seg__opt", "折线图");
  await settled(frame);
  await page.waitForTimeout(600);
  await shoot(page, "chart-line-720-light");
  const dots = await frame.locator("svg.chart circle.dot-mark").count();
  must(dots >= 3, `按天的订单走势应有多个数据点，实际 ${dots} 个`);
  must((await frame.locator(".muted", { hasText: "只取了前" }).count()) === 0, "按时间走的图不该被截成前 20 组");
  // 横轴日期：完整、不重叠
  const axis = await inPanel(page, () => {
    const texts = [...document.querySelectorAll("svg.chart text")].filter((t) => /^\d{4}-\d{2}-\d{2}/.test(t.textContent ?? ""));
    const boxes = texts.map((t) => t.getBoundingClientRect());
    let overlapping = 0;
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) if (boxes[a].left < boxes[b].right - 1 && boxes[b].left < boxes[a].right - 1) overlapping++;
    }
    return { count: texts.length, overlapping, cut: texts.filter((t) => (t.textContent ?? "").endsWith("…")).length };
  });
  must(axis.count >= 4 && axis.overlapping === 0, `横轴日期标签应标出几个且不重叠：${axis.count} 个，重叠 ${axis.overlapping} 对`);
  must(axis.cut === 0, "横轴日期标签不该被截断");

  await clickText(frame, "details summary", "查看数据表与生成的 SQL");
  await shoot(page, "chart-data-720-light");
  await context.close();

  const narrow = await openPanel({ width: 400, theme: "dark", vars: true, height: 1000 });
  await settled(narrow.frame);
  await clickText(narrow.frame, ".viewnav__tab", "图表");
  await narrow.frame.locator("svg.chart").first().waitFor({ timeout: 15000 });
  must((await narrow.frame.getByLabel("按什么分组", { exact: true }).inputValue()) === "city", "窄屏默认也应按 city 分组");
  await shoot(narrow.page, "chart-bar-400-dark");
  await clickText(narrow.frame, ".seg__opt", "饼图");
  await narrow.frame.locator(".legend__item").first().waitFor({ timeout: 15000 });
  await shoot(narrow.page, "chart-pie-400-dark");
  const narrowLegendTop = await inPanel(narrow.page, () => Math.round(document.querySelector(".legend").getBoundingClientRect().top));
  must(narrowLegendTop < 700, `窄屏饼图的图例也应看得见（离面板顶 ${narrowLegendTop}px）`);
  await narrow.context.close();
}

/** SQL 控制台：查询直接跑，写语句先确认 */
async function sql() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await frame.locator('button[aria-label="SQL 控制台"]').click();
  await frame.locator("textarea").waitFor();
  await frame.locator("textarea").fill("SELECT status, COUNT(*) AS n FROM orders GROUP BY status ORDER BY n DESC");
  await frame.locator("textarea").press("Control+Enter");
  await frame.locator(".sqlresult table.data tbody tr").first().waitFor({ timeout: 15000 });
  await shoot(page, "sql-query-720-light");
  must((await frame.locator(".sqlresult tbody tr").count()) > 0, "查询应有结果行");

  // 多条查询
  await frame.locator("textarea").fill("SELECT 1 AS a; SELECT 2 AS b");
  await frame.locator("textarea").press("Control+Enter");
  await page.waitForTimeout(800);
  must((await frame.locator(".sqlresult .sqlresult__meta").count()) === 2, "两条查询应有两块结果");
  must((await textOf(frame, ".sqlresult__meta")).includes("第 2 条"), "两块结果应分别标出是第几条");

  // 写语句：弹确认框，不执行
  await frame.locator("textarea").fill("UPDATE products SET price = 999 WHERE id = 1");
  await frame.locator("textarea").press("Control+Enter");
  await frame.locator("dialog[alertdialog], dialog[role=alertdialog]").first().waitFor({ timeout: 15000 });
  await shoot(page, "sql-write-confirm-720-light");
  const focused = await inPanel(page, () => document.activeElement?.textContent?.trim());
  must(focused === "取消", `确认框的默认焦点应在"取消"，实际是「${focused}」`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const price = (await rpc("db_query", { connection: seed.sqlite.id, sql: "SELECT price FROM products WHERE id = 1" })).rows[0].price.v;
  must(price !== 999, `取消后不该改数据，但 price 已是 ${price}`);

  // 出错：原因显示在原地
  await frame.locator("textarea").fill("SELECT * FROM no_such_table");
  await frame.locator("textarea").press("Control+Enter");
  await frame.locator(".sqlview .alertbox").waitFor({ timeout: 15000 });
  await shoot(page, "sql-error-720-light");
  await context.close();

  const narrow = await openPanel({ width: 400, theme: "light", height: 900 });
  await settled(narrow.frame);
  await narrow.frame.locator('button[aria-label="SQL 控制台"]').click();
  await narrow.frame.locator("textarea").fill("SELECT id, name, email FROM customers LIMIT 5");
  await narrow.frame.locator("textarea").press("Control+Enter");
  await narrow.frame.locator(".sqlresult table.data tbody tr").first().waitFor({ timeout: 15000 });
  await shoot(narrow.page, "sql-query-400-light");
  await narrow.context.close();
}

/** Agent 发来的写操作：横幅 → 确认 → 结果回传对话 */
async function agent() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  const agentSql = "UPDATE products SET price = price WHERE id = 1";
  const sent = await (await fetch(`${BASE}/agent-write`, { method: "POST", body: JSON.stringify({ sql: agentSql }) })).json();
  must(sent.status === "approval_required", `Agent 的写操作应进入待确认，实际「${JSON.stringify(sent).slice(0, 120)}」`);
  await frame.locator(".banner").waitFor({ timeout: 15000 });
  must((await textOf(frame, ".banner")).includes("Agent 提交了 1 项写操作"), "横幅应说明是 Agent 提交的");
  await shoot(page, "agent-banner-720-light");
  await clickText(frame, ".banner .btn", "查看");
  await frame.locator("dialog[open]").waitFor();
  await shoot(page, "agent-confirm-720-light");
  must((await textOf(frame, "dialog")).includes(agentSql), "确认框应原样显示将执行的语句");
  must((await textOf(frame, "dialog")).includes("Agent 发起"), "确认框应说明这是 Agent 发起的");
  await clickText(frame, "dialog .btn", "确认执行");
  await frame.locator("dialog .alertbox").waitFor({ timeout: 15000 });
  await shoot(page, "agent-result-720-light");
  must((await textOf(frame, "dialog")).includes("已执行"), "确认后应显示已执行");
  await clickText(frame, "dialog .btn", "关闭");
  await page.waitForTimeout(400);
  must((await frame.locator(".banner").count()) === 0, "处理完后横幅应消失");
  const log = await page.evaluate(() => document.querySelector("#log").textContent);
  must(log.includes("用户已确认执行"), `结果应回传给对话，宿主日志里是「${log}」`);
  await context.close();
}

/** 连接切换菜单：换连接、看库与模式列表 */
async function switcher() {
  const { context, page, frame } = await openPanel({ width: 400, height: 1000 });
  await settled(frame);
  await frame.locator(".chip").click();
  await frame.locator(".menu").waitFor();
  await shoot(page, "switcher-menu-400-light");
  must((await frame.locator('.menu [role="menuitemradio"]').count()) >= 3, "菜单应列出 3 个连接");
  await clickText(frame, ".menu__item", "测试 PostgreSQL");
  await frame.locator(".stats").waitFor({ timeout: 20000 });
  await settled(frame);
  must((await textOf(frame, ".statusline")).includes("PostgreSQL"), "切到 PostgreSQL 后状态行应显示 PostgreSQL");
  await shoot(page, "dashboard-pg-400-light");

  // 再打开：应有库和模式两组
  await frame.locator(".chip").click();
  await frame.locator(".menu").waitFor();
  await page.waitForTimeout(400);
  await shoot(page, "switcher-pg-menu-400-light");
  const labels = await textOf(frame, ".menu__label");
  must(labels.includes("库") && labels.includes("模式"), `PostgreSQL 的菜单应有库和模式，实际「${labels}」`);

  // 删库要输入库名：不输不能确认
  await clickText(frame, ".menu__item", "删除当前库");
  await frame.locator("dialog[open]").waitFor({ timeout: 15000 });
  const confirm = frame.locator("dialog .btn--danger-solid");
  must(await confirm.isDisabled(), "没输入库名时确认按钮应不可用");
  await shoot(page, "drop-database-confirm-400-light");
  await page.keyboard.press("Escape");

  // 管理连接
  await frame.locator(".chip").click();
  await clickText(frame, ".menu__item", "管理连接");
  await frame.locator("#conn-title").waitFor();
  await shoot(page, "connections-list-400-light");
  must((await frame.locator(".row__main").count()) >= 3, "连接列表应有 3 个连接");
  await context.close();
}

/** 连接管理：列表、测试、新建表单、表单出错时保留内容 */
async function connections() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await frame.locator(".chip").click();
  await clickText(frame, ".menu__item", "管理连接");
  await frame.locator("#conn-title").waitFor();
  await shoot(page, "connections-720-light");
  must((await textOf(frame, ".section__title")).includes("工作区里的数据库文件"), "应有工作区文件一节");
  const found = frame.locator('section[aria-labelledby="found-title"]');
  must((await found.locator(".row").count()) === 1, "工作区里应找到 1 个数据库文件");
  const firstFile = await found.locator(".row").first().textContent();
  must((firstFile ?? "").includes("sample.db"), `找到的应是 sample.db，实际「${firstFile}」`);
  must((await found.locator(".tag", { hasText: "已添加" }).count()) === 1, "已连接过的文件应标着已添加");

  // 测试连接：样例库和 MySQL 都应报"连接正常"
  await frame.locator('button[aria-label="测试 样例订单库"]').click();
  await frame.locator('button[aria-label="测试 测试 MySQL"]').click();
  await frame.locator(".statusline--ok", { hasText: "连接正常" }).nth(1).waitFor({ timeout: 15000 });
  await shoot(page, "connections-tested-720-light");

  // 新建
  await clickText(frame, ".topbar .btn", "新建连接");
  await frame.locator(".seg").waitFor();
  await shoot(page, "connection-form-sqlite-720-light");
  await clickText(frame, ".seg__opt", "PostgreSQL");
  await shoot(page, "connection-form-pg-720-light");
  // 鼠标悬停在实心按钮上，底色不能变（变了浅色字就看不见了）
  const primary = frame.locator(".btn--primary");
  const plain = await inPanel(page, () => getComputedStyle(document.querySelector(".btn--primary")).backgroundColor);
  await primary.hover();
  await page.waitForTimeout(150);
  const hovered = await inPanel(page, () => getComputedStyle(document.querySelector(".btn--primary")).backgroundColor);
  must(plain === hovered, `实心按钮悬停后不该换底色：${plain} → ${hovered}`);
  await frame.locator(".topbar .btn", { hasText: "新建连接" }).waitFor({ state: "detached" });

  // 填错：文件不存在
  await clickText(frame, ".seg__opt", "SQLite");
  await frame.locator('input[placeholder="~/data/app.db"]').fill("/nonexistent/x.db");
  await clickText(frame, ".btn", "保存并打开");
  await frame.locator("form .alertbox").waitFor({ timeout: 15000 });
  await shoot(page, "connection-form-error-720-light");
  must((await frame.locator('input[placeholder="~/data/app.db"]').inputValue()) === "/nonexistent/x.db", "出错后填的内容应保留");

  // 删除连接要确认
  await clickText(frame, ".btn", "取消");
  await frame.locator("#conn-title").waitFor();
  await frame.locator('button[aria-label="删除连接 测试 MySQL"]').click();
  await frame.locator("dialog[open]").waitFor();
  await shoot(page, "connection-delete-confirm-720-light");
  await page.keyboard.press("Escape");
  await context.close();

  const dark = await openPanel({ width: 400, theme: "dark", vars: true, height: 1000 });
  await settled(dark.frame);
  await dark.frame.locator(".chip").click();
  await clickText(dark.frame, ".menu__item", "管理连接");
  await dark.frame.locator("#conn-title").waitFor();
  await shoot(dark.page, "connections-400-dark");
  await clickText(dark.frame, ".topbar .btn", "新建连接");
  await clickText(dark.frame, ".seg__opt", "MySQL");
  await shoot(dark.page, "connection-form-mysql-400-dark");
  await dark.context.close();
}

/** 表操作与建表：新建表、清空表确认 */
async function tableActions() {
  const { context, page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await clickText(frame, ".btn", "新建表");
  await frame.locator("dialog[open]").waitFor();
  await frame.locator('dialog input[placeholder="如 orders"]').fill("notes");
  await frame.locator('dialog input[placeholder="如 amount"]').fill("body");
  await shoot(page, "create-table-720-light");
  await clickText(frame, "dialog .dlg__foot .btn", "创建表");
  await frame.locator("dialog[open]").waitFor({ state: "detached", timeout: 15000 });
  await frame.locator(".state__title").waitFor({ timeout: 15000 });
  must((await textOf(frame, ".topbar__title")).trim() === "notes", "建表后应进入新表");
  await shoot(page, "table-empty-720-light");
  must((await textOf(frame, ".state__title")).includes("还没有数据"), "新表应显示空状态");

  // 加字段
  await clickText(frame, ".viewnav__tab", "结构");
  await clickText(frame, ".btn", "加字段");
  await frame.locator("dialog[open]").waitFor();
  await frame.locator('dialog input[placeholder="如 amount"]').fill("score");
  await clickText(frame, "dialog .dlg__foot .btn", "添加字段");
  await frame.locator("dialog[open]").waitFor({ state: "detached", timeout: 15000 });
  await page.waitForTimeout(600);
  must((await textOf(frame, "table.struct")).includes("score"), "加字段后结构里应有 score");

  // 回到数据页，添加第一行
  await clickText(frame, ".viewnav__tab", "数据");
  await frame.locator(".state__title").waitFor({ timeout: 15000 });
  await clickText(frame, ".content .btn", "新增一行");
  await frame.locator("dialog[open]").waitFor();
  await shoot(page, "insert-first-row-720-light");
  await frame.getByLabel("body", { exact: true }).fill("买牛奶");
  await frame.getByLabel("score", { exact: true }).fill("5");
  await clickText(frame, "dialog .dlg__foot .btn", "新增");
  await frame.locator("dialog[open]").waitFor({ state: "detached", timeout: 15000 });
  await frame.locator("table.data tbody tr").first().waitFor({ timeout: 15000 });
  const added = (await frame.locator("table.data tbody tr").first().textContent()) ?? "";
  must(added.includes("买牛奶") && added.includes("5"), `新增的一行应出现在网格里，实际「${added}」`);

  // 清空表：确认框默认焦点在取消
  await frame.locator(".viewnav .menu-trigger").click();
  await shoot(page, "table-menu-720-light");
  await clickText(frame, ".menu__item", "清空表");
  await frame.locator("dialog[open]").waitFor({ timeout: 15000 });
  await shoot(page, "truncate-confirm-720-light");
  const focused = await inPanel(page, () => document.activeElement?.textContent?.trim());
  must(focused === "取消", `确认框默认焦点应在取消，实际「${focused}」`);
  await clickText(frame, "dialog .btn", "确认执行");
  await frame.locator("dialog .alertbox").waitFor({ timeout: 15000 });
  await shoot(page, "truncate-result-720-light");
  await clickText(frame, "dialog .btn", "关闭");
  await frame.locator(".state__title").waitFor({ timeout: 15000 });
  must((await frame.locator("table.data tbody tr").count()) === 0, "清空后网格里不应再有数据行");
  await context.close();
}

/** 记住位置：关掉重开还在原来那张表 */
async function restore() {
  const { page, frame } = await openPanel({ width: 720, height: 1000 });
  await settled(frame);
  await clickText(frame, ".row__main", "products");
  await frame.locator("table.data tbody tr").first().waitFor();
  await page.waitForTimeout(700);
  await page.locator("#reopen").click();
  await frame.locator("table.data tbody tr").first().waitFor({ timeout: 15000 });
  must((await textOf(frame, ".topbar__title")).trim() === "products", "重开面板应回到 products 表");
  await page.locator('select[id="theme"]').selectOption("dark");
  await page.waitForTimeout(400);
  const bg = await inPanel(page, () => getComputedStyle(document.body).backgroundColor);
  must(bg === "rgb(10, 10, 10)", `宿主换深色后面板应跟着变，实际底色 ${bg}`);
  await shoot(page, "restore-720-dark");
}

/** 宿主什么都不支持：功能关掉，但不报错、不乱提示 */
async function nocaps() {
  const { context, frame } = await openPanel({ width: 400, height: 900, nocaps: true });
  await settled(frame);
  await clickText(frame, ".row__main", "orders");
  await frame.locator("table.data tbody tr").first().waitFor({ timeout: 15000 });
  must((await frame.locator(".toasts .toast").count()) === 0, "宿主不支持记住位置时不该反复弹提示");
  await context.close();
}

/** 首次使用：一个连接都没有 */
async function empty() {
  for (const c of seed.connections) await rpc("db_delete_connection", { connection: c.id });
  const { context, page, frame } = await openPanel({ width: 400, height: 900 });
  await frame.locator(".state__title").waitFor({ timeout: 15000 });
  await settled(frame);
  await shoot(page, "empty-400-light");
  must((await textOf(frame, ".state__title")).includes("连接一个数据库"), "空状态应引导新建连接");
  must((await textOf(frame, ".section__title")).includes("工作区里的数据库文件"), "空状态下应列出工作区里的文件");
  await context.close();
  const wide = await openPanel({ width: 720, theme: "dark", vars: true, height: 900 });
  await wide.frame.locator(".state__title").waitFor({ timeout: 15000 });
  await settled(wide.frame);
  await shoot(wide.page, "empty-720-dark");
  await wide.context.close();
}

/* ------------------------------------------------------------ 跑 -- */

const scenarios = { dashboard, table, graph, chart, sql, agent, switcher, connections, tableActions, restore, nocaps, empty };
const wanted = process.argv.slice(2).filter((n) => n !== "empty");
// empty 会删光预置连接，只在明确点名、或全跑时放在最后
const order = wanted.length ? wanted : Object.keys(scenarios).filter((n) => n !== "empty");
if (!wanted.length || process.argv.includes("empty")) order.push("empty");

for (const name of order) {
  if (!scenarios[name]) {
    problems.push(`[参数] 没有场景「${name}」`);
    continue;
  }
  await scenario(name, scenarios[name]);
}

await browser.close();
console.log(`截图 ${shot} 张，在 ${OUT}`);
if (problems.length) {
  console.log(`发现 ${problems.length} 个问题：`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(1);
}
console.log("没有控制台报错，没有页面异常，断言全过。");
