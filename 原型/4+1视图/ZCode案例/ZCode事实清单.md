# ZCode 事实清单

七张图里带名字的图形、分组框和连线都在这里登记，结论只有两种：事实、推测。图上的灰色虚线（框和线）只出现在“推测”行里；顺序图里的返回消息按 UML 画成黑色虚线，不属于推测。

子系统的划分、功能域的划分、部署区域的划分是本案例的归纳，不是智谱的官方划分；归纳用到的功能和模块逐条登记为事实，分组框本身也登记为事实并注明是归纳。分区、标题、图例、角标、生命线属于版式，不登记。

连线都绑定在两端的元素上，拖动元素时线会跟着走；顺序图的消息落在生命线上，活动图里有一条汇入线接在另一条线的拐角上。

## 依据怎么看

| 代号 | 是什么 | 怎么取到的 |
|---|---|---|
| 本机① | 应用包 | `/Applications/ZCode.app` 4.2.0 的 `Info.plist`、`Contents/Resources/` 目录、`app.asar` 的文件清单和 `package.json`、`glm/.node-bundle-meta.json` |
| 本机② | 捆绑配置 | 应用包内 `config/provider/zcode-builtin.json`、`config/default.json` |
| 本机③ | 用户目录 | `~/.zcode/` 下的文件名和配置的键名；没有读取凭据、对话内容 |
| 本机④ | 运行日志 | `~/.zcode/cli/log/zcode-2026-12-11` 至 `13.jsonl` 的 `module`、`event` 两个字段的取值 |
| 本机⑤ | 插件缓存 | `~/.zcode/cli/plugins/cache/` 里已安装插件的目录和清单 |
| 指南 | zcode-guide 0.3.0 | 本机已安装的官方指南插件 |
| 文档 | 官方公开文档 | `https://zcode.z.ai/cn/docs/<页名>`，2026-12-13 读取 |

复核日期：2026 年 12 月 13 日。产品升级后，标“本机”的依据要重新核对。

## 00 总览

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 各视图包含的模型，必选或可选 | `v-logic-m0` 至 `v-logic-m4`、`v-dev-m0`、`v-dev-m1`、`v-run-m0` 至 `v-run-m2`、`v-deploy-m0`、`v-deploy-m1`、`v-usecase-m0`、`v-usecase-m1` | 事实 | 华为文档各视图概述页，见规范 01-依据与溯源 第 3 节 |
| 用例视图驱动和验证其他四个视图 | `a-l360`、`a-r360`、`a-l600`、`a-r600` | 事实 | 同上，什么是4+1视图 |
| 开发视图依托逻辑视图 | `a-ld` | 事实 | 同上，代码模型 |
| 顺序图的元素引用自上下文模型和逻辑模型 | `a-lr` | 事实 | 同上，运行模型（顺序图） |
| 交付、部署模型依托构建模型 | `a-dd` | 事实 | 同上，构建模型、交付模型、部署模型 |
| 运行视图描述各可执行交付件在运行期的交互 | `a-dr` | 事实 | 同上，运行视图概述 |
| 四张分图的要点摘录 | `v-logic-k-b`、`v-run-k-b`、`v-usecase-k-b` | 事实 | 汇总自各分图，明细见下面对应的节 |
| 仓库边界和构建工具链是从产物路径推断的 | `v-dev-k-b` | 推测 | 见 04 开发视图 |
| 云端内部结构是推测 | `v-deploy-k-b` | 推测 | 见 05 部署视图 |

## 01 用例视图

