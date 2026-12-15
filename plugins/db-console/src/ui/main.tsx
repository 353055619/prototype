import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { EmptyResultSchema } from "@modelcontextprotocol/core";
import { PLUGIN_NAME, PLUGIN_VERSION } from "../shared/types.ts";
import { bindApp } from "./api.ts";
import { applyHostContext } from "./host.ts";
import { BootFailed, Panel } from "./Panel.tsx";
import { navFromSaved, store } from "./store.ts";

async function boot(): Promise<void> {
  const root = createRoot(document.getElementById("root")!);

  // 整个页面只有一个 App；处理器要在 connect 之前挂好，不然会漏掉最先到的消息
  const app = new App({ name: PLUGIN_NAME, version: PLUGIN_VERSION }, {}, { autoResize: false });
  bindApp(app);
  app.onhostcontextchanged = applyHostContext;

  try {
    await app.connect();
  } catch (e) {
    root.render(<BootFailed title="面板没有连上 ZCode" message={e instanceof Error ? e.message : String(e)} />);
    return;
  }

  const caps = app.getHostCapabilities();
  const ctx = app.getHostContext();
  store.configure(
    {
      widgetState: Boolean(caps?.experimental?.["zcode/widgetState"]),
      updateModelContext: Boolean(caps?.updateModelContext),
      message: Boolean(caps?.message),
    },
    navFromSaved(ctx?.["zcode/widgetState"]),
  );
  applyHostContext(ctx);

  // 面板位置存在宿主的会话状态里：关掉重开还在原处。宿主不支持时不存，也不报错。
  store.onPersist((saved) => {
    if (!store.get().features.widgetState) return;
    void app.request({ method: "ui/set-widget-state", params: { widgetState: saved } }, EmptyResultSchema).catch(() => {});
  });

  root.render(<Panel />);
}

void boot();
