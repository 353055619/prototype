import type { ChartPoint } from "../shared/types.ts";
import { formatCompact } from "../shared/format.ts";

/* 分类配色：用来区分数据系列的，不是界面的强调色。深浅色各一套。 */
const LIGHT = ["#2563eb", "#ea580c", "#16a34a", "#9333ea", "#0891b2", "#db2777", "#ca8a04", "#dc2626", "#0d9488", "#4b5563"];
const DARK = ["#60a5fa", "#fb923c", "#4ade80", "#c084fc", "#22d3ee", "#f472b6", "#facc15", "#f87171", "#2dd4bf", "#9ca3af"];

export function chartColor(index: number, dark: boolean): string {
  const list = dark ? DARK : LIGHT;
  return list[index % list.length] ?? "#737373";
}

export function formatValue(n: number): string {
  return Math.abs(n) >= 100_000 ? formatCompact(n) : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function tip(p: ChartPoint): string {
  return `${p.label}：${p.value === null ? "没有数据" : formatValue(p.value)}`;
}

/** 刻度间距取 1、2、5 乘以 10 的整数次方，读起来是整数 */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const base = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / base;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * base;
}

/** 纵轴的范围与刻度：从 0 或最小值起，到最大值止，两端都落在刻度上 */
function scaleOf(values: number[]): { lo: number; hi: number; ticks: number[] } {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi - lo < 1e-9) hi = lo + 1;
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step * 0.001; v += step) ticks.push(Math.round(v * 1e9) / 1e9);
  return { lo, hi, ticks };
}

/** 一段文字在图上大约占多宽：中文按 12、其它按 7 估 */
function textWidth(text: string): number {
  let used = 0;
  for (const ch of text) used += /[\u2e80-\uffff]/.test(ch) ? 12 : 7;
  return used;
}

/** 文字超过 maxPx 像素宽就截断加省略号 */
function clipLabel(text: string, maxPx: number): string {
  const chars = Array.from(text);
  let count = 0;
  while (count < chars.length && textWidth(chars.slice(0, count + 1).join("")) <= maxPx) count++;
  return count >= chars.length ? text : `${chars.slice(0, Math.max(1, count)).join("").trimEnd()}…`;
}

const PAD = { left: 48, right: 10, top: 10, bottom: 26 };

interface ChartProps {
  points: ChartPoint[];
  width: number;
  title: string;
}