### 上下文模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 系统 ZCode | `sys` | 事实 | 文档 agents |
| 开发者，通过桌面工作区使用系统 | `act0`、`pif0` | 事实 | 文档 agents |
| 手机用户（Remote Control），通过远程控制网页 | `act1`、`pif1` | 事实 | 文档 remote-control |
| 微信 / 飞书用户，通过 Bot Channel | `act2`、`pif2` | 事实 | 文档 bot-channel |
| 插件开发者，通过插件目录与市场 | `act3`、`pif3` | 事实 | 文档 plugin |
| 智谱模型服务，接口是模型 API | `ext0`、`rif0` | 事实 | 本机②；文档 configuration |
| 插件市场源，接口是 marketplace.json | `ext1`、`rif1` | 事实 | 文档 plugin；本机①里有官方市场的 marketplace.json 地址 |
| MCP 服务器，接口是 MCP 协议 | `ext2`、`rif2` | 事实 | 文档 mcp-services；本机①里依赖 `@modelcontextprotocol/client` |
| 远程主机，接口是 SSH 连接 | `ext3`、`rif3` | 事实 | 文档 remote-development；本机①里依赖 `ssh2` |
| 本机环境，接口是文件、终端、浏览器 | `ext4`、`rif4` | 事实 | 文档 agents |
| 第三方模型服务（可选），接口是模型 API | `ext5`、`rif5` | 事实 | 本机②里列了 DeepSeek、Kimi、MiniMax 等供应商的接入地址；文档 configuration |
| ZCode CDN，接口是资源下载 | `ext6`、`rif6` | 事实 | 本机①里有 `cdn-zcode.z.ai` 下的应用更新、预置工具、官方插件资源地址；文档 remote-development |
| 角色、接口、系统、外部系统之间用短线相连，每条线绑定两端 | `act0-l-b` 至 `act3-l-b`、`pif0-l-b` 至 `pif3-l-b`、`rif0-l-b` 至 `rif6-l-b`、`ext0-l-b` 至 `ext6-l-b` | 事实 | 画法来自华为文档上下文模型页 |

### 用例模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 对话式编写与修改代码 | `uc0` | 事实 | 文档 agents |
| 计划模式与目标模式 | `uc1` | 事实 | 文档 safety-confirm、goal |
| 安装并使用插件与技能 | `uc2` | 事实 | 文档 plugin、skill |
| 接入并调用 MCP 工具 | `uc3` | 事实 | 文档 mcp-services |
| 多智能体协作与工作流 | `uc4` | 事实 | 文档 subagents、workflow |
| 危险操作前确认 | `uc5` | 事实 | 文档 safety-confirm |
| 生成文档与演示 | `uc6` | 事实 | 本机①里内置 documents、pdf、presentations、spreadsheets 四个插件 |
| 定时任务与闲时任务 | `uc7` | 事实 | 文档 agents 的导航栏列有这两项；当前会话的工具列表里有对应的定时、闲时任务工具 |
| 远程跟进与远程开发 | `uc8` | 事实 | 文档 remote-control、remote-development |
| 微信 / 飞书交办任务 | `uc9` | 事实 | 文档 bot-channel |
| 四个参与者，名字与上下文模型逐字相同 | `ua-dev`、`ua-pd`、`ua-remote`、`ua-im` | 事实 | 引用自上下文模型 |
| 用例图的系统边界 ZCode | `uc-bound` | 事实 | 画法来自华为文档用例模型页的 Boundary 元素 |
| 开发者使用除“微信 / 飞书交办任务”外的九个用例 | `ul0-b` 至 `ul8-b` | 事实 | 文档 agents 等；参与者归属按文档描述的操作者判断 |
| 插件开发者使用“安装并使用插件与技能”“接入并调用 MCP 工具” | `ul-pd-2-b`、`ul-pd-3-b` | 事实 | 文档 plugin |
| 手机用户使用“远程跟进与远程开发” | `ul-remote-b` | 事实 | 文档 remote-control |
| 微信 / 飞书用户使用“微信 / 飞书交办任务” | `ul-im-b` | 事实 | 文档 bot-channel |

## 02 用例视图 · 交互场景

