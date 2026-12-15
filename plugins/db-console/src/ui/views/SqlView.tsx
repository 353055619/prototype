import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Play } from "lucide-react";
import type { Cell, ConnectionView } from "../../shared/types.ts";
import { cellText, formatDuration } from "../../shared/format.ts";
import { classifyRead, normalizeSql, splitStatements } from "../../server/guard.ts";
import { api, ApiError, errorOf, type QueryOut } from "../api.ts";
import { store, useStore, targetOf, type Nav } from "../store.ts";
import { Button, ErrorBox, Notice, Spinner } from "../ui.tsx";

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/** 当前连的是哪里：连接名 / 库 / 模式 */
function place(conn: ConnectionView, nav: Nav): string {
  return [conn.name, nav.database, nav.schema].filter(Boolean).join(" / ");
}

function cellTitle(cell: Cell | undefined): string | undefined {
  return cell && (cell.k === "str" || cell.k === "obj") && cell.v.length > 16 ? cell.v : undefined;
}

export function SqlView({ conn }: { conn: ConnectionView }) {
  const nav = useStore((s) => s.nav);
  const sql = nav.sql;
  const target = useMemo(() => targetOf(nav), [nav]);
  const [results, setResults] = useState<{ list: QueryOut[]; ms: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  const run = async () => {
    if (!sql.trim()) {
      setFailure(new ApiError("empty_sql", "先写一条 SQL 再运行。"));
      editor.current?.focus();
      return;
    }
    // 这里只是选路：全是查询就直接跑，带着写语句就先排队等确认。真正的判定在服务端，两边不一致时服务端说了算
    const statements = splitStatements(normalizeSql(sql, conn.type));
    const readOnly = statements.length > 0 && statements.every((t) => classifyRead(t, conn.type).ok);

    setBusy(true);
    setFailure(null);
    const started = performance.now();
    try {
      if (readOnly) {
        const out = await api.execute(target, sql);
        if (out.status === "ok") {
          setResults({ list: out.results, ms: Math.round(performance.now() - started) });
        } else {
          // 服务端判成了写操作：一样走确认
          store.putApproval(out.approval);
          store.openApproval(out.approval.token);
        }
      } else {
        const { approval } = await api.requestApproval(target, { type: "sql", sql });
        store.putApproval(approval);
        store.openApproval(approval.token);
      }
    } catch (e) {
      setFailure(errorOf(e));
      // 这次没跑成：上一次的结果不再留着，免得被当成这次的结果
      setResults(null);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void run();
      return;
    }
    // Tab 缩进两格，不然焦点一下就跳走了
    if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart, selectionEnd, value } = el;
      store.setSql(`${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = selectionStart + 2;
      });
    }
  };

  const where = place(conn, nav);

  return (
    <div className="sqlview">
      <div className="rowline">
        <code className="mono muted clip" title={where}>
          {where}
        </code>
        <span className="spacer" />
        <Button variant="primary" icon={busy ? <Spinner size={14} /> : <Play size={14} aria-hidden="true" />} disabled={busy} onClick={() => void run()}>
          {busy ? "正在运行…" : "运行"}
        </Button>
      </div>
      <textarea
        className="input"
        ref={editor}
        rows={7}
        aria-label="要运行的 SQL"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        placeholder="SELECT * FROM orders LIMIT 50;"
        value={sql}
        onChange={(e) => store.setSql(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="rowline" style={{ flexWrap: "wrap" }}>
        <span className="muted">查询直接运行；会改动数据的语句先让你确认。</span>
        <span className="spacer" />
        <span className="rowline">
          <span className="muted">快捷键</span>
          <kbd className="kbd">{isMac ? "⌘" : "Ctrl"}</kbd>
          <kbd className="kbd">↵</kbd>
        </span>
      </div>
      {failure && <ErrorBox title="这条 SQL 没有执行" error={failure} />}
      {results && <Results list={results.list} ms={results.ms} />}
    </div>
  );
}

function Results({ list, ms }: { list: QueryOut[]; ms: number }) {
  return (
    <div className="sqlresult">
      {list.length === 0 && <Notice>语句执行成功，没有返回数据。</Notice>}
      {list.map((r, i) => {
        // 重名列在行数据里带了序号（a、a_2），表头按第一行的键取
        const columns = r.rows[0] ? Object.keys(r.rows[0]) : r.columns;
        // 整列都是数字的靠右对齐，和表里的数据网格一致
        const numeric = columns.map((c) => {
          const filled = r.rows.filter((row) => row[c] && row[c].k !== "null");
          return filled.length > 0 && filled.every((row) => row[c].k === "num");
        });
        return (
          <div className="stack" style={{ gap: 4 }} key={i}>
            <div className="sqlresult__meta">
              第 {i + 1} 条：{r.rows.length} 行
              {r.truncated ? "，只显示前 100 行，请加条件或 LIMIT" : ""}
              {i === 0 ? `，用时 ${formatDuration(ms)}` : ""}
            </div>
            {r.rows.length > 0 && (
              <div className="grid-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      {columns.map((c, j) => (
                        <th key={c} scope="col" className={numeric[j] ? "num" : undefined}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.map((row, k) => (
                      <tr key={k}>
                        {columns.map((c, j) => (
                          <td key={c} className={numeric[j] ? "num" : undefined} title={cellTitle(row[c])}>
                            {cellText(row[c])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
