#!/usr/bin/env python3
"""4+1 视图案例验收脚本。

检查案例目录里的七张 .excalidraw 图，并和《<案例>事实清单.md》对照。
用法：python3 check_diagrams.py [案例目录] [--purge]
      不给目录时用脚本所在的上一级目录。
      --purge 先清掉“已删除元素”的记录再检查。Excalidraw 插件删除元素后，记录仍会
      随每次导出写进文件，所以每次导出后都要带 --purge 跑一遍。

脚本依赖规范里约定的几条固定画法（见 02-Excalidraw落图约定）：
- 图例元素的编号以 lg- 开头；推测角标的编号是 <框的编号>-tag，文字是“推测”。
- 连线的两端都要绑定到元素上；不绑定的只能是落在生命线上、或接在另一条连线上。
  绑定要两边都写：箭头有 startBinding / endBinding，框的 boundElements 里也登记这个箭头。
- 分区标题不小于 18 号字；标题更小、里面装着图形的矩形是分组框。带名字的图形、分组框、
  连线都要登记在台账里；分区、只装文字的框、图例、角标、生命线属于版式，不登记。
- 参与者统一用橙色 #ffd8a8；生命线是从标题框底部中线引出的竖直虚线。
- 台账按图分节，节标题以图的序号开头（如“## 03 逻辑视图”）；“图内编号”一格用反引号
  写元素编号，连续的一组可以写成“`a0` 至 `a9`”；“结论”一格是“事实”或“推测”。
  元素编号只在一张图内唯一。

退出码：全部通过是 0，有任何不通过是 1。
"""
import json
import math
import re
import sys
from pathlib import Path

FILES = ["00-总览", "01-用例视图", "02-用例视图-交互场景", "03-逻辑视图", "04-开发视图",
         "05-部署视图", "06-运行视图"]
REQUIRED_TITLES = {  # 华为规定必选的模型，每个都要有分区标题；交互场景属于用例模型
    "01-用例视图": ["上下文模型（必选）", "用例模型（必选）"],
    "02-用例视图-交互场景": ["交互场景"],
    "03-逻辑视图": ["逻辑模型（必选）", "技术模型（必选）"],
    "04-开发视图": ["代码模型（必选）", "构建模型（必选）"],
    "05-部署视图": ["交付模型（必选）", "部署模型（必选）"],
    "06-运行视图": ["运行模型-顺序图（必选）"],
}
CHECKS = {  # 和 03-绘制流程与验收清单 里的验收清单一一对应
    "A1": "文件齐全、能打开",
    "A2": "字体统一为 Mac 系统字体",
    "A3": "虚线、角标、台账三方一致",
    "A4": "必选模型都有分区",
    "A5": "生命线和参与者的名字有出处",
    "A6": "连线都接上了",
    "A7": "同层图形不重叠",
    "A8": "文字放得下",
    "A9": "标题、图例齐全，文件干净",
}
ALL_SEC = {f[:2] for f in FILES}   # 图的序号
FONT = 2                      # Mac 系统字体
ACTOR_FILL = "#ffd8a8"
INK = "#1e1e1e"
GREY = "#868e96"
MARKERS = ("推测", "推断", "未公开", "未核实", "未获")   # 推测类文字说明里必须出现的词
SHAPES = ("rectangle", "ellipse", "diamond")
PAD = {"rectangle": 18, "ellipse": 44, "diamond": 96}   # 框内文字两侧至少留的宽度
PANEL_TITLE = 18               # 分区标题不小于这个字号；标题更小、里面装着图形的矩形是分组框
THIN = ",.:';|!·()[]{}iljtI"