生命线的名字逐字取自 01 上下文模型。三个场景的元素见下表。

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 场景一的四个参与者：开发者、ZCode、智谱模型服务、本机环境 | `s1-dev`、`s1-zc`、`s1-model`、`s1-env` | 事实 | 引用自上下文模型 |
| 提交需求 | `s1-m0` | 事实 | 文档 agents |
| 读取 AGENTS.md、技能描述、记忆索引 | `s1-m1` | 事实 | 文档 agents、skill、memory |
| 发起模型请求（三种协议之一） | `s1-m2`、`s1-m3` | 事实 | 文档 configuration、hooks |
| 必要时弹出权限确认，允许或拒绝 | `s1-m4`、`s1-m5` | 事实 | 文档 safety-confirm |
| 读写文件、执行命令，返回执行结果 | `s1-m6`、`s1-m7` | 事实 | 文档 agents |
| 携带结果再次请求（循环），直到最终回复 | `s1-m8`、`s1-m9` | 事实 | 文档 hooks：“一轮里每次调用工具都会再经过一遍 PreToolUse 和 PostToolUse” |
| 展示回复与文件变更 | `s1-m10` | 事实 | 文档 agents |
| 场景一约束：需登录或配置 API key，用量受套餐额度限制 | `s1-note-t` | 事实 | 文档 configuration |
| 场景二的四个参与者：开发者、ZCode、插件市场源、MCP 服务器 | `s2-dev`、`s2-zc`、`s2-mkt`、`s2-mcp` | 事实 | 引用自上下文模型 |
| 添加插件市场（GitHub、Git、网址、本地目录） | `s2-m0` | 事实 | 文档 plugin |
| 读取 marketplace.json，返回插件清单 | `s2-m1`、`s2-m2` | 事实 | 文档 plugin |
| 安装并启用插件，获取插件包，装入本机缓存 | `s2-m3`、`s2-m4`、`s2-m5` | 事实 | 文档 plugin；本机⑤的缓存路径 |
| 新会话里登记技能、命令、子智能体、钩子 | `s2-m6` | 事实 | 文档 plugin、hooks、subagents、mcp-services |
| 启动 stdio 进程或连接 HTTP / SSE，返回工具列表 | `s2-m7`、`s2-m8` | 事实 | 文档 mcp-services；本机④有 `mcp.server.connect.started` |
| 对话中调用插件工具 | `s2-m9` | 事实 | 文档 mcp-services |
| 场景二约束：插件可执行本地进程；更新在新会话生效，或发 /reload | `s2-note-t` | 事实 | 文档 plugin、mcp-services |
| 场景三的四个参与者：手机用户、远程控制网页、ZCode、远程主机 | `s3-phone`、`s3-web`、`s3-zc`、`s3-host` | 事实 | 引用自上下文模型；远程控制网页是上下文模型里系统提供的接口 |
| 扫码或打开链接，登录同一账号 | `s3-m0` | 事实 | 文档 remote-control |
| 继续对话或新建任务 | `s3-m2` | 事实 | 文档 remote-control |
| 在已接入设备上创建项目，返回结果 | `s3-m4`、`s3-m5` | 事实 | 文档 remote-control |
| 任务状态与结果返回；侧边抽屉查看文件、终端、审查 | `s3-m6`、`s3-m7` | 事实 | 文档 remote-control |
| 场景三约束：桌面端须保持运行；同一连接只保留一个手机控制端 | `s3-note-t` | 事实 | 文档 remote-control |
| 网页与桌面端之间“账号配对”“转发操作”两条路径 | `s3-m1`、`s3-m3` | 推测 | 文档 remote-control 只说明账号配对和功能，没有说明网页与桌面端之间是中继还是直连、主机名是什么 |

## 03 逻辑视图

### 逻辑模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 系统 ZCode 和四个子系统的划分：桌面交互、Agent 核心、扩展、模型接入 | `sys`、`ss1` 至 `ss4` | 事实 | 划分是本案例的归纳，依据是下面各行登记的组件功能；System、SubSystem 是华为文档逻辑模型页的元素 |
| 会话工作区与输入框 | `ss1-c0` | 事实 | 文档 agents |
| 计划模式与目标模式 | `ss1-c1` | 事实 | 文档 safety-confirm、goal |
| 侧边面板（MCP 应用） | `ss1-c2` | 事实 | 文档 plugin；本机④有 `mcp.ui.tool.call`、`mcp.ui.resource.read` |
| 辅助对话 | `ss1-c3` | 事实 | 文档 agents |
| Remote Control 与 Bot Channel | `ss1-c4` | 事实 | 文档 remote-control、bot-channel |
| 会话分叉与编辑历史 | `ss1-c5` | 事实 | 文档 agents |
| ZCode Agent（默认智能体） | `ss2-c0` | 事实 | 文档 agents |
| 工具调用（文件、命令、浏览器、电脑控制） | `ss2-c1` | 事实 | 文档 agents、hooks |
| 权限与安全确认 | `ss2-c2` | 事实 | 文档 safety-confirm |
| 子智能体（general-purpose、Explore） | `ss2-c3` | 事实 | 文档 subagents；本机④有 `core.subagent` |
| 动态工作流 | `ss2-c4` | 事实 | 文档 workflow |
| 上下文装配（AGENTS.md、记忆、技能） | `ss2-c5` | 事实 | 文档 agents、skill、memory；指南 |
| 插件管理与插件市场 | `ss3-c0` | 事实 | 文档 plugin |
| 技能（SKILL.md）、命令 | `ss3-c1`、`ss3-c2` | 事实 | 文档 skill、plugin；指南 |
| 钩子（Hooks） | `ss3-c3` | 事实 | 文档 hooks；指南 |
| MCP 客户端 | `ss3-c4` | 事实 | 文档 mcp-services；指南 |
| 自定义子智能体定义 | `ss3-c5` | 事实 | 文档 subagents；本机③有 `~/.zcode/cli/agents/` |
| 模型提供商配置、登录与 API key、Coding Plan 端点、三种协议适配、思考强度与模型切换 | `ss4-c0` 至 `ss4-c4` | 事实 | 文档 configuration、agents；本机②③ |
| 桌面交互下达指令并展示结果；Agent 核心加载技能、调用 MCP 工具、执行钩子；发起模型请求 | `a-ss1-ss2-176`、`a-ss2-ss3-190`、`a-ss2-ss4-176` | 事实 | 文档 agents、skill、hooks、mcp-services |

