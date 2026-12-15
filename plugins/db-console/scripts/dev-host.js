// 模拟宿主：实现面板会用到的 ui/* 请求，其余（工具调用、读资源）转给真实的 MCP 服务。
// 两种用法共用这一份逻辑：
//   外壳页：面板在 iframe 里，消息跨窗口传递；
//   审查页：面板直接铺满页面，面板发出的请求被拦下来直接交给这里（不然会回环到它自己身上）。
(function () {
  /** 宿主传给面板的主题变量，取 ZCode 浅色 / 深色两套的取值 */
  const VARS = {
    light: {
      "--color-background-primary": "#ffffff",
      "--color-background-secondary": "#f5f5f5",
      "--color-background-tertiary": "#ededed",
      "--color-background-ghost": "#e5e5e5",
      "--color-background-inverse": "#0a0a0a",
      "--color-text-primary": "#404040",
      "--color-text-secondary": "#737373",
      "--color-text-tertiary": "#a3a3a3",
      "--color-text-inverse": "#fafafa",
      "--color-border-primary": "rgba(10, 10, 10, 0.1)",
      "--color-border-secondary": "rgba(10, 10, 10, 0.2)",
    },
    dark: {
      "--color-background-primary": "#0a0a0a",
      "--color-background-secondary": "#171717",
      "--color-background-tertiary": "#262626",
      "--color-background-ghost": "#1f1f1f",
      "--color-background-inverse": "#fafafa",
      "--color-text-primary": "#ececec",
      "--color-text-secondary": "#a3a3a3",
      "--color-text-tertiary": "#737373",
      "--color-text-inverse": "#0a0a0a",
      "--color-border-primary": "rgba(255, 255, 255, 0.1)",
      "--color-border-secondary": "rgba(255, 255, 255, 0.2)",
    },
  };

  window.__devHost = function createHost(options) {
    const state = {
      widget: options.widgetState === undefined ? null : options.widgetState,
      theme: options.theme || "light",
      /** 模拟宿主把主题变量传给面板 */
      vars: Boolean(options.vars),
      caps: Object.assign({ widgetState: true, updateModelContext: true, message: true }, options.caps || {}),
      log: [],
    };

    const note = (kind, text) => {
      state.log.push({ at: new Date().toLocaleTimeString("zh-CN", { hour12: false }), kind, text });
      if (state.log.length > 60) state.log.shift();
      options.onLog?.();
    };

    const hostContext = () =>
      Object.assign(
        { theme: state.theme, locale: "zh-CN", displayMode: "fullscreen", availableDisplayModes: ["inline", "fullscreen"] },
        state.vars ? { styles: { variables: VARS[state.theme] } } : {},
        state.widget !== null ? { "zcode/widgetState": state.widget } : {},
      );

    const hostCapabilities = () =>
      Object.assign(
        { serverTools: {}, serverResources: {}, openLinks: {} },
        state.caps.widgetState ? { experimental: { "zcode/widgetState": {} } } : {},
        state.caps.updateModelContext ? { updateModelContext: { text: {} } } : {},
        state.caps.message ? { message: { text: {} } } : {},
      );

    async function proxy(method, params) {
      const res = await fetch("/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error?.message || "MCP 调用失败"), { mcp: body.error });
      return body.result;
    }

    async function handle(method, params) {
      switch (method) {
        case "ui/initialize":
          return {
            protocolVersion: params?.protocolVersion || "2026-01-26",
            hostInfo: { name: "db-console-dev-harness", version: "0.0.0" },
            hostCapabilities: hostCapabilities(),
            hostContext: hostContext(),
          };
        case "ping":
          return {};
        case "ui/set-widget-state":
          state.widget = params?.widgetState ?? null;
          options.onWidget?.(state.widget);
          return {};
        case "ui/message":
          note("message", "面板 → 对话：" + (params?.content || []).map((c) => c.text || "").join(""));
          return {};
        case "ui/update-model-context":
          note("model", "同步给模型：" + (params?.content || []).map((c) => c.text || "").join(" ").slice(0, 160));
          return {};
        case "ui/request-display-mode":
          note("display", "面板请求显示模式：" + params?.mode);
          return { mode: params?.mode || "fullscreen" };
        case "ui/open-link":
          note("link", "面板想打开：" + params?.url);
          return {};
        case "ui/download-file":
          return {};
        default:
          if (/^(tools|resources|prompts)\//.test(method)) return proxy(method, params);
          throw new Error("预览工具不认识的请求：" + method);
      }
    }

    async function receive(msg) {
      if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;
      if (msg.id === undefined || !msg.method) {
        options.onNotification?.(msg);
        return;
      }
      try {
        options.send({ jsonrpc: "2.0", id: msg.id, result: await handle(msg.method, msg.params) });
      } catch (error) {
        options.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String((error && error.message) || error), data: error && error.mcp } });
      }
    }

    return {
      state,
      receive,
      /** 宿主换主题时通知面板，和 ZCode 一样 */
      setTheme(theme) {
        state.theme = theme;
        options.send({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext() });
      },
      /** 宿主重新报一遍环境（比如窗口变宽） */
      touch() {
        options.send({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext() });
      },
    };
  };
})();
