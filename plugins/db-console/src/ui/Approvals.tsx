import { useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import type { ApprovalView } from "../shared/types.ts";
import { api, errorOf, type ApiError, type Target } from "./api.ts";
import { tellConversation } from "./host.ts";
import { Button, Dialog, ErrorBox, Field, Notice, TextInput } from "./ui.tsx";
import { store, useStore } from "./store.ts";

/** 待确认的写操作多久向服务端问一次。Agent 发来的请求没有推送，只能轮询。 */
export const APPROVAL_POLL_MS = 5000;

const RISK_TEXT: Record<ApprovalView["risk"], string> = {
  high: "这一步无法撤销，数据找不回来。执行前请核对下面的语句。",
  medium: "这会改动数据。执行前请核对下面的语句和条件。",
};

/** 不在待确认状态的请求，为什么没等用户处理 */
const STALE_TEXT: Record<string, string> = {
  expired: "这个请求已经过期（发出后 10 分钟内有效），没有执行。需要的话请重新发起。",
  rejected: "这个请求已经被拒绝，没有执行。",
  approved: "这个请求已经执行过了。",
};

/** 发起一个需要确认的操作：服务端排进待确认队列并给出将执行的语句，面板随即弹出确认框。 */
export async function confirmAction(t: Target, action: Parameters<typeof api.requestApproval>[1]): Promise<void> {
  try {
    const { approval } = await api.requestApproval(t, action);
    store.putApproval(approval);
    store.openApproval(approval.token);
  } catch (e) {
    const err = errorOf(e);
    store.toast("没能发起这个操作", "error", [err.message, err.detail].filter(Boolean).join("\n"));
  }
}

/** 执行完之后收拾界面：刷新数据；正看着的表或库没了，就退回上一级 */
function afterRun(rec: ApprovalView): void {
  const nav = store.get().nav;
  const action = rec.action;
  if (action.type === "dropDatabase") {
    if ((nav.database ?? "") === action.database) store.useConnection(nav.conn ?? "");
  } else if (action.type === "dropTable" && nav.table === action.table) {
    store.back();
  }
  store.refresh();
}

async function reportToConversation(out: ApprovalView, rec: ApprovalView): Promise<void> {
  const place = [rec.connectionName, rec.database].filter(Boolean).join(" / ");
  const lead = "（数据库看板面板的自动通知：用户刚刚在面板里操作过）";
  const text =
    out.status === "approved"
      ? `${lead}用户已确认执行「${rec.title}」（${place}）。结果：${out.result?.detail ?? "已执行"}。`
      : out.status === "rejected"
        ? `${lead}用户拒绝了「${rec.title}」（${place}）。不要重复提交这条操作，除非用户重新要求。`
        : `${lead}「${rec.title}」（${place}）${out.status === "expired" ? "已过期，没有执行" : `执行失败：${out.error ?? ""}`}`;
  await tellConversation(text);
}

/* ------------------------------------------------------------ 横幅 -- */

export function ApprovalBanner() {
  const pending = useStore((s) => s.approvals).filter((a) => a.status === "pending");
  if (!pending.length) return null;
  const fromAgent = pending.filter((a) => a.origin === "agent").length;
  const who = fromAgent ? `Agent 提交了 ${fromAgent} 项写操作` : `有 ${pending.length} 项操作`;
  return (
    <div className="banner">
      <span className="banner__icon" aria-hidden="true">
        <TriangleAlert size={16} />
      </span>
      <span className="banner__text">{who}等你确认，10 分钟内不处理会自动作废。</span>
      {/* 指明打开哪一条：处理完对话框停在结果上，不会因为队列空了就整个消失 */}
      <Button size="sm" onClick={() => store.openApproval(pending[0].token)}>
        查看
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------ 对话框 -- */

export function ApprovalDialog() {
  const { open, token } = useStore((s) => s.approval);
  const approvals = useStore((s) => s.approvals);
  if (!open) return null;
  // 指定了一条就看那一条（面板发起的，执行后停在结果上）；没指定就看排队的第一条
  const rec = (token ? approvals.find((a) => a.token === token) : undefined) ?? approvals.find((a) => a.status === "pending");
  if (!rec) return null;
  return <ApprovalBody key={rec.token} rec={rec} />;
}

function ApprovalBody({ rec }: { rec: ApprovalView }) {
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [failure, setFailure] = useState<ApiError | null>(null);
  /** 刚刚处理出的结果：确认后停在结果上，让用户看到影响了多少行 */
  const [done, setDone] = useState<ApprovalView | null>(null);

  const shown = done ?? (rec.status !== "pending" ? rec : null);
  const needText = rec.confirmText;
  const canConfirm = !busy && (!needText || typed.trim() === needText);

  const resolve = async (approve: boolean) => {
    setBusy(true);
    setFailure(null);
    try {
      const { approval } = await api.resolveApproval(rec.token, approve);
      setDone(approval);
      store.putApproval(approval);
      // 执行成功时对话框停在结果上，不再另弹提示
      if (approval.status === "approved") afterRun(approval);
      else if (approval.status === "rejected") {
        store.toast(`已拒绝：${rec.title}`);
        store.closeApproval();
      }
      if (rec.origin === "agent") void reportToConversation(approval, rec);
    } catch (e) {
      setFailure(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  /** 关掉确认框。面板里自己发起的操作，取消就是不要了：顺手从队列里撤掉，不留一条横幅反复提醒；
   *  Agent 发起的要留着，用户可能只是想稍后再处理。 */
  const close = () => {
    const discard = !shown && rec.origin !== "agent";
    store.closeApproval();
    if (discard) {
      api
        .resolveApproval(rec.token, false)
        .then(({ approval }) => store.putApproval(approval))
        .catch(() => {
          // 没撤掉也没关系：它还在待确认里，横幅会再提醒一次
        });
    }
  };
  const place = [rec.connectionName, rec.database].filter(Boolean).join(" / ");

  return (
    <Dialog
      alert={!shown}
      title={shown ? `结果：${rec.title}` : rec.title}
      onClose={close}
      footer={
        shown ? (
          <Button data-autofocus variant="primary" onClick={close}>
            关闭
          </Button>
        ) : (
          <>
            {/* 拒绝会记下结果并告诉 Agent；取消只是先放着，横幅还在 */}
            {rec.origin === "agent" && (
              <Button variant="danger" onClick={() => void resolve(false)} disabled={busy}>
                拒绝
              </Button>
            )}
            <Button data-autofocus onClick={close} disabled={busy}>
              取消
            </Button>
            <Button variant="danger-solid" onClick={() => void resolve(true)} disabled={!canConfirm}>
              确认执行
            </Button>
          </>
        )
      }
    >
      <div className="dlg__desc">
        连接：<strong>{place}</strong>
        {rec.origin === "agent" ? "。这是对话里的 Agent 发起的。" : "。"}
      </div>

      {shown ? (
        shown.status === "approved" ? (
          <div className="alertbox">
            <span className="alertbox__icon" aria-hidden="true">
              <CircleCheck size={18} />
            </span>
            <div className="alertbox__body">
              <div className="alertbox__title">已执行</div>
              <div className="alertbox__text">{shown.result?.detail ?? "已执行"}</div>
            </div>
          </div>
        ) : (
          <Notice tone="warn">
            {shown.status === "failed" ? `没有执行成功。${shown.error ?? ""}` : (STALE_TEXT[shown.status] ?? "这个请求没有执行。")}
          </Notice>
        )
      ) : (
        <>
          <Notice tone={rec.risk === "high" ? "warn" : "info"}>{RISK_TEXT[rec.risk]}</Notice>
          <div className="stack" style={{ gap: 4 }}>
            <div className="field__label">将执行以下语句</div>
            {rec.statements.map((sql, i) => (
              <pre className="sql" key={i}>
                {sql}
              </pre>
            ))}
          </div>
          {needText && (
            <Field label="输入名称以确认" hint={`请输入 ${needText}，输入正确后才能确认。`}>
              {({ id, describedBy }) => (
                <TextInput
                  id={id}
                  className="mono"
                  describedBy={describedBy}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canConfirm) void resolve(true);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                />
              )}
            </Field>
          )}
          {failure && <ErrorBox title="没有执行成功" error={failure} />}
        </>
      )}
    </Dialog>
  );
}