### 功能模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 根节点：ZCode 的六个功能域 | `fn-root` | 事实 | Function Domain 是华为文档功能模型页的元素；划分是本案例的归纳 |
| 编码与执行 | `fn-d0` | 事实 | 文档 agents、safety-confirm、goal |
| 智能体协作 | `fn-d1` | 事实 | 文档 subagents、workflow、agents |
| 扩展生态 | `fn-d2` | 事实 | 文档 plugin、skill、hooks、mcp-services |
| 内容与自动化 | `fn-d3` | 事实 | 文档 agents；本机①里内置文档和演示插件；本机⑤里有画板插件 excalidraw |
| 远程与协同 | `fn-d4` | 事实 | 文档 remote-development、remote-control、bot-channel |
| 治理与记忆 | `fn-d5` | 事实 | 文档 safety-confirm、memory、hooks |

### 领域模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 智能体、工作区（项目）、会话（任务）、目标（/goal）、技能、工具调用、插件、MCP 服务器、轮次 | `dm-agent`、`dm-ws`、`dm-sess`、`dm-goal`、`dm-skill`、`dm-call`、`dm-plug`、`dm-mcp`、`dm-turn` | 事实 | 文档 agents、goal、skill、hooks、plugin、mcp-services |
| 执行、发起、按需加载、调用工具；智能体一轮一轮执行 | `e-dm-agent-dm-sess-b`、`e-dm-agent-dm-call-b`、`e-dm-agent-dm-skill-b`、`e-dm-agent-dm-mcp-b`、`e-dm-agent-dm-turn-b` | 事实 | 文档 agents、skill、mcp-services、hooks |
| 打包：插件把技能、MCP 服务器、命令、钩子打包在一起 | `e-dm-plug-dm-skill-b`、`e-dm-plug-dm-mcp-b`、`dm-note` | 事实 | 文档 plugin |
| 包含：工具调用归属轮次 | `e-dm-call-dm-turn-b` | 事实 | 文档 hooks、goal |
| 智能体与工作区、目标、插件相关；会话与目标相关 | `e-dm-agent-dm-ws-b`、`e-dm-agent-dm-goal-b`、`e-dm-agent-dm-plug-b`、`e-dm-sess-dm-goal-b` | 事实 | 文档 agents、goal、plugin |

