import { useEffect, useRef, type ReactNode, type TextareaHTMLAttributes } from 'react';

/**
 * The panel's primitives. Tailwind classes live here rather than being repeated
 * across pages, so a panel-wide look change is a one-file edit.
 */

export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-line bg-panel p-4 ${className}`}>{children}</div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-xs font-semibold tracking-[0.07em] text-muted uppercase">{children}</h3>
      {right}
    </div>
  );
}

const BUTTON_BASE =
  'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-50';

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  title?: string;
  type?: 'button' | 'submit';
}) {
  const styles = {
    default: 'border-line bg-panel text-ink hover:border-accent hover:text-accent',
    primary: 'border-accent bg-accent font-semibold text-white hover:brightness-110',
    danger: 'border-line bg-panel text-ink hover:border-danger hover:text-danger',
  }[variant];
  return (
    <button type={type} title={title} disabled={disabled} onClick={onClick} className={`${BUTTON_BASE} ${styles}`}>
      {children}
    </button>
  );
}

export function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className={`${BUTTON_BASE} border-line bg-panel text-ink no-underline hover:border-accent hover:text-accent`}
    >
      {children}
    </a>
  );
}

/** A row of mutually exclusive choices — used for verbs, faults, filters. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  mono = true,
  wrap = false,
}: {
  value: T;
  options: Array<{ value: T; label: string; title?: string }>;
  onChange: (value: T) => void;
  mono?: boolean;
  /** Let the row wrap. Off by default so a table cell keeps one line; on for
   *  open-ended sets like one chip per endpoint group. */
  wrap?: boolean;
}) {
  return (
    <div
      className={`inline-flex gap-0.5 rounded-lg border border-line bg-ground p-0.5 ${
        wrap ? 'max-w-full flex-wrap' : 'flex-nowrap'
      }`}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-1.5 py-0.5 text-[11.5px] font-bold whitespace-nowrap ${
            mono ? 'font-mono' : ''
          } ${
            option.value === value
              ? 'bg-accent text-white'
              : 'text-muted hover:bg-accent-soft hover:text-accent'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  onKeyDown,
  onBlur,
  className = '',
  mono = false,
  type = 'text',
  title,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
  className?: string;
  mono?: boolean;
  type?: string;
  title?: string;
}) {
  return (
    <input
      type={type}
      title={title}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      className={`w-full rounded-lg border border-line bg-ground px-2 py-1 text-[13px] text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft ${
        mono ? 'font-mono text-[12.5px]' : ''
      } ${className}`}
    />
  );
}

/** Textarea that grows to fit its content, capped so the page stays usable. */
export function AutoTextarea({
  value,
  onChange,
  minRows = 2,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  minRows?: number;
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const area = ref.current;
    if (!area) return;
    area.style.height = 'auto';
    const max = Math.round(window.innerHeight * 0.6);
    area.style.height = `${Math.max(minRows * 19, Math.min(area.scrollHeight + 2, max))}px`;
  }, [value, minRows]);

  return (
    <textarea
      {...rest}
      ref={ref}
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full resize-y rounded-lg border border-line bg-ground px-2 py-1 font-mono text-[12.5px] text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft"
    />
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="mb-2 block">
      <span className="mb-0.5 block text-xs text-muted">
        {label}
        {hint ? <span className="ml-1 text-muted">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger';
}) {
  const tones = {
    neutral: 'border-line text-muted',
    ok: 'border-ok text-ok',
    warn: 'border-warn text-warn',
    danger: 'border-danger text-danger',
  }[tone];
  return <span className={`rounded-full border px-1.5 text-[11px] whitespace-nowrap ${tones}`}>{children}</span>;
}

const VERB_TONES: Record<string, string> = {
  GET: 'bg-accent-soft text-accent',
  POST: 'bg-ok/15 text-ok',
  PUT: 'bg-warn/15 text-warn',
  PATCH: 'bg-warn/15 text-warn',
  DELETE: 'bg-danger/15 text-danger',
  CRUD: 'bg-accent/15 text-accent',
  WS: 'bg-accent/15 text-accent',
};

export function Verb({ verb, title }: { verb: string; title?: string }) {
  const tone = VERB_TONES[verb] ?? 'bg-line text-muted';
  return (
    <span
      title={title}
      className={`inline-block min-w-[3.2rem] rounded px-1 py-px text-center font-mono text-[10.5px] font-bold ${tone}`}
    >
      {verb}
    </span>
  );
}

const CRUD_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Verb badges for a route. A full CRUD set collapses to one `CRUD` badge —
 * five badges overrun any sane column and say less than the single word.
 */
export function Verbs({ verbs }: { verbs: string[] }) {
  const upper = verbs.map((verb) => verb.toUpperCase());
  const isCrud = upper.length === CRUD_VERBS.length && CRUD_VERBS.every((verb) => upper.includes(verb));
  const shown = isCrud ? ['CRUD'] : upper;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((verb) => (
        <Verb key={verb} verb={verb} title={upper.join(', ')} />
      ))}
    </span>
  );
}

export function statusTone(status: number): string {
  if (status >= 500) return 'text-danger';
  if (status >= 400) return 'text-warn';
  if (status >= 300) return 'text-accent';
  return 'text-ok';
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="p-4 text-center text-muted">{children}</div>;
}

export function Code({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <pre className={`overflow-auto rounded-lg bg-ground p-2 font-mono text-[12.5px] break-words whitespace-pre-wrap ${className}`}>
      {children}
    </pre>
  );
}
