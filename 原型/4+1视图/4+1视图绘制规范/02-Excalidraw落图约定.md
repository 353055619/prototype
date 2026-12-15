# Excalidraw 落图约定

主文档里的每个模型最后都要落成 Excalidraw 的图形。本文件规定三件事：各种笔画和 UML 元素怎么画；查不到的信息怎么标；用插件工具和直接写文件两种方式各要写什么。

全部做法都在 ZCode 案例的七张图上实测过，验证方法见第 10 节。实测环境：Excalidraw 插件 0.3.4，插件内嵌的 Excalidraw 是 0.18.1。

## 1. 一条总规则：一种笔画只表示一件事

读者看一眼线型就要知道它是什么意思，所以同一种笔画不能身兼两职。

| 笔画 | 含义 | 台账里登记为 |
|---|---|---|
| 实线框 | 有依据的元素 | 事实 |
| 灰色虚线框，右上角带“推测”角标 | 没有资料证实的元素 | 推测 |
| 黑色实线，实心箭头 | 关系、消息、控制流 | 按依据 |
| 黑色实线，没有箭头 | 关联、通信路径 | 按依据 |
| 灰色实线，空心箭头，旁边有文字 | Manifest、Build From 这类映射，以及“描述”“引用”关系 | 按依据 |
| 灰色虚线，空心箭头或没有箭头 | 没有资料证实的关系 | 推测 |
| 浅灰竖虚线 | 顺序图的生命线 | 版式，不登记 |
| 黑色虚线，空心箭头 | 顺序图的返回消息，UML 的规定画法 | 按依据 |

三点说明：

- 虚线只表示“没有资料证实”，框和线都一样。唯一的例外是顺序图的返回消息，它按 UML 画成黑色虚线，所以推测的线一律用灰色。有返回消息的图，图例必须写明“返回消息：黑色虚线是 UML 规定画法，不表示推测”。
- 线是实是虚只说有没有依据，颜色和箭头形状只区分关系的种类。
- 线宽：框 1，系统边界 2，连线 1.5。

## 2. UML 元素的近似画法

Excalidraw 只有矩形、椭圆、菱形、线和箭头。华为文档只对四个模型指定了图型（见 01-依据与溯源 第 4.15 节），其余模型按下面的表画。

| 华为文档里的元素 | 画法 | 要点 |
|---|---|---|
| System、Boundary（系统、系统边界） | 矩形，边框 2，名字写在左上角或者框内居中 | 上下文模型里放中间，左边一列提供接口，右边一列需要接口 |
| Actor、ExternalSystem、Node、Process、ExecEnv、Repo、Dir、Exec Trgt、Release 这类单个元素 | 矩形，框内文字居中，底色按归属（第 4 节） | 框高 40 到 60，文字 14 或 15 号 |
| SubSystem、Domain、Zone、进程组、Repo Grp 这类分组元素 | 分组框：矩形边框 1，左上角 14 或 15 号标题，成员画在里面 | 标题不小于 18 号的矩形是分区，不是分组框 |
| Interface（Provided Interface、Required Interface） | 白底矩形，里面写接口名，和角色、系统之间各连一条短线 | 上下文模型的规则是系统与角色的关系通过接口体现 |
| UseCase | 椭圆，淡黄底 | 文字两侧各留 44px |
| Decision | 菱形，出线旁写“是”“否” | 两条分支汇合处可以不用菱形，让一条线接到另一条线的拐角上 |
| Initial、Final | 18px 的实心圆；空心圆里加一个实心圆心 | |
| Action、Activity | 圆角矩形，`roundness` 写 `{"type": 3}` | |
| 生命线 | 顶部一个矩形，从底边中线引出竖直虚线，颜色 `#adb5bd` | 名字取自上下文模型或逻辑模型，见第 6 节 |
| 同步消息 | 黑色实线，实心箭头（`arrow`），文字在线的上方居中 | 两端落在生命线上 |
| 返回消息 | 黑色虚线，空心箭头（`barb`） | 图例必须说明 |
| Manifest、Build From | 灰色实线，空心箭头 | 方向按华为文档：Manifest 由代码元素指向逻辑元素，Build From 由构建元素指向代码元素 |
| CommunicationPath | 黑色实线，没有箭头，两端绑定；中间放一个白底小框写协议 | |
| Association、Usage、Dependency | 有方向的画实线加实心箭头，没有方向的画实线不加箭头 | 两端都绑定 |
| Composition、Aggregation | 用分组框表示：把部分画进整体的框里；或者用不带箭头的实线加文字标注 | Excalidraw 没有菱形箭头端 |
| 约束、备注 | 灰色 13 或 14 号文字；需要强调时用淡黄底的框 | |

