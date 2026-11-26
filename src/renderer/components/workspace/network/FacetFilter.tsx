import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Minus, X } from 'lucide-react';

export interface FacetOption {
  value: string;
  label: React.ReactNode;
  count: number;
  /** Options with the same group are listed under one header that toggles them all. */
  group?: string;
  className?: string;
}

/**
 * Toolbar button with a multi-select checkbox list (Network panel "Method" / "Status").
 * An empty selection means "everything".
 */
export const FacetFilter: React.FC<{
  label: string;
  options: FacetOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  groupLabels?: Record<string, string>;
  testId?: string;
}> = ({ label, options, selected, onChange, groupLabels = {}, testId }) => {
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const sel = new Set(selected);

  useLayoutEffect(() => {
    if (!open) return;
    const b = btnRef.current?.getBoundingClientRect();
    const p = popRef.current;
    if (!b || !p) return;
    let left = b.left;
    if (left + p.offsetWidth > window.innerWidth - 8) left = window.innerWidth - p.offsetWidth - 8;
    let top = b.bottom + 4;
    if (top + p.offsetHeight > window.innerHeight - 8) top = Math.max(8, b.top - p.offsetHeight - 4);
    setPos({ left: Math.max(8, left), top });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const close = () => setOpen(false);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const toggle = (values: string[], on: boolean) => {
    const next = new Set(selected);
    for (const v of values) (on ? next.add(v) : next.delete(v));
    onChange(options.map(o => o.value).filter(v => next.has(v)).concat(selected.filter(v => next.has(v) && !options.some(o => o.value === v))));
  };

  // Keep option order; group consecutive options that share a group.
  const sections: Array<{ group?: string; items: FacetOption[] }> = [];
  for (const o of options) {
    const last = sections[sections.length - 1];
    if (last && last.group === o.group && o.group !== undefined) last.items.push(o);
    else sections.push({ group: o.group, items: [o] });
  }

  const active = selected.length > 0;
  const summary = !active ? null : selected.length === 1 ? optionText(options.find(o => o.value === selected[0])) || selected[0] : `${selected.length}`;

  return (
    <>
      <span className={`facet-btn${active ? ' is-active' : ''}`}>
        <button
          ref={btnRef}
          type="button"
          className="facet-btn__main"
          aria-haspopup="listbox"
          aria-expanded={open}
          data-testid={testId}
          onClick={() => setOpen(o => !o)}
        >
          {label}
          {summary && <span className="facet-btn__value">{summary}</span>}
          <ChevronDown size={12} />
        </button>
        {active && (
          <button type="button" className="facet-btn__clear" aria-label={`Clear ${label} filter`} title={`Clear ${label} filter`} onClick={() => onChange([])}>
            <X size={11} />
          </button>
        )}
      </span>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="facet-pop"
            role="listbox"
            aria-multiselectable="true"
            aria-label={`${label} filter`}
            style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
          >
            <div className="facet-pop__head">
              <span>{label}</span>
              <span className="spacer" />
              <button type="button" className="facet-pop__link" onClick={() => onChange(options.map(o => o.value))} disabled={!options.length}>
                Select all
              </button>
              <button type="button" className="facet-pop__link" onClick={() => onChange([])} disabled={!active}>
                Clear
              </button>
            </div>
            <div className="facet-pop__list">
              {options.length === 0 && <div className="facet-pop__empty">No requests yet</div>}
              {sections.map((s, si) => {
                const values = s.items.map(i => i.value);
                const on = values.filter(v => sel.has(v)).length;
                return (
                  <div key={s.group || `s${si}`} className="facet-pop__section">
                    {s.group !== undefined && (
                      <FacetRow
                        state={on === 0 ? 'off' : on === values.length ? 'on' : 'mixed'}
                        label={<b>{groupLabels[s.group] || s.group}</b>}
                        count={s.items.reduce((n, i) => n + i.count, 0)}
                        onToggle={() => toggle(values, on !== values.length)}
                      />
                    )}
                    {s.items.map(o => (
                      <FacetRow
                        key={o.value}
                        indent={s.group !== undefined}
                        state={sel.has(o.value) ? 'on' : 'off'}
                        label={<span className={o.className}>{o.label}</span>}
                        count={o.count}
                        onToggle={() => toggle([o.value], !sel.has(o.value))}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

function optionText(o?: FacetOption): string | null {
  if (!o) return null;
  return typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value;
}

const FacetRow: React.FC<{
  state: 'on' | 'off' | 'mixed';
  label: React.ReactNode;
  count: number;
  indent?: boolean;
  onToggle: () => void;
}> = ({ state, label, count, indent, onToggle }) => (
  <button
    type="button"
    role="option"
    aria-selected={state === 'on'}
    aria-checked={state === 'mixed' ? 'mixed' : state === 'on'}
    className={`facet-row${indent ? ' facet-row--indent' : ''}${count === 0 ? ' is-empty' : ''}`}
    onClick={onToggle}
  >
    <span className={`facet-check facet-check--${state}`}>{state === 'on' ? <Check size={11} /> : state === 'mixed' ? <Minus size={11} /> : null}</span>
    <span className="facet-row__label">{label}</span>
    <span className="facet-row__count">{count}</span>
  </button>
);
