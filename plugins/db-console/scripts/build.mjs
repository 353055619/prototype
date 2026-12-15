// 构建到 dist/：server.mjs 自包含（运行时不读 node_modules），
// 面板脚本内联进 panel.html。体积远低于宿主单次读资源的上限，不用分片。
// 加 --server-only 只构建服务端。
import { build } from "esbuild";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const MAX_PANEL_BYTES = 4 * 1024 * 1024 - 128 * 1024; // 宿主上限 4 MiB，留出余量

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "ui"), { recursive: true });
const serverOnly = process.argv.includes("--server-only");

const common = { bundle: true, legalComments: "none", logLevel: "warning", absWorkingDir: root };

const server = await build({
  ...common,
  metafile: true,
  entryPoints: [join(root, "src/server/main.ts")],
  outfile: join(dist, "server.mjs"),
  platform: "node",
  format: "esm",
  target: "node24",
  // pg 会在 try/catch 里 require 可选的原生模块，它不在安装范围内
  external: ["pg-native"],
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require=__createRequire(import.meta.url);',
  },
});

let html = "";
if (!serverOnly) {
  const panel = await build({
    ...common,
    metafile: true,
    entryPoints: [join(root, "src/ui/main.tsx")],
    jsx: "automatic",
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  // 内联脚本里不能出现 </script，否则 HTML 会在这里被截断
  const script = panel.outputFiles[0].text.replaceAll("</script", "<\\/script");
  html = (await readFile(join(root, "src/ui/panel.html"), "utf8")).replace("/*__SCRIPT__*/", () => script);
  if (Buffer.byteLength(html) > MAX_PANEL_BYTES) {
    throw new Error(`panel.html 有 ${Buffer.byteLength(html)} 字节，超过宿主单个界面资源的上限`);
  }
  await writeFile(join(dist, "ui", "panel.html"), html);
  await writeFile(join(dist, "THIRD_PARTY_NOTICES.txt"), await collectNotices([server.metafile, panel.metafile]));
}

const serverOut = Object.values(server.metafile.outputs).find((o) => o.entryPoint)?.bytes ?? 0;
await writeFile(
  join(dist, "build-info.json"),
  JSON.stringify(
    { name: "db-console", builtAt: new Date().toISOString(), serverBytes: serverOut, panelBytes: Buffer.byteLength(html) },
    null,
    2,
  ) + "\n",
);
console.log(`server.mjs ${(serverOut / 1024).toFixed(0)} KB${html ? `，ui/panel.html ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB` : ""}`);

/** 从打包清单里找出用到的第三方包，附上许可证原文 */
async function collectNotices(metafiles) {
  const packages = new Map();
  for (const meta of metafiles) {
    for (const input of Object.keys(meta.inputs)) {
      const pkg = await ownerPackage(dirname(resolve(root, input)));
      if (pkg) packages.set(`${pkg.name}@${pkg.version}`, pkg);
    }
  }
  const lines = ["db-console bundles the following third-party packages.", ""];
  if (!packages.size) throw new Error("没有收集到任何第三方包的许可证：收集逻辑坏了，不能不带声明就发出去");
  for (const key of [...packages.keys()].sort()) {
    const pkg = packages.get(key);
    lines.push("=".repeat(78), `${pkg.name} ${pkg.version} — ${pkg.license}`, `Homepage: ${pkg.homepage ?? "n/a"}`, "");
    lines.push(pkg.licenseText ? `${pkg.licenseText.trim()}\n` : "(license text not found in the package)\n");
  }
  return lines.join("\n");
}

/**
 * 向上找到拥有这个文件的包。npm 的布局是 node_modules/<包名>/，
 * pnpm 是 node_modules/.pnpm/<包名>@<版本>/node_modules/<包名>/，带作用域时再多一层 @scope/。
 */
async function ownerPackage(startDir) {
  let dir = startDir;
  let prev = null;
  for (;;) {
    const parent = dirname(dir);
    if (parent === dir) return null;
    if (basename(parent) === "node_modules") {
      // 走到的是 @scope 这一层：包目录是它下面刚才路过的那一层
      const pkgDir = basename(dir).startsWith("@") && prev ? join(dir, basename(prev)) : dir;
      return readPackage(pkgDir);
    }
    prev = dir;
    dir = parent;
  }
}

async function readPackage(dir) {
  try {
    const raw = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    if (!raw.name || !raw.version) return null;
    const license = typeof raw.license === "string"
      ? raw.license
      : Array.isArray(raw.licenses)
        ? raw.licenses.map((l) => l.type ?? l).join(", ")
        : "UNLICENSED";
    return { name: raw.name, version: raw.version, license, homepage: raw.homepage, licenseText: (await findLicense(dir)) ?? (await licenseFromReadme(dir)) };
  } catch {
    return null;
  }
}

/** 有的包不带 LICENSE 文件，把许可全文写在 README 的一节里（pg-types、pgpass 就是这样） */
async function licenseFromReadme(dir) {
  let text;
  try {
    text = await readFile(join(dir, "README.md"), "utf8");
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*licen[sc]e\b/i.test(l) || /^(the\s+)?mit\s+licen[sc]e\b/i.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  const body = lines.slice(start, end < 0 ? undefined : end).join("\n").trim();
  // 太短说明只是一句"MIT"，不算带上了许可全文
  return body.length > 200 ? body : null;
}

async function findLicense(dir) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  const name = names.find((n) => /^(licen[sc]e|copying|notice)(\.(md|txt))?$/i.test(n));
  if (!name) return null;
  try {
    return await readFile(join(dir, name), "utf8");
  } catch {
    return null;
  }
}
