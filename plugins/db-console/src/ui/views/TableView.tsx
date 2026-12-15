import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, EllipsisVertical, Eraser, KeyRound, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import type { Cell, ColumnInfo, ConnectionView, TableDetail } from "../../shared/types.ts";
import { cellText, formatCount } from "../../shared/format.ts";
import { dialectOf, isNumericClass } from "../../server/dialect.ts";
import { api, errorOf, type Target } from "../api.ts";
import { confirmAction } from "../Approvals.tsx";
import { AddColumnDialog, CellEditorDialog, CreateTableDialog, InsertRowDialog, RenameColumnDialog } from "../dialogs.tsx";
import { notifyModel } from "../host.ts";
import { useAsync, useDebounced } from "../hooks.ts";
import { store, targetKey, targetOf, useStore } from "../store.ts";
import { Button, Empty, ErrorBox, IconButton, LinkButton, Loading, Menu, MenuItem, MenuSep, Notice, Tag, TextInput, cx } from "../ui.tsx";

const PAGE_SIZE = 50;

/** 确认删除只停 6 秒，避免一直亮着 */
const CONFIRM_MS = 6000;

interface Piece {
  conn: ConnectionView;
  table: string;
  target: Target;
  /** 连接 + 库 + 模式压成的字符串，它变了就要重新取数 */
  tkey: string;
  detail: TableDetail;
}

const isNumeric = (db: ConnectionView["type"], type: string): boolean => isNumericClass(dialectOf(db).classOf(type));

export function TableView({ conn, table }: { conn: ConnectionView; table: string }) {
  const nav = useStore((s) => s.nav);
  const tab = nav.tab;
  const tick = useStore((s) => s.refreshTick);
  const tkey = targetKey(nav);
  const target = useMemo(() => targetOf(nav), [nav]);
  const detail = useAsync(() => api.describe(target, table), [tkey, table, tick]);

  // 每打开一张表告诉对话一次它的结构：用户说"这张表"时模型知道是哪张、有哪些字段
  const told = useRef("");
  useEffect(() => {
    const d = detail.data;
    const key = `${tkey}\u0001${table}`;
    if (!d || told.current === key) return;
    told.current = key;
    const columns = d.columns.map((c) => `${c.name} ${c.type}${c.primaryKey ? " 主键" : ""}`).join("，");
    notifyModel(`用户正在 ZCode 的数据库看板侧栏里查看表 ${d.name}（${d.kind === "view" ? "视图" : "表"}）。字段：${columns}。用户说「这张表」时指的就是它。`);
  }, [detail.data, tkey, table]);

  const d = detail.data;
  const piece: Piece | null = d ? { conn, table, target, tkey, detail: d } : null;

  return (
    <>
      <nav className="viewnav" aria-label="表的内容">
        <button type="button" className="viewnav__tab" aria-current={tab === "data" ? "true" : undefined} onClick={() => store.setTab("data")}>
          数据
        </button>
        <button type="button" className="viewnav__tab" aria-current={tab === "structure" ? "true" : undefined} onClick={() => store.setTab("structure")}>
          结构
        </button>
        <span className="spacer" />
        {d && <TableMenu target={target} table={table} detail={d} db={conn.type} />}
      </nav>
      <div className="content">
        {detail.initial && <Loading label="正在读取表结构" slow={detail.slow} />}
        {detail.error && (
          <ErrorBox
            title={`读不到表「${table}」`}
            error={detail.error}
            onRetry={detail.reload}
            actions={
              <Button variant="ghost" onClick={store.back}>
                返回
              </Button>
            }
          />
        )}
        {piece && tab === "data" && <DataTab key={`${tkey}\u0001${table}`} piece={piece} />}
        {piece && tab === "structure" && <StructureTab piece={piece} />}
      </div>
    </>
  );
}

/* ------------------------------------------------------------ 数据 -- */

function CellValue({ cell }: { cell: Cell | undefined }) {
  if (!cell) return null;
  if (cell.k === "null") return <span className="cell-null">NULL</span>;
  // 带回来的只是开头一部分：用省略号说明后面还有
  if ((cell.k === "str" || cell.k === "obj") && cell.truncated) {
    return (
      <>
        {cell.v}
        <span className="cell-trunc">…</span>
      </>
    );
  }
  return <>{cellText(cell)}</>;
}