## 3. 连线必须绑定，拖动时才会跟着走

线只是贴在框的边框上是不够的，拖动框时它会留在原地。绑定要两边都写：

- 箭头一端写 `startBinding` 或 `endBinding`，指向它连的框。
- 框在自己的 `boundElements` 里登记这条箭头，类型写 `arrow`。

只写箭头那一侧，Excalidraw 0.18.1 拖动框时不会带上它。对照实验的数字见第 10 节。

可以不绑定的只有三种线端：落在生命线上的消息端、接在另一条线拐角上的汇入线、图例里的样例。

绑定的写法：

```json
"startBinding": {"elementId": "a", "focus": 0, "gap": 1, "fixedPoint": [1, 0.5]}
```

`fixedPoint` 是线端在目标框上的相对位置，两个数都在 0 到 1 之间。`[1, 0.5]` 是右边中点，`[0, 0.5]` 是左边中点，`[0.5, 0]` 是上边中点，`[0.5, 1]` 是下边中点。线端的实际坐标要和它对上，也就是落在边框上。

框那一侧：

```json
"boundElements": [{"id": "a-label", "type": "text"}, {"id": "c", "type": "arrow"}]
```

没有箭头的连线用 `arrow` 类型，把两个箭头端都设成 `null`。`line` 类型保不住绑定。

## 4. 颜色、字号、版式

### 4.1 颜色按归属

| 颜色 | 色值 | 用在哪 |
|---|---|---|
| 蓝 | `#a5d8ff` | 桌面交互（界面、桌面进程） |
| 绿 | `#b2f2bb` | Agent 核心 |
| 黄 | `#ffec99` | 扩展体系（插件、技能、钩子） |
| 紫 | `#d0bfff` | 云端服务 |
| 橙 | `#ffd8a8` | 用户与外部参与者 |
| 灰 | `#e9ecef` | 其他外部系统 |
| 淡黄 | `#fff3bf` | 用例、备注 |
| 白 | `#ffffff` | 接口、推测框 |

| 用途 | 色值 |
|---|---|
| 文字、实线 | `#1e1e1e` |
| 推测的框和线、次要说明、分组框标题 | `#868e96` |
| 分区边框、关联线、生命线 | `#adb5bd` |
| 分区底色 | `#f8f9fa` |

颜色只做辅助。同一件事不能只靠颜色表达，黑白打印也要读得出来。每个系统可以换一套归属，但一套图里只用一套，图例里列出来。

### 4.2 字号

| 位置 | 字号 |
|---|---|
| 标题 | 28 |
| 分区标题 | 20 |
| 副标题、独立说明 | 16 |
| 框内文字、分组框标题 | 15；拥挤时 14 或 13 |
| 注释、图例 | 14 |
| 顺序图的消息文字、“推测”角标 | 13 |

所有文本都写 `fontFamily: 2`，这是 Excalidraw 的系统字体，Mac 上中文苹方、西文 Helvetica。不写会落到手写体，中文显示成手写小楷。

### 4.3 版式

- 左上角 `(40, 24)` 放标题，`(40, 66)` 放副标题。副标题统一写“华为现行版 4+1 视图 · 实线为有依据的事实，虚线为推测 · 每条依据见《案例名》事实清单.md”。
- 分区：边框 `#adb5bd`，底色 `#f8f9fa`，左上角 20 号标题，右上角 14 号灰色说明。标题写成“模型名（必选）”或“模型名（可选）”。分区内边距 16，分区之间留 20 到 40。
- 分组框内边距 12。元素之间至少留 20，走线的通道至少留 20。
- 画布宽度控制在 1760 以内，七张图里最宽的总览是 1739。
- 图例放左下角，两行。第一行是线型：固定的两条是“实线（框、线）：有依据的事实”“灰色虚线（框、线）：推测，未获资料证实”，后面接本图特有的连线。第二行是六种颜色。

各图在第一行要追加的连线：

