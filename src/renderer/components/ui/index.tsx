import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, LoaderCircle, Search, X } from 'lucide-react';
import { ProjectStatus } from '../../../shared/types';
import { copyText, formatUptime, statusLabel, timeAgo } from '../../lib/format';
import { useNow } from '../../lib/hooks';

/**
 * A live "running for" label. It ticks by itself (on the window's shared
 * clock), so the card or row around it never re-renders every second.
 */
export const Uptime: React.FC<{ since: number }> = ({ since }) => {
  const now = useNow(1000);
  return <>{formatUptime(since, now)}</>;
};

/** A live "5 min ago" label; it changes at most every few seconds, so it refreshes on a slow clock. */
export const TimeAgo: React.FC<{ ts: number }> = ({ ts }) => {
  const now = useNow(15000);
  return <>{timeAgo(ts, now)}</>;
};

type Variant = 'primary' | 'tonal' | 'secondary' | 'ghost' | 'danger' | 'danger-solid' | 'success';
type Size = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
  loading?: boolean;
  block?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, loading, block, className = '', children, disabled, type = 'button', ...rest },
  ref
) {
  const cls = ['btn', `btn--${variant}`, size !== 'md' ? `btn--${size}` : '', block ? 'btn--block' : '', className]
    .filter(Boolean)
    .join(' ');
  const iconSize = size === 'lg' ? 16 : size === 'md' ? 15 : 13;
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || loading} {...rest}>
      {loading ? <LoaderCircle size={iconSize} className="btn__spinner" /> : icon}
      {children}
      {iconRight}
    </button>
  );
});

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: 'xs' | 'sm' | 'md';
  active?: boolean;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = 'md', active, className = '', children, type = 'button', ...rest },
  ref
) {
  const cls = ['icon-btn', size !== 'md' ? `icon-btn--${size}` : '', active ? 'is-active' : '', className].filter(Boolean).join(' ');
  return (
    <button ref={ref} type={type} className={cls} title={label} aria-label={label} {...rest}>
      {children}
    </button>
  );
});

export const Badge: React.FC<{ tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'; className?: string; title?: string; children: React.ReactNode }> = ({
  tone = 'neutral',
  className = '',
  title,
  children
}) => (
  <span className={`badge ${tone !== 'neutral' ? `badge--${tone}` : ''} ${className}`} title={title}>
    {children}
  </span>
);

export const StatusPill: React.FC<{ status: ProjectStatus; bare?: boolean; label?: string }> = ({ status, bare, label }) => (
  <span className={`status status--${status}${bare ? ' status--bare' : ''}`}>
    <span className="status__dot" />
    {label ?? statusLabel(status)}
  </span>
);

export const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => <kbd className="kbd">{children}</kbd>;

export const Switch: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: React.ReactNode;
  size?: 'sm' | 'md';
  title?: string;
  disabled?: boolean;
}> = ({ checked, onChange, label, size = 'md', title, disabled }) => (
  <label className={`switch${size === 'sm' ? ' switch--sm' : ''}`} title={title} style={disabled ? { opacity: 0.5 } : undefined}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    <span className="switch__track" />
    {label && <span>{label}</span>}
  </label>
);

export interface SegmentOption<T extends string> {
  value: T;
  label: React.ReactNode;
  count?: number;
  icon?: React.ReactNode;
  title?: string;
}

/**
 * Positions a sliding highlight under the active child of a tab-like row.
 * It writes --ind-x / --ind-w on the container and marks it data-indicator="on";
 * the CSS draws the highlight as a pseudo-element.
 *
 * Moves are animated FLIP-style so they run on the compositor: the highlight
 * takes its new width at once, starts drawn at its old place and size
 * (data-indicator="flip": a translate + scaleX from --ind-from), then
 * transitions its transform to the new place. No width/left animation, so no
 * layout per frame — it stays smooth while the newly selected tab renders.
 */
function useSlidingIndicator(ref: React.RefObject<HTMLElement | null>, activeKey: string, inset = 0): void {
  const last = useRef<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const active = el.querySelector<HTMLElement>(':scope > .is-active');
      if (!active) {
        delete el.dataset.indicator;
        last.current = null;
        return;
      }
      const x = active.offsetLeft + inset;
      const w = Math.max(0, active.offsetWidth - inset * 2);
      const prev = last.current;
      last.current = { x, w };
      if (prev && prev.x === x && prev.w === w && el.dataset.indicator) return;
      el.style.setProperty('--ind-x', `${x}px`);
      el.style.setProperty('--ind-w', `${w}px`);
      if (prev && prev.w > 0 && w > 0 && el.dataset.indicator && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.style.setProperty('--ind-from', `translateX(${prev.x}px) scaleX(${prev.w / w})`);
        el.dataset.indicator = 'flip';
        // Commit the starting frame so the switch back to "on" transitions from it.
        void getComputedStyle(el, el.classList.contains('tabs') ? '::after' : '::before').transform;
      }
      el.dataset.indicator = 'on';
    };
    update();
    // Counts and labels change item widths, and tab sets can change: keep the highlight aligned.
    const sizes = new ResizeObserver(update);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of Array.from(el.children)) sizes.observe(child);
    };
    watch();
    const children = new MutationObserver(() => {
      watch();
      update();
    });
    children.observe(el, { childList: true });
    return () => {
      sizes.disconnect();
      children.disconnect();
    };
  }, [ref, activeKey, inset]);
}