function cellTitle(cell: Cell | undefined): string | undefined {
  return cell && (cell.k === "str" || cell.k === "obj") && cell.v.length > 16 ? cell.v : undefined;
}

function DataTab({ piece }: { piece: Piece }) {
  const { conn, table, target, tkey, detail } = piece;
  const tick = useStore((s) => s.refreshTick);
  // 视图不能改；没有主键的 MySQL 表定位不到具体一行，也只能看
  const editable = detail.editable && detail.address !== "none";
  const numeric = useMemo(() => detail.columns.map((c) => isNumeric(conn.type, c.type)), [conn.type, detail]);

  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ col: string; dir: "asc" | "desc" } | null>(null);
  const [q, setQ] = useState("");
  const filter = useDebounced(q.trim(), 300);
  /** 网格里唯一在 Tab 顺序里的单元格；方向键在格子之间移动 */
  const [focus, setFocus] = useState({ r: 0, c: 0 });
  /** 打开编辑框时就把值和定位键定下来，之后数据刷新也不串行 */
  const [editor, setEditor] = useState<{ c: number; cell: Cell; rowKey: Record<string, Cell> } | null>(null);
  const [confirm, setConfirm] = useState<{ r: number; rowKey: Record<string, Cell> } | null>(null);
  const [inserting, setInserting] = useState(false);
  const grid = useRef<HTMLTableElement>(null);

  const rows = useAsync(
    () => api.readRows(target, table, { page, pageSize: PAGE_SIZE, sort: sort?.col ?? null, dir: sort?.dir ?? "asc", filter: filter || null }),
    [tkey, table, page, sort?.col, sort?.dir, filter, tick],
  );

  // 删掉一些行之后，当前页可能已经不存在了
  useEffect(() => {
    const total = rows.data?.total;
    if (total === undefined) return;
    const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > last) setPage(last);
  }, [rows.data, page]);

  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(null), CONFIRM_MS);
    return () => clearTimeout(t);
  }, [confirm]);

  const data = rows.data;
  const columns = data?.columns ?? detail.columns.map((c) => ({ name: c.name, type: c.type }));
  const rowCount = data?.rows.length ?? 0;
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // 焦点落在的格子已经不在这一页上时，退到第一格，保证键盘能进来
  const fr = Math.min(focus.r, Math.max(0, rowCount - 1));
  const fc = Math.min(focus.c, Math.max(0, columns.length - 1));

  const canEdit = (c: number): boolean => editable && !detail.columns[c]?.primaryKey && !detail.columns[c]?.autoIncrement;

  const toggleSort = (name: string) => {
    setSort((s) => (s?.col !== name ? { col: name, dir: "asc" } : s.dir === "asc" ? { col: name, dir: "desc" } : null));
    setPage(1);
  };

  const move = (r: number, c: number) => grid.current?.querySelector<HTMLElement>(`[data-cell="${r},${c}"]`)?.focus();

  const onKey = (e: KeyboardEvent<HTMLElement>, r: number, c: number) => {
    if ((e.key === "Enter" || e.key === "F2") && canEdit(c)) {
      e.preventDefault();
      const cell = data?.rows[r]?.[columns[c]?.name ?? ""];
      const rowKey = data?.keys[r];
      if (cell && rowKey) setEditor({ c, cell, rowKey });
      return;
    }
    const maxC = columns.length - 1;
    const next: Record<string, [number, number]> = {
      ArrowRight: [r, Math.min(maxC, c + 1)],
      ArrowLeft: [r, Math.max(0, c - 1)],
      ArrowDown: [Math.min(rowCount - 1, r + 1), c],
      ArrowUp: [Math.max(0, r - 1), c],
      Home: [r, 0],
      End: [r, maxC],
    };
    const to = next[e.key];
    if (!to) return;
    e.preventDefault();
    move(to[0], to[1]);
  };

  const doDelete = async () => {
    const rowKey = confirm?.rowKey;
    setConfirm(null);
    if (!rowKey) return;
    try {
      const out = await api.deleteRow(target, table, rowKey);
      store.toast(`已删除 ${out.affected} 行`, "success");
      rows.reload();
    } catch (e) {
      const err = errorOf(e);
      store.toast(err.message, "error", err.detail);
    }
  };

  const countText = !data
    ? ""
    : total === 0
      ? filter
        ? `没有包含「${filter}」的行`
        : "这张表还没有数据"
      : `第 ${(page - 1) * PAGE_SIZE + 1}–${(page - 1) * PAGE_SIZE + rowCount} 行，共 ${formatCount(total)} 行`;

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <span className="search">
          <Search size={14} aria-hidden="true" />
          <TextInput
            type="search"
            aria-label="按关键字筛选"
            placeholder="在整张表里筛选"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </span>
        {/* 表能改的话，顶部也放一个"新增一行"，不用翻到几十行数据的下面去找 */}
        {editable && (
          <IconButton label="新增一行" onClick={() => setInserting(true)}>
            <Plus size={16} />
          </IconButton>
        )}
        <span className="pager">
          <IconButton label="上一页" disabled={page <= 1 || rows.loading} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft size={16} />
          </IconButton>
          <span>
            第 {page} / {pages} 页
          </span>
          <IconButton label="下一页" disabled={page >= pages || rows.loading} onClick={() => setPage((p) => p + 1)}>
            <ChevronRight size={16} />
          </IconButton>
        </span>
      </div>

      {!editable && (
        <Notice tone={detail.kind === "view" ? "info" : "warn"}>
          {detail.kind === "view"
            ? "这是视图，只能查看。要改数据请到它的来源表去改。"
            : "这张表没有主键，没法定位到具体某一行，所以只能查看。想在这里修改，先给它加一个主键。"}
        </Notice>
      )}
      {rows.error && <ErrorBox title={data ? "这次没刷新成，下面是上一次读到的数据" : "读不到这张表的数据"} error={rows.error} onRetry={rows.reload} />}

      <div className="grid-wrap">
        <table className="data" ref={grid} role="grid" aria-rowcount={data ? total : undefined} aria-label={`${table} 的数据`}>
          <thead>
            <tr role="row">
              {columns.map((col, c) => {
                const active = sort?.col === col.name;
                return (
                  <th
                    key={col.name}
                    scope="col"
                    role="columnheader"
                    aria-sort={active ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
                    className={numeric[c] ? "num" : undefined}
                  >
                    <button type="button" className="thbtn" onClick={() => toggleSort(col.name)} title={`按 ${col.name} 排序`}>
                      {detail.columns[c]?.primaryKey && <KeyRound size={12} aria-label="主键" />}
                      <span>{col.name}</span>
                      {active &&
                        (sort?.dir === "asc" ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
                    </button>
                  </th>
                );
              })}
              {editable && (
                <th scope="col" role="columnheader" className="act">
                  <span className="sr-only">删除行</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.initial &&
              Array.from({ length: 8 }, (_, r) => (
                <tr key={`s${r}`} aria-hidden="true">
                  {columns.map((col, c) => (
                    <td key={col.name} className={numeric[c] ? "num" : undefined}>
                      <span className="skeleton" style={{ display: "block", width: 56 + ((r * 37 + c * 53) % 96), height: 12 }} />
                    </td>
                  ))}
                </tr>
              ))}
            {data?.rows.map((row, r) => {
              const n = (page - 1) * PAGE_SIZE + r + 1;
              return (
                <tr key={r} role="row">
                  {columns.map((col, c) => {
                    const cell = row[col.name];
                    const open = canEdit(c);
                    return (
                      <td
                        key={col.name}
                        role="gridcell"
                        data-cell={`${r},${c}`}
                        tabIndex={fr === r && fc === c ? 0 : -1}
                        className={cx(numeric[c] && "num", open && "is-editable")}
                        title={cellTitle(cell)}
                        onFocus={() => setFocus({ r, c })}
                        onKeyDown={(e) => onKey(e, r, c)}
                        onDoubleClick={() => {
                          const rowKey = data.keys[r];
                          if (open && cell && rowKey) setEditor({ c, cell, rowKey });
                        }}
                      >
                        <CellValue cell={cell} />
                      </td>
                    );
                  })}
                  {editable && (
                    <td className="act">
                      {confirm?.r === r ? (
                        <span className="rowconfirm">
                          <Button size="sm" variant="danger-solid" onClick={() => void doDelete()}>
                            确认删除
                          </Button>
                          <IconButton label="取消删除" onClick={() => setConfirm(null)}>
                            <X size={14} />
                          </IconButton>
                        </span>
                      ) : (
                        <IconButton
                          label={`删除第 ${n} 行`}
                          disabled={confirm !== null}
                          onClick={() => {
                            const rowKey = data.keys[r];
                            if (rowKey) setConfirm({ r, rowKey });
                          }}
                        >
                          <Trash2 size={14} />
                        </IconButton>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.slow && rows.initial && (
          <div className="slow" style={{ padding: 12 }}>
            查询比平时慢，还在等数据库回应。
          </div>
        )}
      </div>
      {data && rowCount === 0 && (
        <Empty
          title={filter ? `没有包含「${filter}」的行` : "这张表还没有数据"}
          actions={
            filter ? (
              <Button onClick={() => setQ("")}>清除筛选</Button>
            ) : editable ? (
              <Button variant="primary" icon={<Plus size={15} aria-hidden="true" />} onClick={() => setInserting(true)}>
                新增一行
              </Button>
            ) : undefined
          }
        >
          {filter ? "换个关键字试试。筛选会在所有文字字段里找。" : editable ? "添加第一行数据。" : undefined}
        </Empty>
      )}

      <div className="toolbar">
        <span className="muted num">{countText}</span>
        <span className="spacer" />
        {editable && (
          <Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setInserting(true)}>
            新增一行
          </Button>
        )}
        <span className="muted">双击格子修改，方向键移动</span>
      </div>

      {editor && (
        <CellEditorDialog
          target={target}
          db={conn.type}
          table={table}
          column={detail.columns[editor.c] ?? detail.columns[0]}
          cell={editor.cell}
          rowKey={editor.rowKey}
          onClose={() => setEditor(null)}
          onDone={() => {
            setEditor(null);
            rows.reload();
          }}
        />
      )}
      {inserting && (
        <InsertRowDialog
          target={target}
          db={conn.type}
          table={table}
          detail={detail}
          onClose={() => setInserting(false)}
          onDone={() => {
            setInserting(false);
            setPage(1);
            rows.reload();
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------ 结构 -- */

function StructureTab({ piece }: { piece: Piece }) {
  const { conn, table, target, detail } = piece;
  const [dialog, setDialog] = useState<{ kind: "add" } | { kind: "rename"; column: ColumnInfo } | null>(null);

  const changed = () => store.refresh();

  return (
    <>
      <section className="section" aria-labelledby="cols-title">
        <div className="section__head">
          <h2 className="section__title" id="cols-title">
            字段
          </h2>
          {detail.editable && (
            <Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setDialog({ kind: "add" })}>
              加字段
            </Button>
          )}
        </div>
        <div className="grid-wrap">
          <table className="data struct" aria-label={`${table} 的字段`}>
            <thead>
              <tr>
                <th scope="col">字段</th>
                <th scope="col">类型</th>
                <th scope="col">约束与引用</th>
                {detail.editable && (
                  <th scope="col" className="act">
                    <span className="sr-only">操作</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {detail.columns.map((c) => {
                const fk = detail.foreignKeys.find((f) => f.column === c.name);
                return (
                  <tr key={c.name}>
                    <td>
                      <span className="rowline">
                        {c.primaryKey && <KeyRound size={13} aria-label="主键" />}
                        <span className="mono">{c.name}</span>
                      </span>
                    </td>
                    <td>
                      <span className="mono muted">{c.type}</span>
                    </td>
                    <td>
                      <span className="tags">
                        {c.primaryKey && <Tag>主键</Tag>}
                        {c.autoIncrement && <Tag>自增</Tag>}
                        {!c.primaryKey && (c.nullable ? <Tag>可空</Tag> : <Tag>必填</Tag>)}
                        {c.default && (
                          <span className="tag" title={`默认值 ${c.default}`}>
                            默认 <span className="mono clip">{c.default}</span>
                          </span>
                        )}
                        {fk && (
                          <LinkButton onClick={() => store.openTable(fk.refTable)}>
                            <ArrowRight size={13} aria-hidden="true" />
                            <span className="mono">
                              {fk.refTable}.{fk.refColumn}
                            </span>
                          </LinkButton>
                        )}
                      </span>
                    </td>
                    {detail.editable && (
                      <td className="act">
                        <span className="rowline">
                          <IconButton label={`给字段 ${c.name} 改名`} onClick={() => setDialog({ kind: "rename", column: c })}>
                            <Pencil size={15} />
                          </IconButton>
                          <IconButton
                            label={`删除字段 ${c.name}`}
                            onClick={() => void confirmAction(target, { type: "dropColumn", table, column: c.name })}
                          >
                            <Trash2 size={15} />
                          </IconButton>
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {detail.incoming.length > 0 && (
        <section className="section" aria-labelledby="incoming-title">
          <h2 className="section__title" id="incoming-title">
            被这些字段引用
          </h2>
          <ul className="stack" style={{ gap: 2 }}>
            {detail.incoming.map((f) => (
              <li key={`${f.table}.${f.column}`}>
                <LinkButton onClick={() => store.openTable(f.table)}>
                  <ArrowRight size={13} aria-hidden="true" style={{ rotate: "180deg" }} />
                  <span className="mono">
                    {f.table}.{f.column}
                  </span>
                  <span className="muted">引用</span>
                  <span className="mono">{table}.{f.refColumn}</span>
                </LinkButton>
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.address !== "pk" && (
        <section className="section" aria-labelledby="how-title">
          <h2 className="section__title" id="how-title">
            怎么定位一行
          </h2>
          <div className="muted">
            {detail.address === "rowid" && "这张表没有主键，按 SQLite 内部的行号定位。行号在数据库整理文件后可能变化，改之前请先刷新。"}
            {detail.address === "ctid" && "这张表没有主键，按 PostgreSQL 内部的物理位置定位。位置在数据更新后可能变化，改之前请先刷新。"}
            {detail.address === "none" && (detail.kind === "view" ? "视图没有行的概念，只能查看。" : "没有主键，也没法按内部行号定位，所以只能查看。")}
          </div>
        </section>
      )}

      {dialog?.kind === "add" && (
        <AddColumnDialog
          target={target}
          db={conn.type}
          table={table}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            changed();
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <RenameColumnDialog
          target={target}
          table={table}
          column={dialog.column.name}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            changed();
          }}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------ 表操作 -- */

function TableMenu({ target, table, detail, db }: { target: Target; table: string; detail: TableDetail; db: ConnectionView["type"] }) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Menu label="表操作" align="right" triggerClass="iconbtn" trigger={<EllipsisVertical size={18} />}>
        {(close) => (
          <>
            <MenuItem
              icon={<Plus size={16} />}
              onSelect={() => {
                close();
                setCreating(true);
              }}
            >
              新建表…
            </MenuItem>
            {detail.editable && (
              <>
                <MenuSep />
                <MenuItem
                  danger
                  icon={<Eraser size={16} />}
                  onSelect={() => {
                    close();
                    void confirmAction(target, { type: "truncateTable", table });
                  }}
                >
                  清空表 {table}…
                </MenuItem>
                <MenuItem
                  danger
                  icon={<Trash2 size={16} />}
                  onSelect={() => {
                    close();
                    void confirmAction(target, { type: "dropTable", table });
                  }}
                >
                  删除表 {table}…
                </MenuItem>
              </>
            )}
          </>
        )}
      </Menu>
      {creating && (
        <CreateTableDialog
          target={target}
          db={db}
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            store.refresh();
            store.openTable(name);
          }}
        />
      )}
    </>
  );
}
