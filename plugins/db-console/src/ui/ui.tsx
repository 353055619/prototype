import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { Check, ChevronDown, CircleAlert, CircleCheck, Info, LoaderCircle, RefreshCw, TriangleAlert, X } from "lucide-react";
import type { ApiError } from "./api.ts";
import { useDismiss } from "./hooks.ts";
import { store, type Toast, useStore } from "./store.ts";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/* ---------------------------------------------------------------- 按钮 -- */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "danger" | "danger-solid" | "ghost";
  size?: "sm" | "md";
  icon?: ReactNode;
}

export function Button({ variant = "default", size = "md", icon, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx("btn", `btn--${variant}`, size === "sm" && "btn--sm", className)} {...rest}>
      {icon}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
}

export function IconButton({ label, className, children, ...rest }: IconButtonProps) {
  return (
    <button type="button" className={cx("iconbtn", className)} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden="true" />;
}

/* ------------------------------------------------------------ 表单控件 -- */

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** 有额外说明时标注"可选" */
  optional?: boolean;
  children: (p: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}

export function Field({ label, hint, error, optional, children }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {optional && <span className="field__opt">（可选）</span>}
      </label>
      {children({ id, describedBy: [hint && hintId, error && errorId].filter(Boolean).join(" ") || undefined, invalid: Boolean(error) })}
      {hint && <div className="field__hint" id={hintId}>{hint}</div>}
      {error && (
        <div className="field__error" id={errorId} role="alert">
          <CircleAlert size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; describedBy?: string };

export function TextInput({ className, invalid, describedBy, ...rest }: InputProps) {
  return <input className={cx("input", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy} {...rest} />;
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean; describedBy?: string };

export function Select({ className, invalid, describedBy, children, ...rest }: SelectProps) {
  return (
    <span className="select-wrap">
      <select className={cx("select", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy} {...rest}>
        {children}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  );
}

interface CheckProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
}

export function Checkbox({ label, hint, className, ...rest }: CheckProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={className}>
      <label className="check" htmlFor={id}>
        <input id={id} type="checkbox" className="check__box" aria-describedby={hint ? hintId : undefined} {...rest} />
        <span>{label}</span>
      </label>
      {hint && <div className="field__hint" id={hintId}>{hint}</div>}
    </div>
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

/** 分段单选：用原生单选框，方向键与读屏都是现成的 */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: SegOption<T>[];
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.value} className="seg__opt">
          <input className="sr-only" type="radio" name={name} value={o.value} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} />
          {o.icon}
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ 状态块 -- */

export function Skeleton({ w = "100%", h = 14 }: { w?: string; h?: number }) {
  return <div className="skeleton" style={{ width: w, height: h }} aria-hidden="true" />;
}

export function Loading({ slow, label = "正在加载" }: { slow?: boolean; label?: string }) {
  return (
    <div className="state" aria-busy="true">
      <span className="slow">
        <Spinner />
        <span>{label}…</span>
      </span>
      <Skeleton h={14} w="62%" />
      <Skeleton h={14} w="84%" />
      <Skeleton h={14} w="47%" />
      {slow && <div className="slow">比平时慢，还在等数据库回应。</div>}
    </div>
  );
}

export function Empty({ icon, title, children, actions }: { icon?: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="state">
      {icon && (
        <div className="state__icon" aria-hidden="true">
          {icon}
        </div>
      )}
      <h2 className="state__title">{title}</h2>
      {children && <div className="state__text">{children}</div>}
      {actions && <div className="state__actions">{actions}</div>}
    </div>
  );
}

/** 出错了：发生了什么、为什么、能做什么。数据库原文折叠在里面。 */
export function ErrorBox({ title, error, onRetry, actions }: { title: string; error: ApiError; onRetry?: () => void; actions?: ReactNode }) {
  return (
    <div className="alertbox alertbox--danger" role="alert">
      <span className="alertbox__icon" aria-hidden="true">
        <TriangleAlert size={18} />
      </span>
      <div className="alertbox__body">
        <div className="alertbox__title">{title}</div>
        <div className="alertbox__text">{error.message}</div>
        {error.detail && (
          <details className="raw">
            <summary>查看数据库返回的原文</summary>
            <pre>{error.detail}</pre>
          </details>
        )}
        {(onRetry || actions) && (
          <div className="alertbox__actions">
            {onRetry && (
              <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={onRetry}>
                重试
              </Button>
            )}
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn"; children: ReactNode }) {
  return (
    <div className={cx("notice", tone === "warn" && "notice--warn")}>
      {tone === "warn" ? <TriangleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}
      <div>{children}</div>
    </div>
  );
}

export function Tag({ tone, children }: { tone?: "ok" | "warn" | "danger"; children: ReactNode }) {
  return <span className={cx("tag", tone && `tag--${tone}`)}>{children}</span>;
}

/** 长得像链接的按钮：点了跳到另一处，比如顺着外键去看被引用的表 */
export function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="linkbtn" onClick={onClick}>
      {children}
    </button>
  );
}

/* ------------------------------------------------------------ 菜单 -- */

interface MenuProps {
  /** 触发按钮的无障碍名称 */
  label: string;
  trigger: ReactNode;
  triggerClass?: string;
  align?: "left" | "right";
  children: (close: () => void) => ReactNode;
}

export function Menu({ label, trigger, triggerClass, align = "left", children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    // 选中一项之后焦点不能丢到页面上，回到触发按钮
    const active = document.activeElement;
    if (active === document.body || (active && wrap.current?.contains(active))) button.current?.focus();
  }, []);
  useDismiss(open, wrap, close);

  return (
    <span className="menu-wrap" ref={wrap}>
      <button ref={button} type="button" className={cx("menu-trigger", triggerClass)} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((o) => !o)}>
        {trigger}
      </button>
      {open && (
        <div className={cx("menu", `menu--${align}`)} role="menu">
          {children(close)}
        </div>
      )}
    </span>
  );
}

interface MenuItemProps {
  onSelect: () => void;
  children: ReactNode;
  icon?: ReactNode;
  danger?: boolean;
  /** 传入布尔值就成了单选菜单项 */
  checked?: boolean;
  hint?: string;
}

export function MenuItem({ onSelect, children, icon, danger, checked, hint }: MenuItemProps) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      className={cx("menu__item", danger && "menu__item--danger")}
      onClick={onSelect}
      title={hint}
    >
      {checked !== undefined && (
        <span className="menu__check" aria-hidden="true">
          <Check size={14} />
        </span>
      )}
      {icon && (
        <span className="menu__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="clip">{children}</span>
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="menu__label">{children}</div>;
}

export function MenuSep() {
  return <div className="menu__sep" aria-hidden="true" />;
}

/* ------------------------------------------------------------ 对话框 -- */

interface DialogProps {
  title: string;
  /** 危险操作的确认框：读屏按警告级别播报，Esc 与关闭都等于取消 */
  alert?: boolean;
  wide?: boolean;
  onClose: () => void;
  /** 在单行输入框里按回车等同于提交 */
  onSubmit?: () => void;
  /** 表单没提交成功的原因：固定显示在按钮上方，内容再长也不会被滚到看不见的地方 */
  failure?: ApiError | null;
  children?: ReactNode;
  footer?: ReactNode;
}

/** 模态对话框。挂载即打开、卸载即关闭，所以调用处按条件渲染它。 */
export function Dialog({ title, alert, wide, onClose, onSubmit, failure, children, footer }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const target = el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>("button, [href], input, select, textarea");
    target?.focus();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={cx("dlg", wide && "dlg--wide")}
      role={alert ? "alertdialog" : "dialog"}
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || !onSubmit || e.shiftKey) return;
        const tag = (e.target as HTMLElement).tagName;
        if (tag === "INPUT") {
          e.preventDefault();
          onSubmit();
        }
      }}
    >
      <div className="dlg__head">
        {alert && (
          <span className="dlg__icon" aria-hidden="true">
            <TriangleAlert size={20} />
          </span>
        )}
        <h2 id={titleId} className="dlg__title">
          {title}
        </h2>
        <button type="button" className="iconbtn" aria-label="关闭" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {children && <div className="dlg__body">{children}</div>}
      {failure && (
        <div className="dlg__alert">
          <ErrorBox title="没有保存成功" error={failure} />
        </div>
      )}
      {footer && <div className="dlg__foot">{footer}</div>}
    </dialog>
  );
}

/* ------------------------------------------------------------ 提示条 -- */

function ToastItem({ toast }: { toast: Toast }) {
  const [paused, setPaused] = useState(false);
  const dismiss = useCallback(() => store.dismissToast(toast.id), [toast.id]);
  // 出错的不自动消失；鼠标停在上面或焦点在里面时也先不消失
  useEffect(() => {
    if (paused || toast.kind === "error") return;
    const t = setTimeout(dismiss, 4500);
    return () => clearTimeout(t);
  }, [paused, toast.kind, dismiss]);
  const Icon = toast.kind === "success" ? CircleCheck : toast.kind === "error" ? CircleAlert : Info;
  return (
    <div
      className={cx("toast", `toast--${toast.kind}`)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="toast__icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="toast__body">
        {toast.text}
        {toast.detail && (
          <details className="raw">
            <summary>查看详情</summary>
            <pre>{toast.detail}</pre>
          </details>
        )}
      </div>
      <button type="button" className="iconbtn" aria-label="关闭提示" onClick={dismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

/** 提示条的容器一直都在，插入内容才会被读屏播报 */
export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}