/** A number that counts to its value when it mounts or changes. */
export const CountUp: React.FC<{ value: number; duration?: number }> = ({ value, duration = 700 }) => {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  const first = useRef(true);

  useEffect(() => {
    const start = first.current ? 0 : from.current;
    first.current = false;
    if (start === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      from.current = value;
      setShown(value);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - t, 4);
      const next = Math.round(start + (value - start) * eased);
      from.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      // Never leave a half-counted number behind (frames pause in hidden windows).
      from.current = value;
    };
  }, [value, duration]);

  return <>{shown}</>;
};

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md'
}: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSlidingIndicator(ref, value);
  return (
    <div ref={ref} className={`segmented${size === 'sm' ? ' segmented--sm' : ''}`} role="tablist">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          title={o.title}
          className={`segmented__item${o.value === value ? ' is-active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
          {o.count !== undefined && <span className="segmented__count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export interface TabDef<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  count?: number;
  tone?: 'danger' | 'accent';
}

export function Tabs<T extends string>({
  value,
  tabs,
  onChange,
  variant = 'main'
}: {
  value: T;
  tabs: TabDef<T>[];
  onChange: (v: T) => void;
  variant?: 'main' | 'sub';
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSlidingIndicator(ref, value, 8);
  return (
    <div ref={ref} className={`tabs${variant === 'sub' ? ' tabs--sub' : ''}`} role="tablist">
      {tabs.map(t => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={t.value === value}
          className={`tab${t.value === value ? ' is-active' : ''}`}
          onClick={() => onChange(t.value)}
        >
          {t.icon}
          {t.label}
          {t.count !== undefined && t.count > 0 && (
            <span className={`tab__count${t.tone ? ` tab__count--${t.tone}` : ''}`}>{t.count > 999 ? '999+' : t.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

export const SearchInput = React.forwardRef<
  HTMLInputElement,
  { value: string; onChange: (v: string) => void; placeholder?: string; size?: 'sm' | 'md'; className?: string; autoFocus?: boolean }
>(function SearchInput({ value, onChange, placeholder = 'Search…', size = 'md', className = '', autoFocus }, ref) {
  return (
    <div className={`search${size === 'sm' ? ' search--sm' : ''} ${className}`}>
      <Search size={size === 'sm' ? 13 : 14} className="search__icon" />
      <input
        ref={ref}
        className={`input${size === 'sm' ? ' input--sm' : ''}`}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoFocus={autoFocus}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {value && (
        <IconButton label="Clear search" size="xs" className="search__clear" onClick={() => onChange('')}>
          <X size={12} />
        </IconButton>
      )}
    </div>
  );
});

export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  text?: React.ReactNode;
  actions?: React.ReactNode;
  fill?: boolean;
}> = ({ icon, title, text, actions, fill }) => (
  <div className={`empty${fill ? ' empty--fill' : ''}`}>
    {icon && <div className="empty__icon">{icon}</div>}
    <div className="empty__title">{title}</div>
    {text && <div className="empty__text">{text}</div>}
    {actions && <div className="empty__actions">{actions}</div>}
  </div>
);

export const CopyButton: React.FC<{ text: string | (() => string | Promise<string>); label?: string; size?: 'xs' | 'sm' | 'md'; onCopied?: () => void }> = ({
  text,
  label = 'Copy',
  size = 'sm',
  onCopied
}) => {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? 'Copied' : label}
      size={size}
      onClick={async e => {
        e.stopPropagation();
        const value = typeof text === 'function' ? await text() : text;
        if (await copyText(value)) {
          setCopied(true);
          onCopied?.();
          window.setTimeout(() => setCopied(false), 1200);
        }
      }}
    >
      {copied ? <Check size={size === 'xs' ? 12 : 14} className="text-success" /> : <Copy size={size === 'xs' ? 12 : 13} />}
    </IconButton>
  );
};

// ------------------------------------------------------------------ dialog

export const Dialog: React.FC<{
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'default' | 'warning' | 'danger';
  wide?: boolean;
  /** A full-height panel on the right instead of a centred dialog */
  side?: boolean;
  footer?: React.ReactNode;
  children?: React.ReactNode;
  dismissible?: boolean;
}> = ({ open, onClose, title, description, icon, tone = 'default', wide, side, footer, children, dismissible = true }) => {
  useEffect(() => {
    if (!open || !dismissible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, dismissible]);

  if (!open) return null;
  return createPortal(
    <div
      className={`dialog-backdrop${side ? ' dialog-backdrop--side' : ''}`}
      onMouseDown={e => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`dialog${wide ? ' dialog--wide' : ''}${side ? ' dialog--side' : ''}`} role="dialog" aria-modal="true">
        <div className="dialog__header">
          {icon && <div className={`dialog__icon${tone !== 'default' ? ` dialog__icon--${tone}` : ''}`}>{icon}</div>}
          <div className="grow">
            <div className="dialog__title">{title}</div>
            {description && <div className="dialog__desc">{description}</div>}
          </div>
          {dismissible && (
            <IconButton label="Close" size="sm" className="dialog__close" onClick={onClose}>
              <X size={16} />
            </IconButton>
          )}
        </div>
        {children && <div className="dialog__body">{children}</div>}
        {footer && <div className="dialog__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  );
};

// -------------------------------------------------------------------- menu

export interface MenuItem {
  key?: string;
  label?: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  hint?: React.ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  type?: 'separator' | 'label';
}

export const Menu: React.FC<{
  items: MenuItem[];
  anchor: { x: number; y: number; width?: number; height?: number };
  align?: 'start' | 'end';
  onClose: () => void;
}> = ({ items, anchor, align = 'start', onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [focused, setFocused] = useState(-1);
  const actionable = useMemo(() => items.map((it, i) => (!it.type && !it.disabled ? i : -1)).filter(i => i >= 0), [items]);
  // The window listeners read the latest state through refs, so hovering items
  // (which changes `focused`) doesn't re-register them on every move.
  const live = useRef({ actionable, focused, items, onClose });
  live.current = { actionable, focused, items, onClose };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const aw = anchor.width || 0;
    const ah = anchor.height || 0;
    let left = align === 'end' ? anchor.x + aw - w : anchor.x;
    let top = anchor.y + ah + (ah ? 4 : 0);
    if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
    if (left < 8) left = 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, (ah ? anchor.y - h - 4 : window.innerHeight - h - 8));
    setPos({ left, top });
  }, [anchor, align]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) live.current.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      const { actionable, focused, items, onClose } = live.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setFocused(prev => {
          const idx = actionable.indexOf(prev);
          const next = e.key === 'ArrowDown' ? (idx + 1) % actionable.length : (idx - 1 + actionable.length) % actionable.length;
          return actionable[next] ?? -1;
        });
      } else if (e.key === 'Enter' && focused >= 0) {
        e.preventDefault();
        const item = items[focused];
        onClose();
        item?.onSelect?.();
      }
    };
    const onBlur = () => live.current.onClose();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, []);

  return createPortal(
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onContextMenu={e => e.preventDefault()}
    >
      {items.map((item, i) => {
        if (item.type === 'separator') return <div key={item.key || `sep-${i}`} className="menu__sep" />;
        if (item.type === 'label') return <div key={item.key || `lbl-${i}`} className="menu__label">{item.label}</div>;
        return (
          <button
            key={item.key || i}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={`menu__item${item.danger ? ' menu__item--danger' : ''}${focused === i ? ' is-focused' : ''}`}
            onMouseEnter={() => setFocused(i)}
            onClick={() => {
              onClose();
              item.onSelect?.();
            }}
          >
            {item.icon}
            <span className="menu__text">
              <span>{item.label}</span>
              {item.description && <span className="menu__desc">{item.description}</span>}
            </span>
            {item.hint && <span className="menu__hint">{item.hint}</span>}
          </button>
        );
      })}
    </div>,
    document.body
  );
};

/** Wrap any trigger element to open a menu below it. */
export const Dropdown: React.FC<{
  items: MenuItem[] | (() => MenuItem[]);
  align?: 'start' | 'end';
  children: (props: { onClick: (e: React.MouseEvent) => void; 'aria-expanded': boolean }) => React.ReactNode;
}> = ({ items, align = 'end', children }) => {
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [resolved, setResolved] = useState<MenuItem[]>([]);
  const onClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (anchor) {
        setAnchor(null);
        return;
      }
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setResolved(typeof items === 'function' ? items() : items);
      setAnchor({ x: r.left, y: r.top, width: r.width, height: r.height });
    },
    [anchor, items]
  );
  return (
    <>
      {children({ onClick, 'aria-expanded': !!anchor })}
      {anchor && <Menu items={resolved} anchor={anchor} align={align} onClose={() => setAnchor(null)} />}
    </>
  );
};

/** Right-click menus. */
export function useContextMenu() {
  const [state, setState] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const open = useCallback((e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY, items });
  }, []);
  const element = state ? <Menu items={state.items} anchor={{ x: state.x, y: state.y }} onClose={() => setState(null)} /> : null;
  return { open, element };
}