def text_width(s, fs):
    """估算一行文字的像素宽度（中文按 1 个字宽，西文按字母形状）。"""
    w = 0.0
    for ch in s:
        o = ord(ch)
        if o < 0x20:
            continue
        if o >= 0x2E80 or ch in "，。：；！？（）【】“”‘’、—…《》":
            w += 1.0
        elif ch == " ":
            w += 0.28
        elif ch in THIN:
            w += 0.30
        elif ch in "@%&mwMW":
            w += 1.0
        elif ch.isupper():
            w += 0.70
        elif ch.isdigit():
            w += 0.556
        else:
            w += 0.54
    return w * fs


def box(e):
    return (e["x"], e["y"], e["x"] + e["width"], e["y"] + e["height"])


def inside(a, b, tol=0.5):
    return a[0] >= b[0] - tol and a[1] >= b[1] - tol and a[2] <= b[2] + tol and a[3] <= b[3] + tol


def overlap(a, b):
    return (min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1]))


def norm(name):
    """去掉括号里的补充说明和空白，用来判断两个名字是不是同一个元素。"""
    prev = None
    while prev != name:
        prev = name
        name = re.sub(r"[（(][^（）()]*[）)]", "", name)
    return re.sub(r"\s+", "", name)


def widest_line(text, fs):
    return max((text_width(line, fs) for line in text.split("\n")), default=0)


class Diagram:
    def __init__(self, path):
        doc = json.loads(path.read_text(encoding="utf-8"))
        self.name = path.stem
        self.doc = doc
        self.els = doc.get("elements") or []
        self.byid = {}
        for e in self.els:
            self.byid.setdefault(e["id"], e)
        self.texts = [e for e in self.els if e["type"] == "text"]
        self.shapes = [e for e in self.els if e["type"] in SHAPES]
        self.rects = [e for e in self.els if e["type"] == "rectangle"]
        self.lines = [e for e in self.els if e["type"] in ("arrow", "line")]

    def name_of(self, e):
        if e["type"] == "text":
            return e["text"]
        return "".join(self.byid[b["id"]].get("text", "") for b in e.get("boundElements") or []
                       if b.get("type") == "text" and b["id"] in self.byid)

    def holders(self, e):
        """完全包住图形 e 的矩形，从最小到最大。"""
        b = box(e)
        return sorted((r for r in self.rects if inside(b, box(r)) and box(r) != b),
                      key=lambda r: r["width"] * r["height"])

    def panel_of(self, e):
        """图形 e 所在的最小分区。"""
        hs = self.holders(e)
        return hs[0] if hs else None

    def panel_titled(self, prefix):
        """标题以 prefix 开头的那块分区。"""
        for t in self.texts:
            if t["text"].startswith(prefix):
                return self.panel_of(t)
        return None

    def named_shapes_in(self, panel):
        """分区里（含分区里下一层框里）所有带名字的图形。"""
        if panel is None:
            return []
        return [s for s in self.shapes if self.name_of(s) and panel in self.holders(s)]

    def lifelines(self):
        """返回 [(标题框, 竖线)]。"""
        out = []
        for ln in self.lines:
            if ln.get("strokeStyle") != "dashed" or ln["width"] > 1 or ln["height"] < 50:
                continue
            top = ln["y"]
            for r in self.rects:
                if abs(r["x"] + r["width"] / 2 - ln["x"]) < 1 and abs(r["y"] + r["height"] - top) < 1:
                    out.append((r, ln))
        return out

    def point(self, e, first=True):
        p = e["points"][0 if first else -1]
        return (e["x"] + p[0], e["y"] + p[1])

    def path(self, e):
        return [(e["x"] + p[0], e["y"] + p[1]) for p in e["points"]]

    def title_of(self, r):
        """矩形 r 顶部第一段独立文字的第一行；没有文字是空串。"""
        rb = box(r)
        t = next((t for t in self.texts if not t.get("containerId") and rb[0] <= t["x"] <= rb[2]
                  and rb[1] - 4 <= t["y"] <= rb[1] + 40), None)
        return t["text"].split("\n")[0] if t else ""

    def title_size(self, r):
        """矩形 r 顶部独立文字的最大字号；没有文字是 0。"""
        rb = box(r)
        return max((t["fontSize"] for t in self.texts if not t.get("containerId")
                    and rb[0] <= t["x"] <= rb[2] and rb[1] - 4 <= t["y"] <= rb[1] + 40), default=0)

    def group_boxes(self):
        """分组框：里面装着图形、标题小于分区标题字号、自己没有框内文字的矩形。"""
        out = []
        for r in self.rects:
            rb = box(r)
            if r["id"].startswith("lg-") or self.name_of(r) or self.title_size(r) >= PANEL_TITLE:
                continue
            if any(box(s) != rb and inside(box(s), rb) for s in self.shapes):
                out.append(r)
        return out

    def on_path(self, pt, skip):
        """点是否落在另一条连线（折线）上。"""
        for e in self.lines:
            if e["id"] == skip or e["id"].startswith("lg-"):
                continue
            pts = self.path(e)
            for a, b in zip(pts, pts[1:]):
                dx, dy = b[0] - a[0], b[1] - a[1]
                if dx == 0 and dy == 0:
                    near = math.hypot(pt[0] - a[0], pt[1] - a[1]) <= 1
                else:
                    t = max(0.0, min(1.0, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)))
                    near = math.hypot(pt[0] - a[0] - t * dx, pt[1] - a[1] - t * dy) <= 1
                if near:
                    return True
        return False


