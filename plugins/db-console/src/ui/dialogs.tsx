import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Cell, ColumnDef, ColumnInfo, DbType, DefaultKind, GenericType, TableDetail } from "../shared/types.ts";
import { dialectOf } from "../server/dialect.ts";
import { api, errorOf, type ApiError, type Target } from "./api.ts";
import { store } from "./store.ts";
import { Button, Checkbox, Dialog, Field, IconButton, Notice, Select, TextInput } from "./ui.tsx";

/* ------------------------------------------------------------ 字段定义 -- */

const TYPES: GenericType[] = ["integer", "bigint", "smallint", "real", "decimal", "text", "varchar", "boolean", "date", "datetime", "timestamp", "time", "json", "blob", "uuid"];

const TYPE_LABEL: Record<GenericType, string> = {
  integer: "整数",
  bigint: "大整数",
  smallint: "小整数",
  real: "浮点小数",
  decimal: "定点小数",
  text: "长文本",
  varchar: "限长文本",
  boolean: "是否（布尔）",
  date: "日期",
  datetime: "日期时间",
  timestamp: "带时区的时间戳",
  time: "时间",
  json: "JSON",
  blob: "二进制",
  uuid: "UUID",
};

const DATE_TYPES = new Set<GenericType>(["date", "datetime", "timestamp", "time"]);

/** 默认值只能从这几样里选：不接收任意表达式，免得默认值里藏进一段 SQL */
function defaultOptions(type: GenericType, db: DbType): Array<{ value: DefaultKind; label: string }> {
  const opts: Array<{ value: DefaultKind; label: string }> = [{ value: "none", label: "无" }];
  if (DATE_TYPES.has(type)) opts.push({ value: "now", label: "当前时间" });
  if (type === "uuid" && db === "postgres") opts.push({ value: "uuid", label: "自动生成" });
  opts.push({ value: "value", label: "自定义" });
  return opts;
}

/** 与服务端同一条规则 */
const IDENT = /^[\p{L}_][\p{L}\p{N}_$]{0,62}$/u;
const IDENT_ERROR = "只能用文字、数字和下划线，且不能以数字开头，最多 63 个字符。";

export interface ColRow extends ColumnDef {
  /** 只给界面区分行用，不发给服务端 */
  key: number;
}

let keySeq = 0;

const blankColumn = (): ColRow => ({
  key: ++keySeq,
  name: "",
  type: "varchar",
  length: 255,
  precision: 10,
  scale: 2,
  nullable: true,
  primaryKey: false,
  defaultKind: "none",
  defaultText: null,
});

/** 发给服务端之前整理一遍：用不到的参数清掉，默认值与类型对不上就归零 */
function toDef(c: ColRow, db: DbType): ColumnDef {
  const kindOk = defaultOptions(c.type, db).some((o) => o.value === c.defaultKind);
  return {
    name: c.name.trim(),
    type: c.type,
    length: c.type === "varchar" ? c.length ?? 255 : null,
    precision: c.type === "decimal" ? c.precision ?? 10 : null,
    scale: c.type === "decimal" ? c.scale ?? 2 : null,
    nullable: c.nullable,
    primaryKey: c.primaryKey,
    defaultKind: kindOk ? c.defaultKind : "none",
    defaultText: kindOk && c.defaultKind === "value" ? c.defaultText ?? "" : null,
  };
}

const isPositive = (n: number | null): boolean => n !== null && Number.isInteger(n) && n >= 1;

function colError(c: ColRow): string | null {
  if (!c.name.trim()) return "请填写字段名。";
  if (!IDENT.test(c.name.trim())) return IDENT_ERROR;
  if (c.type === "varchar" && !isPositive(c.length)) return "最长字符数要是正整数。";
  if (c.type === "decimal" && !isPositive(c.precision)) return "总位数要是正整数。";
  if (c.type === "decimal" && !(c.scale !== null && Number.isInteger(c.scale) && c.scale >= 0)) return "小数位要是 0 或正整数。";
  if (c.defaultKind === "value" && !(c.defaultText ?? "").trim()) return "请填写默认值，或者把默认值改回「无」。";
  return null;
}

interface ColEditorProps {
  col: ColRow;
  db: DbType;
  number: number;
  error?: string | null;
  withPk: boolean;
  canRemove: boolean;
  onChange: (c: ColRow) => void;
  onRemove: () => void;
}