### 数据模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 项目记忆：`cli/memories/projects/<项目>/memory/`，MEMORY.md 索引加每条事实一个文件 | `de-mem` | 事实 | 文档 memory；本机③ |
| 配置：`cli/config.json`（`mcp.servers`、`plugins`、`hooks`）、`v2/provider_config.json` | `de-cfg` | 事实 | 文档 mcp-services、hooks、configuration；本机③ |
| 插件清单：`plugins/installed_plugins.json`、`plugins/known_marketplaces.json` | `de-plug` | 事实 | 本机③ |
| 运行日志：`cli/log/zcode-<日期>.jsonl`，记录钩子失败、待审核等事件 | `de-log` | 事实 | 文档 hooks；本机③④ |
| 所有权：cli 目录由 Agent 侧读写，v2 目录由桌面端读写 | `de-own` | 推测 | 文档只说明各自存什么，没有说明由谁读写；按目录位置和文件类型推断 |
| 会话与事件记录：`cli/db/db.sqlite` | `de-sess` | 推测 | 文件存在是事实（本机③），但表结构没有资料；按日志里的 `session.event.persistence` 事件推断它是会话库 |
| 任务索引：`v2/tasks-index.sqlite` | `de-task` | 推测 | 文件存在是事实（本机③），表结构没有资料；按文件名推断用途 |

### 技术模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| Electron 桌面壳 | `tc0-c0` | 事实 | 本机①：`app.asar` 的包名 `@zcode/desktop`，依赖 `electron-updater`，附有 Electron 的许可文件 |
| Node.js 运行时（Agent 核心与插件服务） | `tc0-c1` | 事实 | 本机①：`glm/node-runtime/`；`.node-bundle-meta.json` 写明运行时是 `electron-node` |
| SQLite（会话库、任务索引） | `tc0-c2` | 事实 | 本机③：两个 `.sqlite` 文件 |
| MCP：stdio、HTTP、SSE | `tc1-c0` | 事实 | 文档 mcp-services |
| SSH（内置客户端） | `tc1-c1` | 事实 | 文档 remote-development；本机①里依赖 `ssh2` |
| 模型接口：Messages、Chat Completions 等 | `tc1-c2` | 事实 | 文档 configuration；本机② |
| 内置浏览器、电脑控制 | `tc2-c0` | 事实 | 文档 agents；本机①里内置 browser-use、computer-use 插件，另有 Chrome 扩展和 Computer Use 助手 App |
| Jupyter、Python（笔记本插件） | `tc2-c1` | 事实 | 本机⑤里已安装 jupyter-notebook 0.2.1；本机③里有 `zcode-python` |
| 搜索与文档工具：ripgrep、pandoc、LibreOffice 等 | `tc2-c2` | 事实 | 本机①的 `tools/` 里有 ripgrep；本机③的预置工具里有 pandoc、LibreOffice、poppler、qpdf |
| 三个技术分组：桌面与运行时、协议与接口、能力与工具 | `tc0` 至 `tc2` | 事实 | 分组是本案例的归纳；成员逐条登记在上面的行里 |
| “推测项”分组 | `tc3` | 推测 | 以下三项都没有公开资料 |
| Agent 核心的实现语言与框架 | `tc3-c0` | 推测 | 只看到打包后的 `zcode.cjs`，源码语言和框架没有资料 |
| 远程控制网页与桌面端之间的中继 | `tc3-c1` | 推测 | 文档 remote-control 没有说明 |
| 浏览器控制所用的调试协议 | `tc3-c2` | 推测 | 文档 agents 只说有内置浏览器；本机①里依赖 `playwright-core`，据此推断 |

## 04 开发视图

### 代码模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| `app.asar` 的 `out/` 下有 main、preload、renderer、host、extension-host、scheduler、plugin-sandbox | `c0` | 事实 | 本机① |
| `glm/zcode.cjs`：打包后的 Agent 核心 | `c1` | 事实 | 本机① |
| `glm/node-runtime/`、`tools/`、`preinstalled-tools/` | `c3` | 事实 | 本机① |
| `config/default.json`、`config/provider/zcode-builtin.json` | `c4` | 事实 | 本机①② |
| `glm/packages/<插件>/` 下有清单、技能、命令、钩子、`dist` | `c2` | 事实 | 本机① |
| `chrome-extension/`、`cua-helper/` | `c5` | 事实 | 本机① |
| 引用的四个逻辑元素 | `l0`、`l1`、`l2`、`l3` | 事实 | 引用自 03 逻辑模型 |
| 四个分组框：代码元素、引用的逻辑元素、引用的代码元素、构建结果 | `cm-art`、`cm-log`、`bm-ref`、`bm-out` | 事实 | 分组对应华为文档里的 Dir、Exec Trgt 等元素；成员逐条登记在上面的行里 |
| 代码元素到逻辑元素的对应（Manifest，灰色实线加空心箭头） | `cm-mf0` 至 `cm-mf3` | 事实 | 对应关系按目录内容判断：`out/` 是桌面壳各模块，`zcode.cjs` 是 Agent 核心，插件包属于扩展子系统，供应商配置属于模型接入 |
| “源码仓与目录”分组 | `cm-src` | 推测 | 源码仓没有公开，只有打包元数据里的路径 |
| 桌面壳源码 | `s0` | 推测 | 仓库名没有资料；只确认产物在 `app.asar` 的 `out/` 下 |
| Agent 核心源码包 | `s1` | 推测 | 路径 `apps/zcode-cli/packages/cli/dist/zcode.cjs` 来自打包元数据；包名集合取自日志模块名里的 bootstrap、core、adapters 和捆绑的 bundled-skills |
| 共享包 `@zcode/*` | `s2` | 推测 | 名单来自 `app.asar` 的 `package.json` 依赖项；它们是不是独立的源码包没有资料 |
| 各插件目录 | `s3` | 推测 | 目录结构是按已安装插件的实测结构画的，源码阶段是否一致没有资料 |
| 源码到代码元素的对应 | `cm-ab0`、`cm-ab1`、`cm-ab2` | 推测 | 源码一侧本身是推测，对应关系随之是推测 |

