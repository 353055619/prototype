import { useState } from "react";
import { CircleAlert, CircleCheck, HardDrive, Pencil, PlugZap, Plus, Trash2 } from "lucide-react";
import type { ConnectionView, DbType } from "../../shared/types.ts";
import { formatBytes, tailPath } from "../../shared/format.ts";
import { api, errorOf, type ApiError, type DiscoveredFile, type SaveConnectionInput } from "../api.ts";
import { TYPE_NAME, DbTypeIcon } from "../dbtype.tsx";
import { useAsync } from "../hooks.ts";
import { store, useStore } from "../store.ts";
import { Button, Checkbox, Dialog, Empty, ErrorBox, Field, IconButton, Segmented, Spinner, TextInput, type SegOption } from "../ui.tsx";

const NO_CONNECTIONS: ConnectionView[] = [];

const TYPE_OPTIONS: SegOption<DbType>[] = [
  { value: "sqlite", label: "SQLite" },
  { value: "postgres", label: "PostgreSQL" },
  { value: "mysql", label: "MySQL" },
];

type Test = { status: "checking" } | { status: "ok"; text: string } | { status: "bad"; error: ApiError };

/** 连接指向哪里：一行说得清的文字 */
function targetText(c: ConnectionView): string {
  if (c.type === "sqlite") return c.path ?? "";
  return `${c.host}:${c.port}${c.database ? `/${c.database}` : ""}   ${c.user ?? ""}`;
}

/** PostgreSQL 报的是"18.1 (Debian …)"这种，只留版本号 */
function shortVersion(version: string): string {
  return version.split(" (")[0] || version;
}

function fileDate(iso: string): string {
  return new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
}

function stripExt(name: string): string {
  return name.replace(/\.(db|sqlite|sqlite3)$/i, "");
}

function TestLine({ test }: { test: Test | undefined }) {
  if (!test) return null;
  if (test.status === "checking") return <span className="statusline">正在测试…</span>;
  if (test.status === "ok") {
    return (
      <span className="statusline statusline--ok">
        <CircleCheck size={13} aria-hidden="true" />
        {test.text}
      </span>
    );
  }
  return (
    <span className="statusline statusline--bad" title={test.error.detail}>
      <CircleAlert size={13} aria-hidden="true" />
      <span className="clip">{test.error.message}</span>
    </span>
  );
}

export function ConnectionsView() {
  const formOpen = useStore((s) => s.connFormOpen);
  return <div className="content">{formOpen ? <ConnectionForm /> : <ConnectionList />}</div>;
}

/* ------------------------------------------------------------ 列表 -- */