function ColEditor({ col, db, number, error, withPk, canRemove, onChange, onRemove }: ColEditorProps) {
  const patch = (p: Partial<ColRow>) => onChange({ ...col, ...p });
  return (
    <fieldset className="colcard">
      <legend>字段 {number}</legend>
      <div className="form">
        <Field label="名称" error={error}>
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} className="mono" value={col.name} placeholder="如 amount" onChange={(e) => patch({ name: e.target.value })} />
          )}
        </Field>
        <Field label="类型">
          {({ id }) => (
            <Select
              id={id}
              value={col.type}
              onChange={(e) => {
                const type = e.target.value as GenericType;
                const kindOk = defaultOptions(type, db).some((o) => o.value === col.defaultKind);
                patch(kindOk ? { type } : { type, defaultKind: "none", defaultText: null });
              }}
            >
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {col.type === "varchar" && (
          <Field label="最长字符数">
            {({ id }) => <TextInput id={id} className="num" inputMode="numeric" value={col.length ?? ""} onChange={(e) => patch({ length: e.target.value === "" ? null : Number(e.target.value) })} />}
          </Field>
        )}
        {col.type === "decimal" && (
          <>
            <Field label="总位数">
              {({ id }) => <TextInput id={id} className="num" inputMode="numeric" value={col.precision ?? ""} onChange={(e) => patch({ precision: e.target.value === "" ? null : Number(e.target.value) })} />}
            </Field>
            <Field label="小数位">
              {({ id }) => <TextInput id={id} className="num" inputMode="numeric" value={col.scale ?? ""} onChange={(e) => patch({ scale: e.target.value === "" ? null : Number(e.target.value) })} />}
            </Field>
          </>
        )}
        <Field label="默认值">
          {({ id }) => (
            <Select id={id} value={col.defaultKind} onChange={(e) => patch({ defaultKind: e.target.value as DefaultKind })}>
              {defaultOptions(col.type, db).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {col.defaultKind === "value" && (
          <Field label="默认值" error={error}>
            {({ id, describedBy, invalid }) => (
              <TextInput id={id} describedBy={describedBy} invalid={invalid} className="mono" value={col.defaultText ?? ""} onChange={(e) => patch({ defaultText: e.target.value })} />
            )}
          </Field>
        )}
      </div>
      <div className="rowline" style={{ flexWrap: "wrap" }}>
        <Checkbox label="允许为空" checked={col.primaryKey ? false : col.nullable} disabled={col.primaryKey} onChange={(e) => patch({ nullable: e.target.checked })} />
        {withPk && <Checkbox label="主键" checked={col.primaryKey} onChange={(e) => patch({ primaryKey: e.target.checked })} />}
        <span className="spacer" />
        {canRemove && (
          <IconButton label={`删除字段 ${number}`} onClick={onRemove}>
            <Trash2 size={15} />
          </IconButton>
        )}
      </div>
    </fieldset>
  );
}

/* ------------------------------------------------------------ 新建表 -- */

export function CreateTableDialog({ target, db, onClose, onCreated }: { target: Target; db: DbType; onClose: () => void; onCreated: (table: string) => void }) {
  const [table, setTable] = useState("");
  const [autoPk, setAutoPk] = useState(true);
  const [cols, setCols] = useState<ColRow[]>([blankColumn()]);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const tableError = tried && !IDENT.test(table.trim()) ? `表名${IDENT_ERROR}` : null;
  const colErrors = cols.map((c) => (tried ? colError(c) : null));
  // 字段名重复：标在后出现的那个上
  const seen = new Set<string>();
  const dupErrors = cols.map((c) => {
    const n = c.name.trim();
    if (!n || !seen.has(n)) {
      seen.add(n);
      return null;
    }
    return `字段名「${n}」重复了。`;
  });
  const invalid = Boolean(tableError) || colErrors.some(Boolean) || dupErrors.some(Boolean);

  const submit = async () => {
    setTried(true);
    if (invalid) return;
    setBusy(true);
    setFailure(null);
    try {
      const columns = cols.map((c) => ({ ...toDef(c, db), primaryKey: autoPk ? false : c.primaryKey }));
      const out = await api.createTable(target, { table: table.trim(), columns, autoIncrementPk: autoPk });
      store.toast(`已新建表 ${out.table}`, "success");
      onCreated(out.table);
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      wide
      title="新建表"
      onClose={onClose}
      onSubmit={() => void submit()}
      failure={failure}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在创建…" : "创建表"}
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="表名" error={tableError}>
          {({ id, describedBy, invalid: bad }) => (
            <TextInput id={id} data-autofocus describedBy={describedBy} invalid={bad} className="mono" value={table} placeholder="如 orders" onChange={(e) => setTable(e.target.value)} />
          )}
        </Field>
      </div>
      <Checkbox label="自动加上自增主键 id" hint="最常见的情况：每行一个自动递增的整数编号。要自己指定主键时再关掉它。" checked={autoPk} onChange={(e) => setAutoPk(e.target.checked)} />
      <div className="stack">
        {cols.map((c, i) => (
          <ColEditor
            key={c.key}
            col={c}
            db={db}
            number={i + 1}
            error={colErrors[i] ?? dupErrors[i]}
            withPk={!autoPk}
            canRemove={cols.length > 1}
            onChange={(next) => setCols(cols.map((x) => (x.key === c.key ? next : x)))}
            onRemove={() => setCols(cols.filter((x) => x.key !== c.key))}
          />
        ))}
        <div>
          <Button icon={<Plus size={15} aria-hidden="true" />} onClick={() => setCols([...cols, blankColumn()])}>
            再加一个字段
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------ 加字段 -- */

export function AddColumnDialog({ target, db, table, onClose, onDone }: { target: Target; db: DbType; table: string; onClose: () => void; onDone: () => void }) {
  const [col, setCol] = useState<ColRow>(blankColumn());
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const error = tried ? colError(col) : null;

  const submit = async () => {
    setTried(true);
    if (error) return;
    setBusy(true);
    setFailure(null);
    try {
      const out = await api.addColumn(target, table, { ...toDef(col, db), primaryKey: false });
      store.toast(`已给 ${table} 加上字段 ${out.column}`, "success");
      onDone();
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`给 ${table} 加字段`}
      onClose={onClose}
      onSubmit={() => void submit()}
      failure={failure}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在添加…" : "添加字段"}
          </Button>
        </>
      }
    >
      <ColEditor col={col} db={db} number={1} error={error} withPk={false} canRemove={false} onChange={setCol} onRemove={() => {}} />
    </Dialog>
  );
}

/* ------------------------------------------------------------ 改字段名 -- */

export function RenameColumnDialog({ target, table, column, onClose, onDone }: { target: Target; table: string; column: string; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(column);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const error = tried && !IDENT.test(to.trim()) ? `字段名${IDENT_ERROR}` : tried && to.trim() === column ? "新名字和原来一样。" : null;

  const submit = async () => {
    setTried(true);
    if (error) return;
    setBusy(true);
    setFailure(null);
    try {
      await api.renameColumn(target, table, column, to.trim());
      store.toast(`字段已改名为 ${to.trim()}`, "success");
      onDone();
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="改字段名"
      onClose={onClose}
      onSubmit={() => void submit()}
      failure={failure}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在保存…" : "保存"}
          </Button>
        </>
      }
    >
      <Field label={`${table}.${column} 改名为`} error={error}>
        {({ id, describedBy, invalid }) => (
          <TextInput id={id} data-autofocus describedBy={describedBy} invalid={invalid} className="mono" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
        )}
      </Field>
    </Dialog>
  );
}

/* ------------------------------------------------------------ 改单元格 -- */

/** 单元格里的值变成输入框里的文字 */
function cellText(cell: Cell): string {
  switch (cell.k) {
    case "num":
    case "str":
    case "dt":
    case "obj":
    case "bin":
      return String(cell.v);
    case "bool":
      return cell.v ? "true" : "false";
    default:
      return "";
  }
}

/** 用户填文字时的提示 */
function inputHint(db: DbType, type: string): string {
  switch (dialectOf(db).classOf(type)) {
    case "boolean":
      return "";
    case "json":
      return "要填合法的 JSON。";
    case "binary":
      return "要填 base64 编码的文本。";
    case "integer":
    case "decimal":
      return "要填数字。";
    case "date":
      return db === "sqlite" ? "按 2026-05-06 07:08:09 这样的格式填。" : "按数据库认得的日期格式填，如 2026-05-06 07:08:09。";
    default:
      return "";
  }
}

export function CellEditorDialog({
  target,
  db,
  table,
  column,
  cell,
  rowKey,
  onClose,
  onDone,
}: {
  target: Target;
  db: DbType;
  table: string;
  column: ColumnInfo;
  cell: Cell;
  /** 这一行的定位键，原样带回 */
  rowKey: Record<string, Cell>;
  onClose: () => void;
  onDone: () => void;
}) {
  const cls = dialectOf(db).classOf(column.type);
  const isBool = cls === "boolean";
  const [text, setText] = useState(() => {
    if (isBool && cell.k === "num") return Number(cell.v) ? "true" : "false";
    return cellText(cell);
  });
  const [isNull, setIsNull] = useState(cell.k === "null");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);

  // 只带回了一部分的值不能在这里改：保存会把后面的内容弄丢
  const partial = (cell.k === "str" || cell.k === "obj") ? Boolean(cell.truncated) : cell.k === "bin" && cell.size > 48;

  const save = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await api.updateRow(target, table, rowKey, { [column.name]: isNull ? null : text });
      onDone();
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  const hint = inputHint(db, column.type);
  const showInput = !isNull && !partial;

  return (
    <Dialog
      title={`修改 ${table}.${column.name}`}
      onClose={onClose}
      onSubmit={() => void save()}
      failure={failure}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || partial}>
            {busy ? "正在保存…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="dlg__desc">
        类型 <span className="mono">{column.type}</span>
        {column.nullable ? "" : "，必填"}
      </div>
      {partial ? (
        <Notice tone="warn">这个值很长，面板里只带回了开头一部分。在这里保存会把后面的内容弄丢，请到 SQL 控制台里修改。</Notice>
      ) : (
        <>
          {column.nullable && <Checkbox label="设为空值（NULL）" checked={isNull} onChange={(e) => setIsNull(e.target.checked)} />}
          <Field label="新值" hint={hint}>
            {({ id, describedBy }) =>
              showInput &&
              (isBool ? (
                <Select id={id} describedBy={describedBy} value={text} onChange={(e) => setText(e.target.value)}>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </Select>
              ) : (
                <TextInput
                  id={id}
                  data-autofocus
                  describedBy={describedBy}
                  className="mono"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  spellCheck={false}
                />
              ))
            }
          </Field>
        </>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------ 新增一行 -- */

/** 空着不填的字段不会出现在 INSERT 里，由数据库用默认值或留空 */
function pickValues(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""));
}

export function InsertRowDialog({ target, db, table, detail, onClose, onDone }: { target: Target; db: DbType; table: string; detail: TableDetail; onClose: () => void; onDone: () => void }) {
  const columns = detail.columns.filter((c) => !c.autoIncrement);
  // 没有默认值又必须填的第一个字段，打开时焦点落在它上面
  const firstRequired = columns.find((c) => !c.nullable && !c.default)?.name ?? columns[0]?.name;
  const [values, setValues] = useState<Record<string, string>>({});
  const [emptyError, setEmptyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const submit = async () => {
    const picked = pickValues(values);
    if (!Object.keys(picked).length) {
      setEmptyError("至少要填一个字段。");
      return;
    }
    setEmptyError(null);
    setBusy(true);
    setFailure(null);
    try {
      await api.insertRow(target, table, picked);
      store.toast(`已在 ${table} 里新增一行`, "success");
      onDone();
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      wide
      title={`在 ${table} 里新增一行`}
      onClose={onClose}
      failure={failure}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在写入…" : "新增"}
          </Button>
        </>
      }
    >
      <div className="dlg__desc">空着的字段不填写，交给数据库用默认值处理。</div>
      <div className="form">
        {columns.map((c) => {
          const cls = dialectOf(db).classOf(c.type);
          return (
            <Field key={c.name} label={c.name} hint={[c.type, c.default ? `默认值 ${c.default}` : "", inputHint(db, c.type)].filter(Boolean).join(" · ")}>
              {({ id, describedBy }) =>
                cls === "boolean" ? (
                  <Select id={id} describedBy={describedBy} value={values[c.name] ?? ""} onChange={(e) => setValues({ ...values, [c.name]: e.target.value })}>
                    <option value="">不填</option>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </Select>
                ) : (
                  <TextInput
                    id={id}
                    data-autofocus={c.name === firstRequired ? true : undefined}
                    describedBy={describedBy}
                    className="mono"
                    inputMode={cls === "integer" || cls === "decimal" ? "decimal" : undefined}
                    value={values[c.name] ?? ""}
                    onChange={(e) => setValues({ ...values, [c.name]: e.target.value })}
                    spellCheck={false}
                  />
                )
              }
            </Field>
          );
        })}
      </div>
      {emptyError && (
        <div className="field__error" role="alert">
          {emptyError}
        </div>
      )}
    </Dialog>
  );
}
