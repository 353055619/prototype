import { randomBytes } from "node:crypto";
import type { ApprovalAction, ApprovalStatus, ApprovalView, Risk, StatementOutcome } from "../shared/types.ts";
import { fail } from "./errors.ts";

/** 待确认请求的有效期 */
export const APPROVAL_TTL_MS = 10 * 60_000;
/** 处理完之后还保留多久，供面板展示结果 */
const KEEP_RESOLVED_MS = 10 * 60_000;

export interface ApprovalRecord {
  token: string;
  connectionId: string;
  connectionName: string;
  database: string | null;
  origin: "agent" | "panel";
  title: string;
  risk: Risk;
  statements: string[];
  heads: Array<{ words: string[] }>;
  confirmText: string | null;
  action: ApprovalAction;
  /** 入队序号：同一毫秒内进来的请求也要分出先后 */
  seq: number;
  createdAt: number;
  expiresAt: number;
  status: ApprovalStatus;
  result: { affected: number; detail: string } | null;
  error: string | null;
}

type NewApproval = Omit<ApprovalRecord, "token" | "seq" | "createdAt" | "expiresAt" | "status" | "result" | "error">;

/**
 * 需要用户确认才能执行的写操作。
 *
 * 存在服务进程内存里：令牌一次性使用、十分钟过期，确认与拒绝都由这里裁决。
 * 面板发起的（删表、清空等）和 Agent 发起的（db_execute）走同一个入口，
 * 所以危险 SQL 只有一种执行途径：resolve 且用户点头。
 */
export class ApprovalStore {
  private readonly items = new Map<string, ApprovalRecord>();
  private readonly now: () => number;
  private seq = 0;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  create(input: NewApproval): ApprovalRecord {
    const createdAt = this.now();
    const rec: ApprovalRecord = {
      ...input,
      token: randomBytes(18).toString("base64url"),
      seq: ++this.seq,
      createdAt,
      expiresAt: createdAt + APPROVAL_TTL_MS,
      status: "pending",
      result: null,
      error: null,
    };
    this.items.set(rec.token, rec);
    return rec;
  }

  private prune(): void {
    const now = this.now();
    for (const [token, rec] of this.items) {
      if (rec.status === "pending" && now > rec.expiresAt) rec.status = "expired";
      if (rec.status !== "pending" && now > rec.expiresAt + KEEP_RESOLVED_MS) this.items.delete(token);
    }
  }

  /** 待处理的在前，最近的在前；刚处理完的也会带回来，让面板能显示结果 */
  list(): ApprovalRecord[] {
    this.prune();
    return [...this.items.values()].sort((a, b) => {
      if (a.status === "pending" && b.status !== "pending") return -1;
      if (b.status === "pending" && a.status !== "pending") return 1;
      return b.seq - a.seq;
    });
  }

  /** 用户确认或拒绝。执行失败不抛错，而是把失败原因记在结果里带回面板。 */
  async resolve(token: string, approve: boolean, runner: (rec: ApprovalRecord) => Promise<StatementOutcome[]>): Promise<ApprovalRecord> {
    this.prune();
    const rec = this.items.get(token);
    if (!rec) fail("not_found", "这个确认请求不存在，可能已经处理过。");
    if (rec.status !== "pending") {
      fail("conflict", rec.status === "expired" ? "这个确认请求已过期，请重新发起。" : "这个确认请求已经处理过了，不能重复执行。");
    }
    if (!approve) {
      rec.status = "rejected";
      return rec;
    }
    rec.status = "approved";
    try {
      const outcomes = await runner(rec);
      rec.result = {
        affected: outcomes.reduce((sum, o) => sum + o.affected, 0),
        detail: outcomes.map((o) => o.detail).join("；"),
      };
    } catch (e) {
      rec.status = "failed";
      const err = e as { message?: string; detail?: string };
      rec.error = [err.message, err.detail].filter(Boolean).join("\n");
    }
    return rec;
  }

  static toView(rec: ApprovalRecord): ApprovalView {
    return {
      token: rec.token,
      connectionId: rec.connectionId,
      connectionName: rec.connectionName,
      database: rec.database,
      origin: rec.origin,
      title: rec.title,
      risk: rec.risk,
      statements: rec.statements,
      action: rec.action,
      confirmText: rec.confirmText,
      createdAt: new Date(rec.createdAt).toISOString(),
      expiresAt: rec.expiresAt,
      status: rec.status,
      result: rec.status === "approved" ? rec.result : null,
      error: rec.status === "failed" ? rec.error : null,
    };
  }
}