### 构建模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 引用的四个代码元素 | `r0`、`r1`、`r2`、`r3` | 事实 | 引用自代码模型 |
| ZCode 安装包（.dmg，内含 ZCode.app） | `b0` | 事实 | 本机①；官方文档下载页的文件名 `ZCode-4.2.0-mac-arm64.dmg` |
| `glm/zcode.cjs`：Agent 核心包，另有各平台远程部署包 | `b1` | 事实 | 本机①：桌面端按 `glm/<平台>/zcode.cjs` 准备远程部署包；文档 remote-development |
| 插件包：`dist/server.mjs`、`dist/ui` | `b2` | 事实 | 本机①⑤ |
| Computer Use 助手 App、Chrome 扩展 | `b3` | 事实 | 本机① |
| 内置运行时与工具（node-runtime、tools 里的 ripgrep 等） | `b4` | 事实 | 本机① |
| Build From：代码到构建结果（灰色实线加空心箭头） | `bm-bf0` 至 `bm-bf3` | 事实 | 对应关系按产物路径判断 |
| “构建环境与工具”分组 | `bm-env` | 推测 | 构建工具链、打包工具、各平台构建环境都没有公开资料 |
| 构建工具链（Build Tools） | `e0` | 推测 | 同上 |
| 构建环境与平台 | `e1` | 推测 | 只确认了 macOS arm64 这一种产物，其他平台未核实 |
| 打包工具（Package Tools） | `e2` | 推测 | 同上 |
| 构建环境参与构建安装包 | `bm-env-l` | 推测 | 按构建模型的通用做法画，没有资料 |

## 05 部署视图

### 交付模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| ZCode 4.2.0（Release） | `rel` | 事实 | 本机① |
| 安装包部署于开发者电脑 | `dl1` | 事实 | 本机① |
| ZCode.app：`app.asar`、运行时与插件包、config、tools | `dl1-a` | 事实 | 本机① |
| Computer Use 助手 App | `dl1-b` | 事实 | 本机①：`Resources/cua-helper/ZCode Computer Use.app` |
| Chrome 扩展（Manifest V3） | `dl1-c` | 事实 | 本机①：`Resources/chrome-extension/` 里有 `service-worker.js` |
| 内置搜索工具 bfs、ripgrep、ugrep | `dl1-d` | 事实 | 本机①：`Resources/tools/` |
| 不随安装包交付的两项（分组框）：插件包，清单、技能、命令、子智能体、钩子、MCP 服务端 | `dl2`、`dl2-a` | 事实 | 文档 plugin；本机⑤ |
| 预置工具：pandoc、LibreOffice、poppler、qpdf、Python | `dl2-b`、`dl-note` | 事实 | 本机③：`~/.zcode/preinstalled-tools/production/`；应用包里没有这些文件，由桌面端的预置工具模块按 CDN 地址准备（本机①） |
| 远程部署包：远端服务加 Agent 运行环境，无需预装 Node.js | `dl3`、`dl3-a` | 事实 | 文档 remote-development |
| 远端要求：Linux、macOS 12 及以上；不支持原生 Windows | `dl3-req` | 事实 | 文档 remote-development |

