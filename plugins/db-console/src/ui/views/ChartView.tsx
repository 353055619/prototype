import { useEffect, useMemo, useState } from "react";
import { ChartColumn, ChartLine, ChartPie } from "lucide-react";
import type { ChartAgg, ChartGranularity, ChartPoint, ChartType, ColumnInfo, ConnectionView, TableInfo } from "../../shared/types.ts";
import { dialectOf, isNumericClass } from "../../server/dialect.ts";
import { api } from "../api.ts";
import { BarChart, chartColor, formatValue, LineChart, PieChart } from "../charts.tsx";
import { useOverview } from "../data.ts";
import { useAsync, useElementWidth } from "../hooks.ts";
import { store, targetKey, targetOf, useStore } from "../store.ts";
import { Button, Empty, ErrorBox, Field, Loading, Notice, Segmented, Select, Skeleton, type SegOption } from "../ui.tsx";

type Metric = "count" | ChartAgg;

const METRIC_TEXT: Record<Metric, string> = { count: "行数", sum: "求和", avg: "平均值", min: "最小值", max: "最大值" };
const METRICS = Object.keys(METRIC_TEXT) as Metric[];

const TYPE_OPTIONS: SegOption<ChartType>[] = [
  { value: "bar", label: "柱状图", icon: <ChartColumn size={15} aria-hidden="true" /> },
  { value: "line", label: "折线图", icon: <ChartLine size={15} aria-hidden="true" /> },
  { value: "pie", label: "饼图", icon: <ChartPie size={15} aria-hidden="true" /> },
];

const TYPE_TEXT: Record<ChartType, string> = { bar: "柱状图", line: "折线图", pie: "饼图" };

/** 最多画多少组，其余并成"其它" */
const LIMIT = 20;

const NO_TABLES: TableInfo[] = [];

/** 名字看着就像"每行都不一样"的字段：按它分组画不出有意义的图 */
const UNIQUE_LOOKING = /(^|_)(id|uuid|guid|email|mail|url|uri|slug|hash|token|secret)$/i;
/** 名字看着就像类别、开关、时间的字段。SQLite 里这三种常按文本或整数存，光看类型认不出来 */
const CATEGORY_LOOKING = /(status|state|type|kind|category|city|country|gender|role|level|source|channel|priority|stage|platform|tier|group|team|result)$/i;
const FLAG_LOOKING = /^(is|has|can|was)_[a-z0-9_]+$/i;
const TIME_LOOKING = /(^|_)(at|date|time|day)$/i;

/** 这个字段能不能按时间汇总：真日期，或者名字像时间、按文本存的 */
const timeUsable = (c: ColumnInfo, classOf: (type: string) => string): boolean => {
  const cls = classOf(c.type);
  return cls === "date" || (cls === "text" && TIME_LOOKING.test(c.name));
};

/** 打开图表页时默认按哪个字段分组：类别、开关、时间这类取值少的优先，主键、编号、邮箱放最后 */
function defaultDimension(cols: ColumnInfo[], classOf: (type: string) => string): ColumnInfo | undefined {
  const rank = (c: ColumnInfo): number => {
    const cls = classOf(c.type);
    if (CATEGORY_LOOKING.test(c.name)) return 0;
    if (cls === "boolean" || FLAG_LOOKING.test(c.name)) return 1;
    if (timeUsable(c, classOf)) return 2;
    if (c.primaryKey || UNIQUE_LOOKING.test(c.name)) return 5;
    if (cls === "json" || cls === "binary") return 6;
    if (cls === "integer" || cls === "decimal") return 4;
    return 3;
  };
  let best: ColumnInfo | undefined;
  for (const c of cols) if (!best || rank(c) < rank(best)) best = c;
  return best;
}