| 图 | 追加的图例 |
|---|---|
| 交互场景、运行视图 | 同步消息；返回消息：黑色虚线是 UML 规定画法，不表示推测 |
| 开发视图 | Manifest / Build From |
| 部署视图 | 通信路径与协议 |
| 总览 | 描述关系 |

## 5. 查不到的信息怎么标

| 对象 | 画法 |
|---|---|
| 推测的元素 | 灰色虚线框，白底，右上角“推测”角标。角标 13 号灰字，编号是“框的编号-tag”。框里放不下角标时，放在框外右上角 |
| 推测的关系 | 灰色虚线箭头 |
| 推测的文字说明 | 文字里要有“推测”“推断”“未公开”“未核实”“未获”其中一个词 |
| 整组都是推测 | 分组框和成员都画虚线，都带角标 |

四条纪律：

- 不硬编。没有资料就画虚线，不把推测画成实线。
- 不删掉。推测也要画，因为架构图里缺一块比标一块推测更误导人。
- 每个推测都登记台账，写明推断的依据。
- 实线框和虚线框在同一张图里要一眼分得开，所以虚线框一律白底。

## 6. 名字要能对上

同一个东西在所有图里用同一个名字，这是华为文档各条引用规则的落点。

- 顺序图的生命线、用例图的参与者，名字和上下文模型或逻辑模型里的元素逐字相同。
- 代码模型里引用的逻辑元素、构建模型里引用的代码元素、部署模型里引用的构建结果，同样逐字相同。
- 括号里的补充说明可以省略。“ZCode Agent”对得上“ZCode Agent（默认智能体）”。
- 改了一个名字，所有引用它的图一起改。

## 7. 元素编号

- 只用字母、数字、下划线、连字符，最长 128 个字符。
- 一张图内唯一。删除后的编号不能再用。
- 后缀有固定用途：`-label` 是框内文字，`-tag` 是“推测”角标，`-t` 是分组框标题或连线旁的文字。
- 图例的元素一律以 `lg-` 开头，验收脚本对它们免检。
- 前缀按模型取，方便对照台账：

| 图 | 前缀举例 |
|---|---|
| 总览 | `v-` 视图框，`a-` 视图间的关系 |
| 用例视图 | `act` 角色，`pif` 提供的接口，`rif` 需要的接口，`ext` 外部系统，`sys` 系统，`uc` 用例，`ua` 用例图参与者，`ul` 使用关系 |
| 逻辑视图 | `ss` 子系统，`ss*-c*` 组件，`tc` 技术分组，`fn` 功能，`dm` 领域概念，`de` 数据实体 |
| 开发视图 | `c` 代码元素，`s` 源码，`l` 引用的逻辑元素，`cm-` 代码模型里的关系，`b` 构建结果，`r` 引用的代码元素，`bm-` 构建模型里的关系 |
| 部署视图 | `rel` 发布版本，`dl` 交付件，`n` 节点，`pl` 通信路径，`z` 部署区域 |
| 运行视图 | `p-seq-` 顺序图，`g-` 进程组，`ac-` 活动图 |

## 8. 用 Excalidraw 插件画

### 8.1 流程

1. `create_diagram` 建图，一次把元素写全。
2. `read_scene` 读当前版本号。侧栏在建图后会自动提交一次，版本号会变。
3. `apply_operations` 改图，带上版本号。
4. 再 `read_scene`。侧栏有时会再提交一次。
5. `export_diagram` 导出，覆盖已有文件要写 `overwrite: true`。
6. 清掉导出文件里已删除元素的记录：`python3 check_diagrams.py <案例目录> --purge`。
7. 跑验收脚本。

### 8.2 实测行为