def tag_of(d, s):
    """框右上角（框内，或框外上方）的“推测”角标；没有返回 None。"""
    t = d.byid.get(s["id"] + "-tag")
    if t is None or t["type"] != "text" or t["text"] != "推测":
        return None
    sb, tb = box(s), box(t)
    if abs(tb[2] - sb[2]) <= 8 and sb[1] - 20 <= tb[1] <= sb[1] + 8:
        return t
    return None


def is_grey_dashed(e):
    return e.get("strokeStyle") == "dashed" and e.get("strokeColor", INK) == GREY


def ids_in(cell):
    """“图内编号”一格里的编号；每一小段里的“`a0` 至 `a9`”展开成 a0、a1……a9。"""
    ids = []
    for part in re.split(r"[、，,]", cell):
        two = re.findall(r"`([A-Za-z0-9_-]+)`", part)
        if len(two) == 2 and "至" in part:
            a, b = (re.fullmatch(r"(.*)(\d+)(.*)", i) for i in two)   # 取结尾的数字，如 ss4-c0
            if a and b and a[1] == b[1] and a[3] == b[3] and len(a[2]) == len(b[2]) \
                    and 0 <= int(b[2]) - int(a[2]) <= 500:
                two = [f"{a[1]}{str(k).zfill(len(a[2]))}{a[3]}" for k in range(int(a[2]), int(b[2]) + 1)]
        ids.extend(two)
    return ids


def parse_ledger(path):
    """返回 {图的序号: [(元素说明, [编号], 结论)]}，只读带“元素、图内编号、结论”三列的表。"""
    rows, cols, section = {}, None, None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("#"):
            head = re.match(r"#+\s*(\d\d)", line)
            cols = None
            if head:                      # “## 03 逻辑视图”：换到另一张图
                section = head.group(1)
            elif line.startswith("## "):  # 二级标题不带序号：不是任何一张图的登记
                section = None
            continue                      # 三级标题（如“### 上下文模型”）仍属于当前这张图
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if "图内编号" in cells and "结论" in cells and "元素" in cells:
            cols = (cells.index("元素"), cells.index("图内编号"), cells.index("结论"))
        elif cols and section and len(cells) > max(cols) and not set(cells[0]) <= set("-: "):
            verdict = cells[cols[2]]
            if verdict.startswith("事实") or verdict.startswith("推测"):
                rows.setdefault(section, []).append(
                    (cells[cols[0]], ids_in(cells[cols[1]]), verdict[:2]))
    return rows