export function ChartView({ conn }: { conn: ConnectionView }) {
  const nav = useStore((s) => s.nav);
  const tick = useStore((s) => s.refreshTick);
  const dark = useStore((s) => s.theme) === "dark";
  const key = targetKey(nav);
  const target = useMemo(() => targetOf(nav), [nav]);
  const ov = useOverview(target, key, tick);
  const classOf = (type: string) => dialectOf(conn.type).classOf(type);

  const tables = ov.data?.tables ?? NO_TABLES;
  const [table, setTable] = useState("");
  const [dimension, setDimension] = useState("");
  const [metric, setMetric] = useState<Metric>("count");
  const [metricCol, setMetricCol] = useState("");
  const [granularity, setGranularity] = useState<ChartGranularity | "">("");
  const [type, setType] = useState<ChartType>("bar");

  // 表清单到了：没选表就选第一张；选中的表已经没了也退回第一张
  const current = tables?.some((t) => t.name === table) ? table : (tables?.[0]?.name ?? "");
  useEffect(() => {
    if (current !== table) setTable(current);
  }, [current, table]);

  const detail = useAsync(() => api.describe(target, current), [key, current], Boolean(current));
  const columns = detail.data?.columns;
  const colList: ColumnInfo[] = columns ?? [];
  const timeCols = colList.filter((c) => timeUsable(c, classOf));
  const numCols = colList.filter((c) => isNumericClass(classOf(c.type)));

  // 换了表：分组字段、数值字段、时间粒度都换成这张表里合适的。
  // 只跟着"当前表"和"字段清单"走，不在用户改选项时重置。
  useEffect(() => {
    if (!columns) return;
    const dim = defaultDimension(columns, classOf);
    setDimension(dim?.name ?? "");
    setMetricCol(numCols[0]?.name ?? "");
    // 默认字段像时间就按时间走：数据多看每个月，数据少看到每天
    const rows = tables.find((t) => t.name === current)?.rows ?? 0;
    setGranularity(dim && timeUsable(dim, classOf) ? (rows > 1000 ? "month" : "day") : "");
    if (!numCols.length) setMetric("count");
  }, [current, columns]);

  const dimensionIsDate = timeCols.some((c) => c.name === dimension);
  const ready = Boolean(current && dimension && (metric === "count" || metricCol));

  const chart = useAsync(
    () =>
      api.chart(target, {
        table: current,
        dimension,
        metricColumn: metric === "count" ? null : metricCol,
        // 计数在服务端就是"不指定数值列"，聚合方式随便给一个
        metricAgg: metric === "count" ? "sum" : metric,
        granularity: granularity || null,
        type,
        limit: LIMIT,
      }),
    [key, current, dimension, metric, metricCol, granularity, type],
    ready,
  );

  const raw = chart.data;
  const points = useMemo<ChartPoint[]>(() => {
    if (!raw) return [];
    // 行数和求和可以把剩下的并成"其它"；平均值、最值不能相加，折线图也不该多出一个点
    const merge = raw.others !== null && raw.truncated && (metric === "count" || metric === "sum") && type !== "line";
    return merge ? [...raw.points, { label: "其它", value: raw.others }] : raw.points;
  }, [raw, metric, type]);

  const [boxRef, width] = useElementWidth<HTMLDivElement>();

  if (!ov.data) {
    return (
      <div className="content">
        {ov.error ? <ErrorBox title="读不到表清单" error={ov.error} onRetry={ov.reload} /> : <Loading label="正在读取表清单" slow={ov.slow} />}
      </div>
    );
  }
  if (!tables?.length) {
    return (
      <div className="content">
        <Empty icon={<ChartColumn size={36} strokeWidth={1.5} />} title="这个库里还没有表，做不了图" actions={<Button onClick={() => store.openView("dashboard")}>回到看板</Button>}>
          先建一张表、放几行数据，就能按任意字段画图。
        </Empty>
      </div>
    );
  }

  const title = `${current} 按 ${dimension} 统计${METRIC_TEXT[metric]}${metric === "count" ? "" : `（${metricCol}）`}，${TYPE_TEXT[type]}`;
  const known = points.filter((p) => p.value !== null && p.label !== "其它");
  const top = known.reduce<ChartPoint | null>((best, p) => (!best || (p.value ?? 0) > (best.value ?? 0) ? p : best), null);
  const low = known.reduce<ChartPoint | null>((worst, p) => (!worst || (p.value ?? 0) < (worst.value ?? 0) ? p : worst), null);
  const total = points.reduce((sum, p) => sum + (p.value ?? 0), 0);
  // 每组只有一两行（比如按编号分组）：图画出来了，但看不出规律，提醒换字段
  const tinyGroups = metric === "count" && raw !== null && raw.truncated && raw.points.length > 0 && raw.points.reduce((sum, p) => sum + (p.value ?? 0), 0) / raw.points.length < 1.5;

  return (
    <div className="content">
      <div className="stack" style={{ gap: 12 }}>
        <div className="form">
          <Field label="表">
            {({ id }) => (
              <Select id={id} value={current} onChange={(e) => setTable(e.target.value)}>
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                    {t.kind === "view" ? "（视图）" : ""}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="按什么分组">
            {({ id }) => (
              <Select
                id={id}
                value={dimension}
                disabled={!columns}
                onChange={(e) => {
                  setDimension(e.target.value);
                  setGranularity("");
                }}
              >
                {colList.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="统计什么">
            {({ id }) => (
              <Select id={id} value={metric} disabled={!columns} onChange={(e) => setMetric(e.target.value as Metric)}>
                {METRICS.map((m) => (
                  <option key={m} value={m} disabled={m !== "count" && !numCols.length}>
                    {METRIC_TEXT[m]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {metric !== "count" && (
            <Field label="用哪个数值字段">
              {({ id }) => (
                <Select id={id} value={metricCol} onChange={(e) => setMetricCol(e.target.value)}>
                  {numCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {dimensionIsDate && (
            <Field label="时间粒度">
              {({ id }) => (
                <Select id={id} value={granularity} onChange={(e) => setGranularity(e.target.value as ChartGranularity | "")}>
                  <option value="">不汇总</option>
                  <option value="day">按日</option>
                  <option value="month">按月</option>
                  <option value="year">按年</option>
                </Select>
              )}
            </Field>
          )}
        </div>

        {!detail.initial && !numCols.length && columns && columns.length > 0 && <Notice>这张表没有数值字段，只能统计行数。</Notice>}

        <Segmented label="图表类型" value={type} onChange={setType} options={TYPE_OPTIONS} />

        {tinyGroups && <Notice>按 {dimension} 分组，几乎每一行都单独成一组，看不出规律。换一个取值少的字段（比如类别、状态、日期）会清楚得多。</Notice>}

        <div className="chartbox" ref={boxRef}>
          {chart.error && <ErrorBox title="没能生成这张图" error={chart.error} onRetry={chart.reload} />}
          {!chart.error && chart.initial && <Skeleton h={220} />}
          {!chart.error && !chart.initial && points.length === 0 && (
            <Empty icon={<ChartColumn size={36} strokeWidth={1.5} />} title="没有可画的数据">
              按这个分组方式没有统计出任何一行。
            </Empty>
          )}
          {!chart.error && !chart.initial && points.length > 0 && width > 0 && raw && (
            <>
              {type === "pie" ? (
                <div className="pie">
                  <PieChart points={points} width={width} dark={dark} title={title} />
                  <ul className="legend" aria-label="图例">
                    {points.map((p, i) => (
                      <li key={p.label} className="legend__item">
                        <span className="legend__swatch" style={{ background: p.label === "其它" ? "var(--t2)" : chartColor(i, dark) }} aria-hidden="true" />
                        <span className="clip" title={p.label}>
                          {p.label}
                        </span>
                        <span className="legend__value">
                          {formatValue(p.value ?? 0)}
                          {total > 0 ? ` · ${Math.round(((p.value ?? 0) / total) * 100)}%` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : type === "line" ? (
                <LineChart points={raw.points} width={width} title={title} />
              ) : (
                <BarChart points={points} width={width} title={title} />
              )}
            </>
          )}
        </div>

        {raw && points.length > 0 && (
          <p className="muted">
            {raw.truncated ? `只取了前 ${LIMIT} 组` : `共 ${points.length} 组`}
            {top && top !== low ? `，最多的是 ${top.label} ${formatValue(top.value ?? 0)}，最少的是 ${low?.label} ${formatValue(low?.value ?? 0)}。` : "。"}
          </p>
        )}

        {raw && (
          <details className="raw">
            <summary>查看数据表与生成的 SQL</summary>
            <div className="grid-wrap" style={{ marginTop: 8 }}>
              <table className="data">
                <thead>
                  <tr>
                    <th scope="col">{dimension}</th>
                    <th scope="col" className="num">
                      {metric === "count" ? "行数" : `${METRIC_TEXT[metric]}（${metricCol}）`}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <tr key={p.label}>
                      <td title={p.label}>{p.label}</td>
                      <td className="num">{p.value === null ? "—" : formatValue(p.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="field__label" style={{ marginTop: 12 }}>
              这张图对应的 SQL
            </div>
            <pre className="sql">{raw.sql}</pre>
          </details>
        )}
      </div>
    </div>
  );
}