| 现象 | 怎么应付 |
|---|---|
| 默认字体是手写体 | 每个文本、每个框内文字都写 `fontFamily: 2` |
| 默认线条带手绘抖动 | 图形和连线都写 `roughness: 0`；文本上的 `roughness` 不影响显示 |
| 建图和改图都不会把箭头登记到框上 | 建图后对每个被绑定的框再发一次 `update`，把箭头写进它的 `boundElements` |
| 侧栏不会自动把线吸到附近的框上 | 绑定要自己写 |
| 框内文字的位置由插件算：横向内缩 8，宽度减 16，纵向先按 25px 高度居中 | 单行文字把 `lineHeight` 写成 25 除以字号，正好居中；多行文字再发一次 `update`，把纵向位置改成“框的上沿加（框高减文字高）除以 2”，高度改成“行数乘字号乘 1.15” |
| 改图不能改元素类型和编号，报 `Updates cannot change element identity or type` | 要换类型只能删旧建新 |
| 删除是软删除，元素带着 `isDeleted: true` 留在文档里，每次导出都会写进文件 | 每次导出后带 `--purge` 跑验收脚本 |
| 删除后的编号不能再用，报 `Duplicate element` | 新元素换编号 |
| 版本号不对时改图、导出都会失败，报 `revision_conflict` | 重新 `read_scene` 再试；同一次重试沿用原来的 `operationId` |
| `read_scene` 只返回位置、尺寸、文字、绑定等少数字段，不返回 `boundElements`；返回内容有 24000 字符上限 | 框上登记了哪些箭头，要导出后看文件；元素多时按 `elementIds` 分批读 |
| `export_diagram` 只能导 `.excalidraw`，路径必须在当前工作区内 | PNG、SVG 在侧栏的导出面板里手动导 |
| 手工粘贴大段元素数据容易抄错一个字段 | 改完必须跑验收脚本，最好另存一份参考数据逐字段比对 |

### 8.3 元素写法

`create_diagram` 和 `apply_operations` 的 `add` 用同一种写法。带框内文字的元素写 `label`，插件会自动生成“编号-label”这个文本。

```json
[
  {"id": "a", "type": "rectangle", "x": 60, "y": 200, "width": 176, "height": 56,
   "backgroundColor": "#ffd8a8", "strokeWidth": 1, "roughness": 0,
   "label": {"text": "开发者", "fontFamily": 2, "fontSize": 15, "lineHeight": 1.66667}},
  {"id": "c", "type": "arrow", "x": 236, "y": 228, "width": 84, "height": 0,
   "points": [[0, 0], [84, 0]], "strokeWidth": 1.5, "roughness": 0,
   "startArrowhead": null, "endArrowhead": null,
   "startBinding": {"elementId": "a", "focus": 0, "gap": 1, "fixedPoint": [1, 0.5]},
   "endBinding": {"elementId": "b", "focus": 0, "gap": 1, "fixedPoint": [0, 0.5]}}
]
```

实心箭头写 `"endArrowhead": "arrow"`，空心写 `"barb"`，虚线加 `"strokeStyle": "dashed"`。

建图之后补上框那一侧的登记：

```json
[{"type": "update", "id": "a",
  "changes": {"boundElements": [{"id": "a-label", "type": "text"}, {"id": "c", "type": "arrow"}]}}]
```

## 9. 直接写 .excalidraw 文件

公司电脑上没有插件时，直接写文件。下面的模板用 Excalidraw 0.18.1 实际加载、拖动、渲染过。

### 9.1 文件结构

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "https://excalidraw.com",
  "elements": [],
  "appState": {"gridSize": null, "viewBackgroundColor": "#ffffff"},
  "files": {}
}
```

`elements` 的先后顺序就是图层顺序，后面的盖住前面的。

### 9.2 元素模板

每个元素都带这一组公共字段：

```json
"angle": 0, "fillStyle": "solid", "opacity": 100, "groupIds": [], "frameId": null,
"roundness": null, "seed": 1, "version": 1, "versionNonce": 1, "isDeleted": false,
"updated": 1, "link": null, "locked": false
```

带框内文字的矩形，以及它的文字：

```json
{"id": "a", "type": "rectangle", "x": 100, "y": 100, "width": 176, "height": 56,
 "strokeColor": "#1e1e1e", "backgroundColor": "#ffd8a8", "strokeWidth": 1, "strokeStyle": "solid",
 "roughness": 0,
 "boundElements": [{"id": "a-label", "type": "text"}, {"id": "c", "type": "arrow"}]}

{"id": "a-label", "type": "text", "x": 108, "y": 118.6, "width": 160, "height": 18.75,
 "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "strokeWidth": 1, "strokeStyle": "solid",
 "roughness": 1, "boundElements": [],
 "text": "开发者", "fontSize": 15, "fontFamily": 2, "textAlign": "center", "verticalAlign": "middle",
 "containerId": "a", "originalText": "开发者", "autoResize": true, "lineHeight": 1.25}
