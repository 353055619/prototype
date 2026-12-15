// 本地预览：模拟 ZCode 宿主，把构建好的面板跑起来，背后连真实的 dist/server.mjs。
//   pnpm dev  →  http://127.0.0.1:4317/
//     /            外壳页：面板在 iframe 里，和 ZCode 里一样走跨窗口消息
//     /audit.html  面板直接铺满整个页面，给设计审查和截图用
//   地址参数：?theme=light|dark  ?width=360|400|720|fill  ?vars=1（宿主把主题变量传给面板）
//             ?state=<JSON>（面板初始位置）  ?nocaps=1（宿主什么都不支持）
//             ?act=new-connection[:postgres|mysql]（审查页用：自动打开新建连接表单）
// 预览用临时数据目录，密码只放在服务进程的内存里：不碰你保存的连接，也不碰钥匙串。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSampleDb } from "../test/fixtures/sample-db.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const PORT = Number(process.env.PORT || 4317);
const HOST = "127.0.0.1";

if (!existsSync(join(dist, "ui", "panel.html")) || !existsSync(join(dist, "server.mjs"))) {
  console.error("还没构建。先跑：node scripts/build.mjs");
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), "db-console-dev-"));
/** 模拟 ZCode 打开的工作区。样例库放在里面第二层，顺便验证"工作区里的数据库文件"能找到它 */
const workspaceRoot = join(dataDir, "workspace");
mkdirSync(join(workspaceRoot, "data"), { recursive: true });
/** 每次请求都重新读：改完界面只要重新构建、刷新页面，不用重启预览 */
const panelHtml = () => readFileSync(join(dist, "ui", "panel.html"), "utf8");
const hostJs = readFileSync(join(root, "scripts", "dev-host.js"), "utf8");

/* ------------------------------------------------------------ MCP 客户端 -- */

/** 起真实的服务进程，按行收发 JSON-RPC */
class McpClient {
  constructor() {
    this.child = spawn(process.execPath, [join(dist, "server.mjs")], {
      cwd: workspaceRoot,
      env: { ...process.env, DB_CONSOLE_DATA_DIR: dataDir, DB_CONSOLE_SECRET_STORE: "memory", ZCODE_WORKSPACE_ROOT: workspaceRoot },
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.next = 0;
    this.pending = new Map();
    this.buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.onData(chunk));
    this.child.on("exit", (code) => {
      for (const p of this.pending.values()) p.reject(new Error(`服务进程已退出（代码 ${code}）`));
      this.pending.clear();
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let i;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message ?? "MCP 调用失败"), { mcp: msg.error }));
      else p.resolve(msg.result);
    }
  }

  request(method, params) {
    const id = ++this.next;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  stop() {
    this.child.kill("SIGTERM");
  }
}

const structured = (result) => result?.structuredContent ?? {};

function reachable(port) {
  return new Promise((done) => {
    const socket = connect({ host: HOST, port });
    const finish = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(800, () => finish(false));
    socket.on("connect", () => finish(true));
    socket.on("error", () => finish(false));
  });
}

/** 存好几个连接供预览用：样例 SQLite 一定有；两个临时测试容器开着才加 */
async function seed(mcp) {
  const sample = join(workspaceRoot, "data", "sample.db");
  createSampleDb(sample);
  const save = async (input) => {
    const out = structured(await mcp.request("tools/call", { name: "db_save_connection", arguments: input }));
    if (!out.connection) throw new Error(`预置连接失败：${JSON.stringify(out)}`);
    return out.connection;
  };
  const sqlite = await save({ name: "样例订单库", type: "sqlite", path: sample });
  const connections = [sqlite];
  if (await reachable(55432)) {
    connections.push(await save({ name: "测试 PostgreSQL", type: "postgres", host: HOST, port: 55432, user: "test", password: "dbconsole-test", databaseName: "testdb" }));
  }
  if (await reachable(53306)) {
    connections.push(await save({ name: "测试 MySQL", type: "mysql", host: HOST, port: 53306, user: "root", password: "dbconsole-test", databaseName: "testdb" }));
  }
  return { sqlite, connections };
}

/* ------------------------------------------------------------ 预览页面 -- */