### 部署模型

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 开发者电脑节点上的 Agent 核心进程、桌面应用两个执行环境 | `agent`、`desktop` | 事实 | 本机①④：桌面壳模块在 `out/` 下；日志里有 `bootstrap.zcode_protocol` 和它的进程采样事件 |
| 模型接入：`open.bigmodel.cn`、`api.z.ai` | `n0` | 事实 | 本机②；文档 configuration。同一份配置里还有 `zcode.z.ai` 下的三个端点 |
| 账号与授权：`zchat.z.ai`（浏览器授权登录） | `n1` | 事实 | 文档 configuration |
| 插件市场源：GitHub、Git 仓库、marketplace.json 网址 | `n2` | 事实 | 文档 plugin；本机① |
| 用户手机（远程控制网页） | `n3` | 事实 | 文档 remote-control |
| 微信 / 飞书（Bot Channel） | `n4` | 事实 | 文档 bot-channel |
| 远程主机（SSH / WSL / Docker）上的远端服务和 Agent 运行环境 | `n5` | 事实 | 文档 remote-development |
| 通信路径：HTTPS 模型接口、浏览器授权登录、HTTPS / Git 获取插件、网页远程控制（账号配对）、微信长轮询和飞书 WebSocket、SSH（内置客户端，22 端口） | `pl0` 至 `pl5`、`pl0-l-b` 至 `pl5-l-b`、`pl0-r-b` 至 `pl5-r-b` | 事实 | 文档 configuration、plugin、remote-control、bot-channel、remote-development；本机② |
| 本机侧的其余进程与数据：MCP 服务进程、工具子进程、本地服务、浏览器、本地数据 | `dep-c0` 至 `dep-c4` | 事实 | 本机①③④；文档 mcp-services、plugin |
| 智谱云端服务、分发与协同、远程主机三个分组 | `zc`、`zd`、`zr` | 事实 | 分组是本案例的归纳；组成员逐条登记在上面的行里 |
| 推理集群 | `n0x` | 推测 | 模型接入点背后是什么集群，没有资料 |
| 推理集群挂在模型接入后面 | `n0x-l-b` | 推测 | 同上 |

## 06 运行视图

### 运行模型-顺序图

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 八条生命线：开发者、会话工作区与输入框、ZCode Agent、钩子、权限与安全确认、工具调用、MCP 服务器、智谱模型服务 | `p-seq-dev`、`p-seq-ws`、`p-seq-agent`、`p-seq-hook`、`p-seq-perm`、`p-seq-tool`、`p-seq-mcp`、`p-seq-model` | 事实 | 引用自 01 上下文模型和 03 逻辑模型，没有新建元素 |
| 提交需求（经会话工作区） | `p-seq-m0` | 事实 | 文档 agents |
| 发起模型请求，返回工具调用 | `p-seq-m1`、`p-seq-m2` | 事实 | 文档 hooks |
| PreToolUse 钩子：允许、询问或拒绝 | `p-seq-m3` | 事实 | 文档 hooks |
| 需要授权时触发 PermissionRequest；弹出“需要权限”，等待决定；允许或拒绝 | `p-seq-m4`、`p-seq-m5`、`p-seq-m6` | 事实 | 文档 hooks、safety-confirm |
| 执行工具（本机操作或 MCP 调用）；经 stdio 或 HTTP / SSE；返回工具结果 | `p-seq-m7`、`p-seq-m8`、`p-seq-m9` | 事实 | 文档 mcp-services；本机④ |
| PostToolUse / PostToolUseFailure | `p-seq-m10` | 事实 | 文档 hooks |
| 携带结果再次请求（循环） | `p-seq-m11` | 事实 | 文档 hooks |
| Stop 钩子：可要求继续一轮 | `p-seq-m12` | 事实 | 文档 hooks |
| 展示回复与文件变更 | `p-seq-m13` | 事实 | 文档 agents |