```

框内文字的位置这样算：横向内缩 8，宽度减 16；高度是行数乘字号乘 1.25；纵向位置是“框的上沿加（框高减文字高）除以 2”。

绑定两端的连线，没有箭头：

```json
{"id": "c", "type": "arrow", "x": 276, "y": 128, "width": 84, "height": 0,
 "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "strokeWidth": 1.5, "strokeStyle": "solid",
 "roughness": 0, "boundElements": [], "points": [[0, 0], [84, 0]],
 "startArrowhead": null, "endArrowhead": null,
 "startBinding": {"elementId": "a", "focus": 0, "gap": 1, "fixedPoint": [1, 0.5]},
 "endBinding": {"elementId": "b", "focus": 0, "gap": 1, "fixedPoint": [0, 0.5]},
 "elbowed": false, "lastCommittedPoint": null}
```

`x`、`y` 是连线两端坐标里最小的那个，`points` 是相对它的坐标。实心箭头把 `endArrowhead` 写成 `"arrow"`，空心写成 `"barb"`，虚线把 `strokeStyle` 写成 `"dashed"`。

推测框和它的角标：推测框就是把上面矩形的 `strokeStyle` 写成 `"dashed"`、`strokeColor` 写成 `"#868e96"`、`backgroundColor` 写成 `"#ffffff"`。角标是独立的文本，放在框外右上角：

```json
{"id": "g-tag", "type": "text", "x": 528, "y": 202, "width": 32, "height": 16,
 "strokeColor": "#868e96", "backgroundColor": "transparent", "strokeWidth": 1, "strokeStyle": "solid",
 "roughness": 0, "boundElements": [],
 "text": "推测", "fontSize": 13, "fontFamily": 2, "textAlign": "left", "verticalAlign": "middle",
 "containerId": null, "originalText": "推测", "autoResize": true, "lineHeight": 1.25}
```

生命线用 `line` 类型：`"type": "line"`，`strokeColor` 写 `"#adb5bd"`，`strokeStyle` 写 `"dashed"`，两个绑定和两个箭头端都写 `null`。

### 9.3 要点

- 文本的宽高要自己估。中文字宽等于字号；西文小写约 0.54 倍字号，大写约 0.7 倍，数字约 0.56 倍，空格约 0.28 倍。宽度取最宽一行再乘 1.1 加 14，Excalidraw 打开时会按实际字体重算。
- 框内文字和它的框要互相引用：框的 `boundElements` 里有文字，文字的 `containerId` 指向框。
- 绑定同样要两边都写，见第 3 节。
- 文件里不要留 `isDeleted: true` 的元素。

### 9.4 怎么打开

- ZCode 侧栏：让 AI 调用插件的 `open_diagram` 打开。
- 浏览器：打开 excalidraw.com，把文件拖进去。
- VS Code：装 Excalidraw 扩展后直接打开文件。

## 10. 这些约定是怎么验证的

| 约定 | 验证方法 | 结果 |
|---|---|---|
| 字体和抖动 | 读插件代码，再实际建图看导出文件；文本的抖动参数做过渲染对比 | 不写字体时是手写体，不写抖动参数时带手绘抖动；文本上的抖动参数渲染结果像素相同 |
| 虚线只表示推测 | 验收脚本逐条连线核对台账 | 七张图里所有灰色虚线都在台账的推测行里 |
| 绑定要两边都写 | 读 Excalidraw 0.18.1 的源码；再用它的拖动代码做对照实验 | 框没登记箭头时，拖动后跟过来的线是 0 条；登记后，七张图 104 个框、193 个线端全部跟过来 |
| 删除是软删除 | 删除元素后导出，看文件 | 记录还在，带 `isDeleted: true` |
| 编号不能复用、类型不能改 | 在侧栏实际操作 | 分别报 `Duplicate element` 和 `Updates cannot change element identity or type` |
| 侧栏不自动吸附 | 放 14 条线端离框 10 到 100px 的探针箭头 | 没有一条被自动绑定 |
| 直接写文件的模板 | 按第 9 节手写一个文件，用 Excalidraw 0.18.1 加载、拖动、渲染 | 10 个元素全部加载，拖动时线跟着走，显示正确 |
| 整套画风 | 七张图逐张渲染后放大检查，再跑验收脚本 | 全部通过，见 03-绘制流程与验收清单 |