function shellPage(initialWidget) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<title>数据库看板 · 本地预览</title>
<style>
  body { margin: 0; display: grid; grid-template-rows: auto 1fr; height: 100vh; font: 13px/1.5 system-ui, sans-serif; color: #222; background: #e9e9e9; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 8px 14px; background: #fff; border-bottom: 1px solid #ccc; }
  header strong { margin-right: 8px; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) 340px; min-height: 0; }
  #stage { display: flex; justify-content: center; align-items: flex-start; overflow: auto; padding: 16px; }
  #frame { height: calc(100vh - 100px); min-height: 560px; width: 720px; border: 1px solid #bbb; background: #fff; }
  aside { overflow: auto; padding: 12px 14px; background: #fff; border-left: 1px solid #ccc; }
  aside h2 { font-size: 13px; margin: 12px 0 6px; }
  #log { margin: 0; padding-left: 18px; font-size: 12px; }
  #log time { color: #888; margin-right: 6px; }
  #widget { margin: 0; font: 11px/1.5 ui-monospace, monospace; white-space: pre-wrap; word-break: break-all; }
  button, select { font: inherit; }
</style>
</head>
<body>
<header>
  <strong>数据库看板 · 本地预览</strong>
  <label>主题 <select id="theme"><option value="light">浅色</option><option value="dark">深色</option></select></label>
  <label>宽度 <select id="width"><option value="360">360</option><option value="400">400</option><option value="720">720</option><option value="fill">铺满</option></select></label>
  <label><input type="checkbox" id="vars"> 宿主传主题变量</label>
  <label><input type="checkbox" id="cap-state"> 记住位置</label>
  <label><input type="checkbox" id="cap-ctx"> 同步给模型</label>
  <label><input type="checkbox" id="cap-msg"> 回传对话</label>
  <button id="agent">模拟 Agent 发来写操作</button>
  <button id="reopen">重新打开面板</button>
</header>
<main>
  <div id="stage"><iframe id="frame" title="数据库看板面板"></iframe></div>
  <aside>
    <h2>面板保存的位置</h2>
    <pre id="widget"></pre>
    <h2>宿主收到的消息</h2>
    <ol id="log"></ol>
  </aside>
</main>
<script src="/dev-host.js"></script>
<script>
  var q = new URLSearchParams(location.search);
  var $ = function (id) { return document.getElementById(id); };
  var widget = ${JSON.stringify(initialWidget)};
  var host = null;
  var capsOff = q.get("nocaps") === "1";
  $("theme").value = q.get("theme") || "light";
  $("width").value = q.get("width") || "720";
  $("vars").checked = q.get("vars") === "1";
  $("cap-state").checked = !capsOff;
  $("cap-ctx").checked = !capsOff;
  $("cap-msg").checked = !capsOff;
  if (q.get("state")) { try { widget = JSON.parse(q.get("state")); } catch (e) { console.warn("state 参数不是合法 JSON"); } }

  function render() {
    $("widget").textContent = JSON.stringify(widget, null, 2);
    $("log").innerHTML = host.state.log.map(function (l) {
      return "<li><time>" + l.at + "</time><b>" + l.kind + "</b> " + String(l.text).replace(/[&<>]/g, function (c) { return c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"; }) + "</li>";
    }).join("");
  }

  function openPanel() {
    var frame = $("frame");
    host = window.__devHost({
      theme: $("theme").value,
      vars: $("vars").checked,
      caps: { widgetState: $("cap-state").checked, updateModelContext: $("cap-ctx").checked, message: $("cap-msg").checked },
      widgetState: widget,
      send: function (msg) { if (frame.contentWindow) frame.contentWindow.postMessage(msg, "*"); },
      onWidget: function (w) { widget = w; render(); },
      onLog: render,
    });
    frame.style.width = $("width").value === "fill" ? "100%" : $("width").value + "px";
    frame.style.height = $("width").value === "fill" ? "calc(100vh - 96px)" : "calc(100vh - 100px)";
    frame.src = "/panel.html";
    render();
  }

  window.addEventListener("message", function (e) { if (e.source === $("frame").contentWindow) host.receive(e.data); });
  $("theme").onchange = function () { if ($("vars").checked) openPanel(); else host.setTheme($("theme").value); };
  $("width").onchange = function () { var frame = $("frame"); frame.style.width = $("width").value === "fill" ? "100%" : $("width").value + "px"; };
  $("vars").onchange = openPanel;
  $("cap-state").onchange = openPanel;
  $("cap-ctx").onchange = openPanel;
  $("cap-msg").onchange = openPanel;
  $("reopen").onclick = openPanel;
  $("agent").onclick = function () {
    fetch("/agent-write", { method: "POST", body: JSON.stringify({ sql: "UPDATE products SET price = price WHERE id = 1" }) })
      .then(function (r) { return r.json(); })
      .then(function (out) { console.log("Agent 写操作已提交", out); })
      .catch(function (e) { console.error(e); });
  };
  openPanel();
</script>
</body>
</html>`;
}

/** 面板直接铺满页面：宿主逻辑注入在同一个页面里 */
function auditPage(url) {
  const init = {
    theme: url.searchParams.get("theme") || "light",
    vars: url.searchParams.get("vars") === "1",
    caps: url.searchParams.get("nocaps") === "1" ? { widgetState: false, updateModelContext: false, message: false } : {},
    widget: defaultWidget(),
  };
  // ?state=<JSON>：面板打开时所在的界面
  if (url.searchParams.get("state")) {
    try {
      init.widget = JSON.parse(url.searchParams.get("state"));
    } catch {
      console.warn("state 参数不是合法 JSON");
    }
  }
  // ?act=new-connection 或 new-connection:postgres：连接表单要点一下才打开，这里替审查工具点
  const act = url.searchParams.get("act") || "";
  const inject = `<script src="/dev-host.js"></script>
<script>
(function () {
  var init = ${JSON.stringify(init)};
  if (${JSON.stringify(act)}.startsWith("new-connection")) {
    var want = ${JSON.stringify(act)}.split(":")[1] || "";
    new MutationObserver(function () {
      var form = document.querySelector("form");
      if (!form) {
        var open = document.querySelector(".topbar .btn, .state .btn");
        if (open) open.click();
      } else if (want) {
        var options = [...document.querySelectorAll(".seg__opt")];
        var pick = options.find(function (o) { return o.textContent.trim().toLowerCase().startsWith(want); });
        if (pick) pick.click();
        want = "";
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  var real = window.postMessage.bind(window);
  var host = (window.__host = window.__devHost({
    theme: init.theme, vars: init.vars, caps: init.caps, widgetState: init.widget,
    send: function (msg) { real(msg, "*"); },
  }));
  // 面板发给"宿主"的请求在这里被拦下来直接交给宿主：不加这一步，请求会回环到面板自己身上
  window.postMessage = function (msg, target, transfer) {
    if (msg && msg.jsonrpc === "2.0" && msg.method && msg.id !== undefined) { host.receive(msg); return; }
    real(msg, target, transfer);
  };
  window.addEventListener("message", function (e) { if (e.source === window) host.receive(e.data); });
})();
</script>`;
  const html = panelHtml();
  const at = html.indexOf("<script>");
  if (at < 0) throw new Error("构建出来的 panel.html 里没找到脚本标签");
  return html.slice(0, at) + inject + html.slice(at);
}

/* ------------------------------------------------------------ 启动 -- */

const mcp = new McpClient();
let seeded = { sqlite: { id: "" }, connections: [] };
const defaultWidget = () => ({ v: 1, conn: seeded.sqlite.id, database: null, schema: null, view: "dashboard", table: null, tab: "data", sql: "" });

function readBody(req) {
  return new Promise((done, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (data += c));
    req.on("end", () => done(data));
    req.on("error", reject);
  });
}

const send = (res, status, type, body) => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  try {
    if (url.pathname === "/rpc" && req.method === "POST") {
      const { method, params } = JSON.parse((await readBody(req)) || "{}");
      try {
        send(res, 200, "application/json", JSON.stringify({ result: await mcp.request(method, params) }));
      } catch (e) {
        send(res, 200, "application/json", JSON.stringify({ error: e.mcp ?? { code: -32603, message: e.message } }));
      }
      return;
    }
    if (url.pathname === "/agent-write" && req.method === "POST") {
      // 对话里的 Agent 调 db_execute：服务端排进待确认，面板轮询到之后弹出横幅
      const body = JSON.parse((await readBody(req)) || "{}");
      if (typeof body.sql !== "string" || !body.sql.trim()) {
        send(res, 400, "application/json", JSON.stringify({ error: "请求体里要带上 { \"sql\": \"..\" }" }));
        return;
      }
      const out = await mcp.request("tools/call", { name: "db_execute", arguments: { connection: seeded.sqlite.id, sql: body.sql } });
      send(res, 200, "application/json", JSON.stringify(out.structuredContent ?? out));
      return;
    }
    if (url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", shellPage(defaultWidget()));
    if (url.pathname === "/panel.html") return send(res, 200, "text/html; charset=utf-8", panelHtml());
    if (url.pathname === "/audit.html") return send(res, 200, "text/html; charset=utf-8", auditPage(url));
    if (url.pathname === "/dev-host.js") return send(res, 200, "text/javascript; charset=utf-8", hostJs);
    if (url.pathname === "/seed") return send(res, 200, "application/json", JSON.stringify(seeded));
    send(res, 404, "text/plain; charset=utf-8", "没有这个页面");
  } catch (e) {
    send(res, 500, "text/plain; charset=utf-8", String(e?.stack ?? e));
  }
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  mcp.stop();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await mcp.request("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "db-console-dev-harness", version: "0.0.0" },
});
mcp.notify("notifications/initialized", {});
seeded = await seed(mcp);

server.listen(PORT, HOST, () => {
  console.log(`数据库看板预览：http://${HOST}:${PORT}/`);
  console.log(`  审查用（面板铺满）：http://${HOST}:${PORT}/audit.html?theme=light`);
  console.log(`  已预置 ${seeded.connections.length} 个连接；数据目录 ${dataDir}（退出时删除）`);
  console.log("  按 Ctrl+C 退出");
});