def check(d, ctx_actors, ctx_names, logical_names, ledger):
    """返回 {检查编号: [问题说明]}。"""
    bad = {k: [] for k in CHECKS}
    add = bad.__getitem__

    # A1 文件
    if d.doc.get("type") != "excalidraw" or not isinstance(d.els, list):
        add("A1").append("不是合法的 .excalidraw 文件")
    if d.doc.get("version") != 2:
        add("A1").append(f"文件版本是 {d.doc.get('version')}，应为 2")

    # A2 字体
    fonts = sorted({t.get("fontFamily") for t in d.texts})
    if fonts != [FONT]:
        add("A2").append(f"文本字体出现 {fonts}，应全部是 {FONT}")

    # A3 推测：虚线、角标、台账三方一致
    dashed = [s for s in d.shapes if s.get("strokeStyle") == "dashed" and not s["id"].startswith("lg-")]
    for s in dashed:
        if tag_of(d, s) is None:
            add("A3").append(f"虚线框 {s['id']} 右上角没有“推测”角标")
        if s["id"] not in ledger["推测"]:
            add("A3").append(f"虚线框 {s['id']} 没有登记在台账的推测行里")
    for s in d.shapes:
        if s not in dashed and not s["id"].startswith("lg-") and tag_of(d, s) is not None:
            add("A3").append(f"实线框 {s['id']} 带了“推测”角标")
    lifelines = {ln["id"] for _, ln in d.lifelines()}
    returns = [e for e in d.lines if e.get("strokeStyle") == "dashed"
               and e.get("strokeColor", INK) != GREY and e["id"] not in lifelines
               and not e["id"].startswith("lg-")]
    if returns and not lifelines:
        add("A3").append(f"黑色虚线箭头只能用在顺序图的返回消息：{returns[0]['id']}")
    if returns and not any("返回" in t["text"] and "不表示推测" in t["text"] for t in d.texts):
        add("A3").append("有返回消息的黑色虚线箭头，但图例没有说明它不表示推测")
    for e in d.lines:
        if is_grey_dashed(e) and e["id"] not in lifelines and not e["id"].startswith("lg-") \
                and e["id"] not in ledger["推测"]:
            add("A3").append(f"灰色虚线 {e['id']} 表示推测，但没有登记在台账的推测行里")
    for i in ledger["事实"] & set(d.byid):
        e = d.byid[i]
        if (e["type"] in SHAPES and e.get("strokeStyle") == "dashed") or \
                (e["type"] in ("arrow", "line") and is_grey_dashed(e)):
            add("A3").append(f"{i} 画成了虚线，却登记在台账的事实行里")
    for i in ledger["推测"] & set(d.byid):
        e = d.byid[i]
        if e["type"] in SHAPES:
            if e.get("strokeStyle") != "dashed":
                add("A3").append(f"台账把 {i} 登记为推测，图上却是实线框")
        elif e["type"] in ("arrow", "line"):
            if not is_grey_dashed(e):
                add("A3").append(f"台账把连线 {i} 登记为推测，图上应画成灰色虚线")
        elif not any(m in e.get("text", "") for m in MARKERS):
            add("A3").append(f"台账把文字 {i} 登记为推测，文字里应写明推测、推断或未公开")
    for t in d.texts:
        if t["id"].endswith("-tag") and t["text"] == "推测" and t["id"][:-4] not in d.byid:
            add("A3").append(f"角标 {t['id']} 对应的框不存在")
    # 反过来：图上带名字的图形、分组框、连线都要登记，防止漏登
    registered = ledger["事实"] | ledger["推测"]
    for s in d.shapes:
        if s["id"].startswith("lg-") or s["id"] in registered:
            continue
        if d.name_of(s):
            add("A3").append(f"图形 {s['id']}（{d.name_of(s).splitlines()[0]}）没有登记在台账里")
        elif s in d.group_boxes():
            add("A3").append(f"分组框 {s['id']}（{d.title_of(s)}）没有登记在台账里")
    for e in d.lines:
        if not e["id"].startswith("lg-") and e["id"] not in lifelines and e["id"] not in registered:
            add("A3").append(f"连线 {e['id']} 没有登记在台账里")

    # A4 必选模型的分区标题
    for title in REQUIRED_TITLES.get(d.name, []):
        if not any(title in t["text"] for t in d.texts):
            add("A4").append(f"缺少“{title}”")

    # A5 引用：生命线和用例图参与者的名字要能在上下文模型、逻辑模型里找到
    allowed = {norm(n) for n in ctx_names | logical_names}
    for head, _ in d.lifelines():
        if norm(d.name_of(head)) not in allowed:
            add("A5").append(f"生命线“{d.name_of(head)}”在上下文模型和逻辑模型里没有同名元素")
    for s in d.named_shapes_in(d.panel_titled("用例模型")):
        if s.get("backgroundColor") == ACTOR_FILL and norm(d.name_of(s)) not in ctx_actors:
            add("A5").append(f"参与者“{d.name_of(s)}”在上下文模型里没有同名角色")

    # A6 连线：绑定的端点落在目标边框上；带箭头的一端不能悬空
    spans = {}
    for _, ln in d.lifelines():
        spans.setdefault(round(ln["x"], 1), []).append((ln["y"], ln["y"] + ln["height"]))

    def on_lifeline(pt):
        return any(abs(pt[0] - x) < 1 and any(lo - 1 <= pt[1] <= hi + 1 for lo, hi in v)
                   for x, v in spans.items())

    for e in d.lines:
        for end, pt in (("startBinding", d.point(e)), ("endBinding", d.point(e, False))):
            b = e.get(end)
            tgt = d.byid.get(b["elementId"]) if b else None
            if not b:
                continue
            if tgt is None:
                add("A6").append(f"{e['id']} 连到了不存在的元素 {b['elementId']}")
                continue
            tb = box(tgt)
            on_border = (abs(pt[0] - tb[0]) < 1 or abs(pt[0] - tb[2]) < 1 or
                         abs(pt[1] - tb[1]) < 1 or abs(pt[1] - tb[3]) < 1)
            if not (inside((pt[0], pt[1], pt[0], pt[1]), tb, 1) and on_border):
                add("A6").append(f"{e['id']} 的端点 {pt} 没有落在 {tgt['id']} 的边框上")
        if e["id"] in lifelines or e["id"].startswith("lg-"):
            continue
        for end, pt in (("startBinding", d.point(e)), ("endBinding", d.point(e, False))):
            if not e.get(end) and not on_lifeline(pt) and not d.on_path(pt, e["id"]):
                add("A6").append(f"{e['id']} 的线端 {pt} 没有绑定到元素上，也不在生命线或另一条连线上")
    # 绑定要两边都写：箭头写着绑到哪个框，那个框的 boundElements 里也要登记这个箭头，
    # 否则拖动框时线不会跟着走
    bound_to = {}
    for e in d.lines:
        for b in (e.get("startBinding"), e.get("endBinding")):
            if b and b["elementId"] in d.byid:
                bound_to.setdefault(b["elementId"], set()).add(e["id"])
    registered = {r["id"]: {b["id"] for b in r.get("boundElements") or [] if b.get("type") == "arrow"}
                  for r in d.shapes}
    for sid, arrows in sorted(bound_to.items()):
        missing = sorted(arrows - registered.get(sid, set()))
        if missing:
            add("A6").append(f"{sid} 没有在自己的 boundElements 里登记绑定到它的箭头：{'、'.join(missing)}")
    for sid, arrows in sorted(registered.items()):
        stale = sorted(arrows - bound_to.get(sid, set()))
        if stale:
            add("A6").append(f"{sid} 的 boundElements 里登记了并没有绑在它上面的箭头：{'、'.join(stale)}")
        if e["type"] == "arrow" and not e["id"].startswith("lg-"):
            for head, bound, pt in (("startArrowhead", "startBinding", d.point(e)),
                                    ("endArrowhead", "endBinding", d.point(e, False))):
                if e.get(head) and not e.get(bound) and not on_lifeline(pt):
                    add("A6").append(f"{e['id']} 的箭头端 {pt} 悬空，没有连到元素或生命线上")

    # A7 不重叠：同层图形互不压盖（一个完全包住另一个不算）
    boxes = [(s, box(s)) for s in d.shapes]
    for i, (a, ba) in enumerate(boxes):
        for b, bb in boxes[i + 1:]:
            ix, iy = overlap(ba, bb)
            if ix > 1 and iy > 1 and not inside(ba, bb) and not inside(bb, ba):
                add("A7").append(f"{a['id']} 与 {b['id']} 重叠 {ix:.0f}×{iy:.0f}px")

    # A8 文字放得下
    for e in d.shapes:
        text = d.name_of(e)
        if not text:
            continue
        fs = max((d.byid[b["id"]]["fontSize"] for b in e.get("boundElements") or []
                  if b.get("type") == "text" and b["id"] in d.byid and "fontSize" in d.byid[b["id"]]), default=0)
        widest = widest_line(text, fs)
        if widest > e["width"] - PAD[e["type"]]:
            add("A8").append(f"{e['id']} 里的文字约 {widest:.0f}px，"
                             f"框内可用 {e['width'] - PAD[e['type']]:.0f}px")
    for t in d.texts:
        if t.get("containerId") or t["id"].endswith("-tag"):
            continue
        hs = [r for r in d.rects if r["x"] <= t["x"] <= r["x"] + r["width"]
              and r["y"] <= t["y"] <= r["y"] + r["height"]]
        if not hs:
            continue
        h = min(hs, key=lambda r: r["width"] * r["height"])
        hb = box(h)
        widest = widest_line(t["text"], t["fontSize"])
        left, right = (t["x"] + t["width"] - widest, t["x"] + t["width"]) \
            if t.get("textAlign") == "right" else (t["x"], t["x"] + widest)
        if left < hb[0] - 2 or right > hb[2] + 2 or t["y"] + t["height"] > hb[3] + 2:
            add("A8").append(f"文字 {t['id']} 超出了 {h['id']} 的范围")

    # A9 图面完整、文件干净
    ids = [e["id"] for e in d.els]
    if len(ids) != len(set(ids)):
        add("A9").append("有重复的元素编号")
    if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", i) for i in ids):
        add("A9").append("有元素编号含字母、数字、下划线、连字符以外的字符")
    dead = [e["id"] for e in d.els if e.get("isDeleted")]
    if dead:
        add("A9").append(f"文件里留有已删除元素的记录：{'、'.join(dead)}，带 --purge 运行可清掉")
    if not any(t["fontSize"] >= 24 for t in d.texts):
        add("A9").append("缺少大标题")
    if not any("实线" in t["text"] and "事实" in t["text"] for t in d.texts) or \
            not any("灰色虚线" in t["text"] and "推测" in t["text"] for t in d.texts):
        add("A9").append("图例缺少“实线：有依据的事实”“灰色虚线：推测”两条")
    return {k: v for k, v in bad.items() if v}


