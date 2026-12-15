import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { getApp } from "./api.ts";
import { store } from "./store.ts";

/** 宿主通过内联样式写在 html 上的变量。宿主后来不再给变量时要把它们撤掉，页面才能回到随主题切换的默认值。 */
let hostVars: string[] = [];

function systemTheme(): "light" | "dark" {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** 把宿主给的主题、字体、颜色变量落到页面上。 */
export function applyHostContext(ctx: McpUiHostContext | undefined): void {
  const theme = ctx?.theme === "dark" || ctx?.theme === "light" ? ctx.theme : systemTheme();
  applyDocumentTheme(theme);
  store.setTheme(theme);

  const vars = ctx?.styles?.variables;
  if (vars && Object.keys(vars).length) {
    applyHostStyleVariables(vars);
    hostVars = Object.keys(vars);
  } else if (hostVars.length) {
    for (const name of hostVars) document.documentElement.style.removeProperty(name);
    hostVars = [];
  }
  if (ctx?.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

/** 把面板里正在看的内容告诉对话：下一轮模型就知道"这张表"是哪张。宿主不支持时什么都不做。 */
export function notifyModel(text: string): void {
  const app = getApp();
  if (!app || !store.get().features.updateModelContext) return;
  app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
}

/**
 * 处理完 Agent 发来的写操作后，把结果送回对话，Agent 不必反复查询。
 * 以用户身份发出一条消息，所以只在用户点了确认或拒绝之后调用。
 */
export async function tellConversation(text: string): Promise<boolean> {
  const app = getApp();
  if (!app || !store.get().features.message) return false;
  const res = await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
  return !res.isError;
}