export function BarChart({ points, width, title }: ChartProps) {
  const n = points.length;
  const scale = scaleOf(points.map((p) => p.value ?? 0));
  const lo = scale.lo;
  const hi = scale.hi;
  const span = hi - lo;

  // 窄栏里横着画：标签在左、条在右，长标签也放得下
  if (width < 520) {
    const labelW = Math.min(140, Math.round(width * 0.4));
    const trackX = labelW + 8;
    const trackW = Math.max(10, width - trackX - 56);
    const rowH = 26;
    const height = 6 + n * rowH;
    const zero = trackX + ((0 - lo) / span) * trackW;
    return (
      <svg className="chart" width={width} height={height} role="img" aria-label={title}>
        <line x1={zero} x2={zero} y1={2} y2={height - 2} className="axis" />
        {points.map((p, i) => {
          const v = p.value ?? 0;
          const w = Math.abs((v / span) * trackW);
          const y = 6 + rowH * (i + 0.5);
          return (
            <g key={i}>
              <title>{tip(p)}</title>
              <text x={labelW} y={y} textAnchor="end" dominantBaseline="middle">
                {clipLabel(p.label, labelW - 2)}
              </text>
              <rect x={v >= 0 ? zero : zero - w} y={y - 6} width={p.value === null ? 0 : Math.max(1.5, w)} height={12} rx={2} className="bar" />
              <text x={width} y={y} textAnchor="end" dominantBaseline="middle">
                {p.value === null ? "—" : formatValue(p.value)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }

  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = 220;
  const height = plotH + PAD.top + PAD.bottom;
  const slot = plotW / Math.max(1, n);
  const barW = Math.min(48, slot * 0.64);
  // 每个标签至少要 52 像素，放不下就隔几个标一个
  const every = Math.max(1, Math.ceil(52 / slot));
  const y = (v: number) => PAD.top + plotH - ((v - lo) / span) * plotH;
  const y0 = y(0);
  const ticks = scale.ticks;
  return (
    <svg className="chart" width={width} height={height} role="img" aria-label={title}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="axis" />
          <text x={PAD.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">
            {formatCompact(t)}
          </text>
        </g>
      ))}
      <line x1={PAD.left} x2={width - PAD.right} y1={y0} y2={y0} className="axis" style={{ stroke: "var(--t2)" }} />
      {points.map((p, i) => {
        const v = p.value ?? 0;
        const cx = PAD.left + slot * (i + 0.5);
        return (
          <g key={i}>
            <title>{tip(p)}</title>
            <rect x={cx - barW / 2} y={Math.min(y(v), y0)} width={barW} height={p.value === null ? 0 : Math.max(1.5, Math.abs(y(v) - y0))} rx={2} className="bar" />
            {i % every === 0 && (
              <text x={cx} y={height - 8} textAnchor="middle">
                {clipLabel(p.label, slot * every - 8)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function LineChart({ points, width, title }: ChartProps) {
  const n = points.length;
  const { lo, hi, ticks } = scaleOf(points.map((p) => p.value ?? 0));
  const span = hi - lo;
  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = 220;
  const height = plotH + PAD.top + PAD.bottom;
  const x = (i: number) => PAD.left + (n > 1 ? (plotW * i) / (n - 1) : plotW / 2);
  const y = (v: number) => PAD.top + plotH - ((v - lo) / span) * plotH;
  const y0 = y(0);

  // 横轴标签：按文字实际占的宽度，放得下几个就标几个，标出来的都是完整的日子。
  // 最后一个总标；挤不下的话，它前面那个让位
  const half = (i: number) => textWidth(points[i].label) / 2;
  const shown: Array<{ i: number; tx: number }> = [];
  for (let i = 0; i < n; i++) {
    const tx = Math.min(width - PAD.right - half(i), Math.max(PAD.left + half(i), x(i)));
    const prev = shown[shown.length - 1];
    if (!prev || tx - prev.tx >= half(prev.i) + half(i) + 12) shown.push({ i, tx });
    else if (i === n - 1) shown[shown.length - 1] = { i, tx };
  }

  // 中间没有数据的点把折线断开，不用直线硬连过去
  const segments: Array<{ line: string; area: string }> = [];
  let line = "";
  let startX = 0;
  let lastX = 0;
  points.forEach((p, i) => {
    if (p.value === null) {
      if (line) {
        segments.push({ line, area: `${line} L${lastX.toFixed(1)} ${y0.toFixed(1)} L${startX.toFixed(1)} ${y0.toFixed(1)} Z` });
        line = "";
      }
      return;
    }
    if (!line) startX = x(i);
    line += `${line ? " L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
    lastX = x(i);
  });
  if (line) segments.push({ line, area: `${line} L${lastX.toFixed(1)} ${y0.toFixed(1)} L${startX.toFixed(1)} ${y0.toFixed(1)} Z` });

  return (
    <svg className="chart" width={width} height={height} role="img" aria-label={title}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="axis" />
          <text x={PAD.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle">
            {formatCompact(t)}
          </text>
        </g>
      ))}
      {segments.map((s, i) => (
        <path key={`area${i}`} d={s.area} className="area" />
      ))}
      {segments.map((s, i) => (
        <path key={`line${i}`} d={s.line} className="line" />
      ))}
      {points.map((p, i) =>
        p.value === null ? null : (
          <g key={i}>
            <title>{tip(p)}</title>
            <circle cx={x(i)} cy={y(p.value)} r={n > 60 ? 2 : 3.5} className="dot-mark" />
          </g>
        ),
      )}
      {shown.map(({ i, tx }) => (
        <text key={`t${i}`} x={tx} y={height - 8} textAnchor="middle">
          {points[i].label}
        </text>
      ))}
    </svg>
  );
}

/** 环形图。只画正数；每一段的数值靠图例和下面的数据表给出，不靠颜色本身。 */
export function PieChart({ points, width, title, dark }: ChartProps & { dark: boolean }) {
  const items = points.filter((p) => (p.value ?? 0) > 0);
  const total = items.reduce((sum, p) => sum + (p.value ?? 0), 0);
  const size = Math.min(200, Math.max(150, Math.round(width * 0.6)));
  const c = size / 2;
  const r = c - 20;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <svg className="chart" width={size} height={size} role="img" aria-label={title}>
      <g transform={`rotate(-90 ${c} ${c})`}>
        {items.map((p, i) => {
          const len = ((p.value ?? 0) / total) * circ;
          // 每段短 2 像素，段与段之间留一道缝
          const dash = Math.max(0.5, len - 2);
          const el = (
            <circle
              key={i}
              cx={c}
              cy={c}
              r={r}
              fill="none"
              stroke={p.label === "其它" ? "var(--t2)" : chartColor(i, dark)}
              strokeWidth={22}
              strokeDasharray={`${dash} ${circ - dash}`}
              strokeDashoffset={-offset}
            >
              <title>{`${tip(p)}，占 ${Math.round(((p.value ?? 0) / total) * 100)}%`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
      </g>
      <text x={c} y={c - 6} textAnchor="middle" dominantBaseline="middle" style={{ fill: "var(--t1)", fontSize: 16, fontWeight: 600 }}>
        {formatCompact(total)}
      </text>
      <text x={c} y={c + 14} textAnchor="middle" dominantBaseline="middle">
        合计
      </text>
    </svg>
  );
}