def purge(path):
    """清掉已删除元素的记录，返回清掉的个数。"""
    raw = path.read_text(encoding="utf-8")
    doc = json.loads(raw)
    live = [e for e in doc["elements"] if not e.get("isDeleted")]
    dead = {e["id"] for e in doc["elements"] if e.get("isDeleted")}
    if not dead:
        return 0
    for e in live:
        if e.get("boundElements"):
            e["boundElements"] = [b for b in e["boundElements"] if b["id"] not in dead]
    doc["elements"] = live
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + ("\n" if raw.endswith("\n") else ""),
                    encoding="utf-8")
    return len(dead)


def main():
    args = sys.argv[1:]
    here = Path(__file__).resolve().parent
    case = Path(args[0]).resolve() if args and not args[0].startswith("--") else here.parent
    missing = [n for n in FILES if not (case / f"{n}.excalidraw").exists()]
    if missing:
        print("缺少文件：" + "、".join(missing))
        return 1
    ledgers = sorted(case.glob("*事实清单.md"))
    if not ledgers:
        print("找不到事实清单（*事实清单.md）")
        return 1
    rows = parse_ledger(ledgers[0])
    if not rows:
        print(f"{ledgers[0].name} 里没有读到登记行")
        return 1
    ledger = {}   # {图的序号: {"事实": {编号}, "推测": {编号}}}
    for section, table in rows.items():
        ledger[section] = {"事实": set(), "推测": set()}
        for _, ids, verdict in table:
            ledger[section][verdict].update(ids)
    if not all(no in ledger for no in ("01", "03")):
        print("台账里找不到 01、03 两张图的登记节，没法核对名字的出处")
        return 1

    diagrams, problems = {}, {}
    for n in FILES:
        path = case / f"{n}.excalidraw"
        try:
            if "--purge" in args:
                removed = purge(path)
                if removed:
                    print(f"已从 {path.name} 清掉 {removed} 条已删除元素的记录")
            diagrams[n] = Diagram(path)
        except (json.JSONDecodeError, OSError, KeyError, TypeError) as error:
            problems[n] = {"A1": [f"无法解析：{error!r}"]}

    # 名字的出处：上下文模型里的全部元素、逻辑模型里的全部元素
    ctx_actors, ctx_names, logical_names = set(), set(), set()
    usecase, logic = diagrams.get("01-用例视图"), diagrams.get("03-逻辑视图")
    if usecase is not None:
        shapes = usecase.named_shapes_in(usecase.panel_titled("上下文模型"))
        ctx_names = {usecase.name_of(s) for s in shapes}
        ctx_actors = {norm(usecase.name_of(s)) for s in shapes if s.get("backgroundColor") == ACTOR_FILL}
    if logic is not None:
        logical_names = {logic.name_of(s) for s in logic.named_shapes_in(logic.panel_titled("逻辑模型"))}

    all_ids = {e["id"] for d in diagrams.values() for e in d.els}
    for n, d in diagrams.items():
        problems[n] = check(d, ctx_actors, ctx_names, logical_names, ledger.get(n[:2], {}))
    for no, table in ledger.items():
        d = diagrams.get(FILES[int(no)]) if no in ALL_SEC else None
        if no in ALL_SEC and d is None:
            continue                   # 这张图没读出来，A1 已经报了，不再重复报台账
        known = {e["id"] for e in d.els} if d else all_ids
        unknown = (table["事实"] | table["推测"]) - known
        if unknown:
            problems["台账"] = {"A3": [f"登记了图上不存在的编号：{'、'.join(sorted(unknown))}"]}

    total = 0
    for n in FILES + ["台账"]:
        bad = problems.get(n, {})
        count = sum(len(v) for v in bad.values())
        total += count
        print(f"{'通过' if not bad else '不通过'}  {n}" + (f"（{count} 处）" if count else ""))
        for k in sorted(bad):
            for msg in bad[k]:
                print(f"       {k} {CHECKS[k]}：{msg}")
    facts = sum(1 for t in rows.values() for _, _, v in t if v == "事实")
    guess = sum(1 for t in rows.values() for _, _, v in t if v == "推测")
    print(f"七张图共 {len(all_ids)} 个元素；台账 {facts} 行事实、{guess} 行推测；"
          f"{'全部通过' if not total else f'共 {total} 处不通过'}")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
