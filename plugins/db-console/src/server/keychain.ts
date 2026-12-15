import { execFile } from "node:child_process";
import { fail, UserError } from "./errors.ts";

export interface SecretStore {
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export const KEYCHAIN_SERVICE = "zcode.db-console";

/** `security` 找不到条目时的退出码 */
const NOT_FOUND = 44;

// `security` 读回密码时有个坑：纯可打印 ASCII 原样输出，含中文、制表符等的只输出十六进制，
// 而两种输出长得可能一样（密码本身是 deadbeef 时无法判断是不是十六进制）。
// 所以一个账号对应两条位置，用账号名前缀标明这一条该怎么读。
const TEXT_ACCOUNT = "conn:";
const HEX_ACCOUNT = "hex:";

interface SecurityError extends Error {
  code?: number | string;
  stderr?: string;
}

function fromHex(text: string): string {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(text)) fail("keychain", "系统钥匙串里的密码无法读出，请在连接设置里重新填写密码。");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "hex"));
  } catch {
    fail("keychain", "系统钥匙串里的密码无法读出，请在连接设置里重新填写密码。");
  }
}

/**
 * macOS 登录钥匙串里的密码存取。
 *
 * 密码经标准输入传给 `security`，不会出现在进程参数里。`security` 要求把密码输入两遍，
 * 只喂一行会建出一个空密码的条目（实测），所以这里喂两行，并在写入后读回核对。
 */
export class MacKeychain implements SecretStore {
  constructor(
    private readonly service: string = KEYCHAIN_SERVICE,
    private readonly platform: string = process.platform,
  ) {}

  private security(args: string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile("security", args, { maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const e = err as SecurityError;
          e.stderr = stderr;
          reject(e);
        } else {
          resolve(stdout);
        }
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  }

  private unsupported(): never {
    throw new UserError("keychain_unavailable", `当前系统（${this.platform}）不支持系统钥匙串，密码无法安全保存。`);
  }

  /** 读回一条的原始输出，找不到返回 null */
  private async readRaw(entry: string): Promise<string | null> {
    try {
      const out = await this.security(["find-generic-password", "-s", this.service, "-a", entry, "-w"]);
      return out.replace(/\r?\n$/, "");
    } catch (e) {
      const err = e as SecurityError;
      if (err.code === NOT_FOUND) return null;
      throw new UserError("keychain", "读取系统钥匙串失败。", err.stderr || err.message);
    }
  }

  private async writeRaw(entry: string, secret: string): Promise<void> {
    try {
      await this.security(["add-generic-password", "-U", "-s", this.service, "-a", entry, "-w"], `${secret}\n${secret}\n`);
    } catch (e) {
      const err = e as SecurityError;
      throw new UserError("keychain", "写入系统钥匙串失败。", err.stderr || err.message);
    }
  }

  private async deleteRaw(entry: string): Promise<void> {
    try {
      await this.security(["delete-generic-password", "-s", this.service, "-a", entry]);
    } catch (e) {
      const err = e as SecurityError;
      if (err.code !== NOT_FOUND) throw new UserError("keychain", "删除钥匙串条目失败。", err.stderr || err.message);
    }
  }

  async get(account: string): Promise<string | null> {
    if (this.platform !== "darwin") this.unsupported();
    const text = await this.readRaw(TEXT_ACCOUNT + account);
    if (text !== null) return text;
    const hex = await this.readRaw(HEX_ACCOUNT + account);
    return hex === null ? null : fromHex(hex);
  }

  async set(account: string, secret: string): Promise<void> {
    if (this.platform !== "darwin") this.unsupported();
    if (secret.includes("\n")) throw new UserError("bad_password", "密码不能包含换行符。");
    // 先按原样存并读回核对。读回来对不上，说明 `security` 给的是十六进制，改存到按十六进制读的那一条上。
    // 存哪一条以实际读回为准，不靠预先判断密码里有哪些字符。
    await this.writeRaw(TEXT_ACCOUNT + account, secret);
    if ((await this.readRaw(TEXT_ACCOUNT + account)) === secret) {
      // 换过的密码不在另一条上留旧值；清不掉也不算保存失败，读的时候先读这一条
      await this.deleteRaw(HEX_ACCOUNT + account).catch(() => {});
      return;
    }
    await this.deleteRaw(TEXT_ACCOUNT + account);
    await this.writeRaw(HEX_ACCOUNT + account, secret);
    const hex = await this.readRaw(HEX_ACCOUNT + account);
    if (hex === null || fromHex(hex) !== secret) {
      await this.deleteRaw(HEX_ACCOUNT + account);
      throw new UserError("keychain", "写入系统钥匙串后核对不一致，密码没有保存。");
    }
  }

  async delete(account: string): Promise<void> {
    if (this.platform !== "darwin") this.unsupported();
    await this.deleteRaw(TEXT_ACCOUNT + account);
    await this.deleteRaw(HEX_ACCOUNT + account);
  }
}

/** 测试与不落盘场景用的内存实现 */
export class MemorySecrets implements SecretStore {
  private readonly items = new Map<string, string>();

  async get(account: string): Promise<string | null> {
    return this.items.get(account) ?? null;
  }

  async set(account: string, secret: string): Promise<void> {
    this.items.set(account, secret);
  }

  async delete(account: string): Promise<void> {
    this.items.delete(account);
  }
}