function ConnectionList() {
  const connections = useStore((s) => s.connections) ?? NO_CONNECTIONS;
  const activeId = useStore((s) => s.nav.conn);
  const [tests, setTests] = useState<Record<string, Test>>({});
  const [deleting, setDeleting] = useState<ConnectionView | null>(null);
  const files = useAsync(() => api.discoverSqlite(), [], true);

  const test = async (c: ConnectionView) => {
    setTests((s) => ({ ...s, [c.id]: { status: "checking" } }));
    try {
      const r = await api.testConnection({ connection: c.id });
      setTests((s) => ({ ...s, [c.id]: { status: "ok", text: `连接正常 · ${shortVersion(r.version)} · ${r.latencyMs} 毫秒` } }));
    } catch (e) {
      setTests((s) => ({ ...s, [c.id]: { status: "bad", error: errorOf(e) } }));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      store.setConnections((await api.deleteConnection(deleting.id)).connections);
      store.toast(`已删除连接「${deleting.name}」`);
    } catch (e) {
      store.toast("没能删除这个连接", "error", errorOf(e).message);
    }
    setDeleting(null);
  };

  if (connections.length === 0) {
    return (
      <>
        <Empty
          title="连接一个数据库，开始使用"
          actions={
            <Button variant="primary" icon={<Plus size={15} aria-hidden="true" />} onClick={store.openNewConnectionForm}>
              新建连接
            </Button>
          }
        >
          可以选一个 SQLite 文件，或者填上 PostgreSQL、MySQL 的地址和账号。密码存在系统钥匙串里，不会写进任何文件。
        </Empty>
        <DiscoveredFiles files={files} connections={connections} />
      </>
    );
  }

  return (
    <>
      <section className="section" aria-labelledby="conn-title">
        <div className="section__head">
          <h2 className="section__title" id="conn-title">
            已保存的连接
          </h2>
          <span className="muted num">{connections.length}</span>
        </div>
        <div className="rows">
          {connections.map((c) => {
            const t = tests[c.id];
            const checking = t?.status === "checking";
            return (
              <div className="row" key={c.id}>
                <span className="row__icon">
                  <DbTypeIcon type={c.type} />
                </span>
                <button type="button" className="row__main" onClick={() => store.useConnection(c.id)} aria-label={`打开 ${c.name}`}>
                  <span className="row__title">
                    <span className="row__name clip">{c.name}</span>
                    {activeId === c.id && <span className="tag tag--ok">使用中</span>}
                    <span className="tag">{TYPE_NAME[c.type]}</span>
                  </span>
                  <span className="row__meta clip" title={targetText(c)}>
                    {c.type === "sqlite" ? tailPath(c.path ?? "") : targetText(c)}
                  </span>
                  {t && <TestLine test={t} />}
                </button>
                <span className="row__actions">
                  <IconButton label={checking ? `正在测试 ${c.name}` : `测试 ${c.name}`} disabled={checking} onClick={() => void test(c)}>
                    <span className={checking ? "spin" : undefined} aria-hidden="true">
                      <PlugZap size={16} />
                    </span>
                  </IconButton>
                  <IconButton label={`编辑 ${c.name}`} onClick={() => store.openEditConnection(c.id)}>
                    <Pencil size={16} />
                  </IconButton>
                  <IconButton label={`删除连接 ${c.name}`} onClick={() => setDeleting(c)}>
                    <Trash2 size={16} />
                  </IconButton>
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <DiscoveredFiles files={files} connections={connections} />

      {deleting && (
        <Dialog
          alert
          title={`删除连接「${deleting.name}」？`}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button data-autofocus onClick={() => setDeleting(null)}>
                取消
              </Button>
              <Button variant="danger-solid" onClick={() => void remove()}>
                删除连接
              </Button>
            </>
          }
        >
          <div className="dlg__desc">只移除这里保存的连接和钥匙串里的密码。数据库本身和里面的数据都不受影响，以后可以重新添加。</div>
        </Dialog>
      )}
    </>
  );
}

/** 工作区里能找到的 SQLite 文件：点一下就能连上，头一回使用不用填任何东西 */
function DiscoveredFiles({ files, connections }: { files: ReturnType<typeof useAsync<{ files: DiscoveredFile[]; root: string }>>; connections: ConnectionView[] }) {
  const [adding, setAdding] = useState<string | null>(null);
  const list = files.data?.files ?? [];
  if (files.initial || files.error || !list.length) return null;

  // 同一个文件已经加过的，直接打开那个连接
  const connectionOf = (path: string): ConnectionView | undefined => connections.find((c) => c.path === path);

  const add = async (f: DiscoveredFile) => {
    setAdding(f.path);
    try {
      const out = await api.saveConnection({ name: stripExt(f.name), type: "sqlite", path: f.path });
      store.setConnections(out.connections);
      store.toast(`已连接 ${f.name}`, "success");
      store.useConnection(out.connection.id);
    } catch (e) {
      store.toast(`没能连接 ${f.name}`, "error", errorOf(e).message);
      setAdding(null);
    }
  };

  return (
    <section className="section" aria-labelledby="found-title">
      <div className="section__head">
        <h2 className="section__title" id="found-title">
          工作区里的数据库文件
        </h2>
      </div>
      <div className="rows">
        {list.map((f) => {
          const existing = connectionOf(f.path);
          const addingThis = adding === f.path;
          return (
            <div className="row" key={f.path}>
              <span className="row__icon">
                <HardDrive size={16} aria-hidden="true" />
              </span>
              <button
                type="button"
                className="row__main"
                title={f.path}
                onClick={() => {
                  if (existing) store.useConnection(existing.id);
                  else if (!addingThis) void add(f);
                }}
              >
                <span className="row__title">
                  <span className="row__name clip">{f.name}</span>
                  {existing && <span className="tag">已添加</span>}
                </span>
                <span className="row__meta clip">
                  {formatBytes(f.sizeBytes)} · {fileDate(f.modifiedAt)} 修改
                </span>
                <span className="row__meta clip">{tailPath(f.path)}</span>
              </button>
              <span className="row__actions">
                {!existing && (
                  <Button size="sm" disabled={adding !== null} onClick={() => void add(f)}>
                    {addingThis ? "连接中…" : "连接"}
                  </Button>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ 表单 -- */

function ConnectionForm() {
  const connections = useStore((s) => s.connections) ?? NO_CONNECTIONS;
  const editId = useStore((s) => s.editId);
  const editing = editId ? (connections.find((c) => c.id === editId) ?? null) : null;

  const [type, setType] = useState<DbType>(editing?.type ?? "sqlite");
  const [name, setName] = useState(editing?.name ?? "");
  const [path, setPath] = useState(editing?.path ?? "");
  const [host, setHost] = useState(editing?.host ?? "");
  const [port, setPort] = useState(editing?.port == null ? "" : String(editing.port));
  const [user, setUser] = useState(editing?.user ?? "");
  const [password, setPassword] = useState("");
  const [database, setDatabase] = useState(editing?.database ?? "");
  const [ssl, setSsl] = useState(editing?.ssl ?? false);
  /** 提交过一次之后才开始显示校验结果 */
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [check, setCheck] = useState<Test | null>(null);

  const server = type !== "sqlite";
  const files = useAsync(() => api.discoverSqlite(), [], type === "sqlite");

  // 名字留空就按文件名或库名起一个
  const defaultName = (): string => {
    if (!server) return stripExt(path.trim().split("/").pop() ?? "");
    return database.trim() || TYPE_NAME[type];
  };

  const input = (): SaveConnectionInput => ({
    ...(editing ? { id: editing.id } : {}),
    name: name.trim() || defaultName(),
    type,
    ...(server ? { host: host.trim(), port: port.trim() || null, user: user.trim(), databaseName: database.trim() || null, ssl } : { path: path.trim() }),
    // 留空表示不动已保存的密码
    ...(password !== "" ? { password } : {}),
  });

  const pathError = tried && !server && !path.trim() ? "请填写数据库文件的路径。" : null;
  const userError = tried && server && !user.trim() ? "请填写数据库账号。" : null;
  const portError = tried && server && port.trim() !== "" && !/^\d+$/.test(port.trim()) ? "端口要是 1 到 65535 的整数。" : null;
  const invalid = Boolean(pathError || userError || portError);

  const save = async () => {
    setTried(true);
    if (invalid) return;
    setBusy("save");
    setFailure(null);
    try {
      const out = await api.saveConnection(input());
      store.setConnections(out.connections);
      store.toast(editing ? `已保存「${out.connection.name}」的修改` : `已添加连接「${out.connection.name}」`, "success");
      store.useConnection(out.connection.id);
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(null);
    }
  };

  const runCheck = async () => {
    setTried(true);
    if (invalid) return;
    setBusy("check");
    setFailure(null);
    setCheck({ status: "checking" });
    try {
      const r = await api.checkConnection(input());
      setCheck({ status: "ok", text: `连接正常 · ${shortVersion(r.version)} · ${r.latencyMs} 毫秒` });
    } catch (e) {
      setCheck({ status: "bad", error: errorOf(e) });
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => store.setConnForm(false);
  const found = !files.initial && !files.error ? (files.data?.files ?? []) : [];
  const suggested = !name.trim() ? defaultName() : "";

  return (
    <form className="stack" style={{ gap: 16 }} noValidate onSubmit={(e) => void e.preventDefault()}>
      <div className="field">
        <div className="field__label">类型</div>
        <Segmented
          label="数据库类型"
          value={type}
          disabled={Boolean(editing)}
          options={TYPE_OPTIONS}
          onChange={(t) => {
            setType(t);
            // 新建时按常见情况给默认值：MySQL 默认加密，PostgreSQL 默认不加密
            if (!editing) setSsl(t === "mysql");
          }}
        />
        {editing && <div className="field__hint">已保存的连接不能改类型，要换一种库请新建一个连接。</div>}
      </div>

      {server ? (
        <>
          <div className="form form--wide">
            <Field label="主机">
              {({ id }) => <TextInput id={id} className="mono" value={host} placeholder="127.0.0.1" inputMode="url" spellCheck={false} onChange={(e) => setHost(e.target.value)} />}
            </Field>
            <Field label="端口" optional error={portError} hint={type === "postgres" ? "留空是 5432" : "留空是 3306"}>
              {({ id, describedBy, invalid: bad }) => <TextInput id={id} describedBy={describedBy} invalid={bad} className="num" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />}
            </Field>
            <Field label="账号" error={userError}>
              {({ id, describedBy, invalid: bad }) => (
                <TextInput id={id} describedBy={describedBy} invalid={bad} className="mono" value={user} placeholder={type === "postgres" ? "postgres" : "root"} spellCheck={false} autoComplete="off" onChange={(e) => setUser(e.target.value)} />
              )}
            </Field>
            <Field label="密码" hint={editing?.hasPassword && password === "" ? "已保存。留空则保持不变。" : "存进系统钥匙串，不会写进任何文件。"}>
              {({ id, describedBy }) => (
                <TextInput id={id} describedBy={describedBy} type="password" value={password} autoComplete="new-password" placeholder={editing?.hasPassword ? "••••••••（已保存）" : "未设置"} onChange={(e) => setPassword(e.target.value)} />
              )}
            </Field>
            <Field label="数据库" optional hint="留空则连到服务器的默认库。">
              {({ id, describedBy }) => <TextInput id={id} describedBy={describedBy} className="mono" value={database} spellCheck={false} onChange={(e) => setDatabase(e.target.value)} />}
            </Field>
          </div>
          <Checkbox
            label="加密连接（TLS）"
            hint="容器和云上的数据库通常开着，自签证书也可以；本地没开加密的库请关掉它。"
            checked={ssl}
            onChange={(e) => setSsl(e.target.checked)}
          />
        </>
      ) : (
        <>
          <Field label="数据库文件" error={pathError} hint="填 .db 或 .sqlite 文件的路径，开头的 ~ 表示你的个人目录。">
            {({ id, describedBy, invalid: bad }) => (
              <TextInput id={id} data-autofocus describedBy={describedBy} invalid={bad} className="mono" value={path} placeholder="~/data/app.db" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
            )}
          </Field>
          {found.length > 0 && (
            <div className="field">
              <div className="field__label">工作区里找到的文件</div>
              <div className="field__hint">点一个，路径就填好了。</div>
              <div className="rows">
                {found.map((f) => (
                  <button type="button" key={f.path} className="pick" title={f.path} onClick={() => setPath(f.path)}>
                    <span className="mono clip">{f.name}</span>
                    <span className="muted num">{formatBytes(f.sizeBytes)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <Field label="名称" hint={suggested ? `留空就叫「${suggested}」` : undefined}>
        {({ id }) => <TextInput id={id} value={name} placeholder={suggested || "给这个连接起个名字"} maxLength={100} onChange={(e) => setName(e.target.value)} />}
      </Field>

      <div className="rowline" style={{ flexWrap: "wrap" }}>
        <Button onClick={cancel} disabled={busy !== null}>
          取消
        </Button>
        <span className="spacer" />
        <Button disabled={busy !== null} icon={busy === "check" ? <Spinner size={14} /> : undefined} onClick={() => void runCheck()}>
          {busy === "check" ? "正在测试…" : "测试连接"}
        </Button>
        <Button variant="primary" disabled={busy !== null} onClick={() => void save()}>
          {busy === "save" ? "正在保存…" : editing ? "保存" : "保存并打开"}
        </Button>
      </div>

      {check?.status === "ok" && (
        <div className="statusline statusline--ok" role="status">
          <CircleCheck size={14} aria-hidden="true" />
          {check.text}
        </div>
      )}
      {check?.status === "bad" && <ErrorBox title="连不上，请检查填写的内容" error={check.error} />}
      {failure && <ErrorBox title="没有保存成功" error={failure} />}
    </form>
  );
}