### 运行模型（进程维度）

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 桌面端（Electron 应用）：Electron 主进程、渲染进程（工作区界面） | `g-desk`、`g-desk-0`、`g-desk-1` | 事实 | 本机①：`out/main`、`out/preload`、`out/renderer` |
| Host 模块、调度器模块、扩展宿主与插件沙箱 | `g-desk-2`、`g-desk-3`、`g-desk-4` | 事实 | 本机①：`out/host`、`out/scheduler`、`out/extension-host`、`out/plugin-sandbox`。模块存在是事实；职责和进程边界没有资料，已写在图上 |
| Agent 核心进程 | `g-agent` | 事实 | 本机①④：独立的 `zcode.cjs`；日志里 `bootstrap.zcode_protocol` 模块 |
| 会话循环（每一轮）、工具执行器、MCP 连接池、子智能体（后台）、模型接入 | `g-agent-0` 至 `g-agent-4` | 事实 | 本机④：模块 `core.runtime`、`core.tool.executor`、`adapters.mcp.pool`、`core.subagent`、`adapters.model`；文档 subagents |
| MCP 服务进程、命令与脚本子进程 | `g-sub-0`、`g-sub-1` | 事实 | 本机④：`mcp.server.connect.started`、`tool.bash.process.started`；文档 mcp-services |
| 本地服务（Jupyter） | `g-sub-2` | 事实 | 本机⑤：jupyter-notebook 插件会启动 Jupyter Server |
| Computer Use 助手 | `g-sub-3` | 事实 | 本机① |
| 浏览器（内置、扩展） | `g-sub-4` | 事实 | 本机①；文档 agents |
| 本机协作进程分组框 | `g-sub` | 事实 | 分组是本案例的归纳；成员见上面三行 |
| 桌面端与 Agent 核心之间用内部协议通信 | `pr-a`、`pr-note` | 事实 | 本机④：`bootstrap.zcode_protocol`。消息格式没有资料，已写在图上 |
| Agent 核心启动并调用本机协作进程 | `pr-b` | 事实 | 本机④ |

### 运行模型-活动图

| 元素 | 图内编号 | 结论 | 依据 |
|---|---|---|---|
| 发起模型请求；有工具调用？ | `ac-a1`、`ac-d1` | 事实 | 文档 hooks |
| 没有工具调用：Stop 钩子，可要求继续一轮，然后结束 | `ac-stop`、`ac-stop-fin` | 事实 | 文档 hooks |
| 需要时确认权限；PreToolUse 钩子；执行工具；执行成功？ | `ac-a2`、`ac-a3`、`ac-a4`、`ac-d2` | 事实 | 文档 hooks、safety-confirm |
| 成功：PostToolUse 补充上下文；失败：PostToolUseFailure 补充诊断或重试约束 | `ac-ok`、`ac-fail` | 事实 | 文档 hooks |
| 成功和失败两条分支都回到下一轮模型请求 | `ac-ok-loop`、`ac-fail-loop` | 事实 | 文档 hooks：“一轮里每次调用工具都会再经过一遍 PreToolUse 和 PostToolUse” |
| 九条控制流：起点到请求、请求到判定、判定的两个去向、确认权限、钩子、执行、执行到判定、成功和失败 | `ac-ac-st-ac-a1`、`ac-ac-a1-ac-d1`、`ac-ac-d1-ac-a2`、`ac-ac-a2-ac-a3`、`ac-ac-a3-ac-a4`、`ac-ac-a4-ac-d2`、`ac-d1-stop`、`ac-d2-ok`、`ac-d2-fail` | 事实 | 文档 hooks、safety-confirm |
| 后台子智能体：主任务不等待，完成后结果自动返回主对话 | `ac-note` | 事实 | 文档 subagents |

## 没有查到的信息

以下信息在指南、官方公开文档和本机实测里都没有找到，图上按合理判断画成虚线，共 16 个推测框：

- Agent 核心的实现语言与框架。
- 远程控制网页与桌面端之间的中继方式。
- 浏览器控制所用的调试协议。
- 会话库和任务索引的表结构，以及两个数据目录分别由谁读写。
- 源码仓的名称和边界，共享包是不是独立的源码包。
- 构建工具链、打包工具、各平台的构建环境。
- 智谱云端模型接入点背后的推理集群。
- Host、调度器、扩展宿主、插件沙箱四个模块的职责和进程边界（模块存在是事实，职责未知，图上用文字注明）。

智谱云的内部架构、会话数据的存储格式、内部协议的消息格式，公开渠道都没有资料。
