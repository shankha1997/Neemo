import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './ScreenshotEditor.css';
import {
  ArrowUpRight,
  Check,
  Circle,
  Copy,
  Download,
  Eraser,
  Highlighter,
  Minus,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  X
} from 'lucide-react';

/**
 * Snipping-Tool style editor for a page screenshot: pen, highlighter, shapes,
 * arrows, text and an eraser, then copy or save. Everything is drawn on a
 * canvas at the screenshot's own resolution, so the exported PNG is sharp.
 */

type Tool = 'pen' | 'highlighter' | 'rect' | 'ellipse' | 'arrow' | 'line' | 'text' | 'eraser';
type Point = { x: number; y: number };
type Shape =
  | { kind: 'pen'; color: string; width: number; points: Point[] }
  | { kind: 'highlighter'; color: string; width: number; points: Point[] }
  | { kind: 'rect' | 'ellipse' | 'arrow' | 'line'; color: string; width: number; a: Point; b: Point }
  | { kind: 'text'; color: string; size: number; at: Point; text: string };

const COLORS = ['#ef4f5f', '#f8d149', '#3ab757', '#256fef', '#1c1c1c', '#ffffff'];
const WIDTHS = [2, 4, 8];

const TOOLS: Array<{ id: Tool; label: string; key: string; icon: React.ReactNode }> = [
  { id: 'pen', label: 'Pen', key: 'P', icon: <Pencil size={16} /> },
  { id: 'highlighter', label: 'Highlighter', key: 'H', icon: <Highlighter size={16} /> },
  { id: 'rect', label: 'Rectangle (Shift for a square)', key: 'R', icon: <Square size={16} /> },
  { id: 'ellipse', label: 'Ellipse (Shift for a circle)', key: 'O', icon: <Circle size={16} /> },
  { id: 'arrow', label: 'Arrow', key: 'A', icon: <ArrowUpRight size={16} /> },
  { id: 'line', label: 'Line', key: 'L', icon: <Minus size={16} /> },
  { id: 'text', label: 'Text', key: 'T', icon: <Type size={16} /> },
  { id: 'eraser', label: 'Eraser (click a mark to remove it)', key: 'E', icon: <Eraser size={16} /> }
];

function draw(ctx: CanvasRenderingContext2D, s: Shape): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  if (s.kind === 'text') {
    ctx.font = `600 ${s.size}px "Google Sans Flex", "Segoe UI", sans-serif`;
    ctx.textBaseline = 'top';
    // A thin outline keeps text readable on any background.
    ctx.lineWidth = Math.max(2, s.size / 8);
    ctx.strokeStyle = s.color === '#ffffff' ? '#1c1c1c' : '#ffffff';
    s.text.split('\n').forEach((line, i) => {
      ctx.strokeText(line, s.at.x, s.at.y + i * s.size * 1.2);
      ctx.fillText(line, s.at.x, s.at.y + i * s.size * 1.2);
    });
    ctx.restore();
    return;
  }
  ctx.lineWidth = s.width;
  if (s.kind === 'pen' || s.kind === 'highlighter') {
    if (s.kind === 'highlighter') {
      ctx.globalAlpha = 0.35;
      ctx.lineCap = 'square';
    }
    ctx.beginPath();
    s.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (s.points.length === 1) ctx.lineTo(s.points[0].x + 0.1, s.points[0].y);
    ctx.stroke();
  } else if (s.kind === 'rect') {
    ctx.strokeRect(Math.min(s.a.x, s.b.x), Math.min(s.a.y, s.b.y), Math.abs(s.b.x - s.a.x), Math.abs(s.b.y - s.a.y));
  } else if (s.kind === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, Math.abs(s.b.x - s.a.x) / 2, Math.abs(s.b.y - s.a.y) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(s.a.x, s.a.y);
    ctx.lineTo(s.b.x, s.b.y);
    ctx.stroke();
    if (s.kind === 'arrow') {
      const angle = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
      const head = Math.max(12, s.width * 4);
      ctx.beginPath();
      ctx.moveTo(s.b.x, s.b.y);
      ctx.lineTo(s.b.x - head * Math.cos(angle - Math.PI / 7), s.b.y - head * Math.sin(angle - Math.PI / 7));
      ctx.lineTo(s.b.x - head * Math.cos(angle + Math.PI / 7), s.b.y - head * Math.sin(angle + Math.PI / 7));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

/** Distance from p to segment a–b. */
function segDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function hits(s: Shape, p: Point, tol: number, ctx: CanvasRenderingContext2D): boolean {
  if (s.kind === 'text') {
    ctx.font = `600 ${s.size}px "Google Sans Flex", "Segoe UI", sans-serif`;
    const lines = s.text.split('\n');
    const w = Math.max(...lines.map(l => ctx.measureText(l).width));
    return p.x >= s.at.x - tol && p.x <= s.at.x + w + tol && p.y >= s.at.y - tol && p.y <= s.at.y + lines.length * s.size * 1.2 + tol;
  }
  const t = tol + s.width / 2;
  if (s.kind === 'pen' || s.kind === 'highlighter') {
    return s.points.some((pt, i) => segDist(p, i ? s.points[i - 1] : pt, pt) <= t);
  }
  if (s.kind === 'line' || s.kind === 'arrow') return segDist(p, s.a, s.b) <= t;
  const x1 = Math.min(s.a.x, s.b.x);
  const x2 = Math.max(s.a.x, s.b.x);
  const y1 = Math.min(s.a.y, s.b.y);
  const y2 = Math.max(s.a.y, s.b.y);
  if (s.kind === 'rect') {
    const nearX = p.y >= y1 - t && p.y <= y2 + t && (Math.abs(p.x - x1) <= t || Math.abs(p.x - x2) <= t);
    const nearY = p.x >= x1 - t && p.x <= x2 + t && (Math.abs(p.y - y1) <= t || Math.abs(p.y - y2) <= t);
    return nearX || nearY;
  }
  const rx = (x2 - x1) / 2;
  const ry = (y2 - y1) / 2;
  if (rx < 1 || ry < 1) return false;
  const d = Math.hypot((p.x - (x1 + rx)) / rx, (p.y - (y1 + ry)) / ry);
  return Math.abs(d - 1) * Math.min(rx, ry) <= t;
}

/** Shared by the Neemo browser (page screenshots) and Device Mirror (phone screenshots). */
export const ScreenshotEditor: React.FC<{
  /** Image URL (data: or blob:). */
  src: string;
  /** Shown under the title, e.g. the page address or the device name. */
  subtitle?: string;
  /** Suggested file name for Save (without extension). */
  fileName: string;
  /** Copy the marked-up PNG; resolves true when it worked. */
  onCopy: (dataUrl: string) => Promise<boolean>;
  /** Save the marked-up PNG; resolves the saved path, or null when cancelled. */
  onSave: (dataUrl: string, fileName: string) => Promise<string | null>;
  onClose: () => void;
}> = ({ src, subtitle, fileName, onCopy, onSave, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<Tool>('rect');
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [shapes, setShapes] = useState<Shape[]>([]);
  // Undo history as snapshots of the whole list, so erase and Clear undo like any other step.
  const [past, setPast] = useState<Shape[][]>([]);
  const [future, setFuture] = useState<Shape[][]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [textAt, setTextAt] = useState<{ at: Point; screen: Point } | null>(null);
  const [textValue, setTextValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  // Load the screenshot and size the canvas to it.
  useLayoutEffect(() => {
    const img = new Image();
    img.onload = () => {
      imageRef.current = img;
      const c = canvasRef.current;
      if (c) {
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
      }
      setReady(true);
    };
    img.src = src;
  }, [src]);

  const render = useCallback(
    (list: Shape[], extra: Shape | null) => {
      const c = canvasRef.current;
      const img = imageRef.current;
      if (!c || !img) return;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, c.width, c.height);
      // White underneath: a page without a background captures transparent but shows white in a browser.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0);
      for (const s of list) draw(ctx, s);
      if (extra) draw(ctx, extra);
    },
    []
  );
  useEffect(() => {
    if (ready) render(shapes, draft);
  }, [ready, shapes, draft, render]);

  /** Screen pixels → image pixels (the canvas is scaled down to fit). */
  const scale = () => {
    const c = canvasRef.current!;
    return c.width / c.getBoundingClientRect().width;
  };
  const toImage = (e: { clientX: number; clientY: number }): Point => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    // Clamped, so a drag that leaves the picture keeps its mark on the screenshot's edge.
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
    return { x: clamp((e.clientX - r.left) * k, c.width), y: clamp((e.clientY - r.top) * k, c.height) };
  };

  const change = (next: Shape[]) => {
    setPast(p => [...p, shapes]);
    setFuture([]);
    setShapes(next);
  };
  const commit = (s: Shape) => change([...shapes, s]);

  const commitText = () => {
    if (textAt && textValue.trim()) {
      commit({ kind: 'text', color, size: Math.round((14 + width * 2) * scale()), at: textAt.at, text: textValue.replace(/\s+$/, '') });
    }
    setTextAt(null);
    setTextValue('');
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const p = toImage(e);
    if (tool === 'text') {
      if (textAt) commitText();
      // Relative to the stage: the dialog's container-type makes it the containing block, so viewport coords would be off.
      const stage = e.currentTarget.parentElement!.getBoundingClientRect();
      setTextAt({ at: p, screen: { x: e.clientX - stage.left, y: e.clientY - stage.top } });
      return;
    }
    if (tool === 'eraser') {
      const ctx = canvasRef.current!.getContext('2d')!;
      const tol = 6 * scale();
      for (let i = shapes.length - 1; i >= 0; i--) {
        if (hits(shapes[i], p, tol, ctx)) {
          change(shapes.filter((_, j) => j !== i));
          break;
        }
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const w = (tool === 'highlighter' ? width * 4 : width) * scale();
    setDraft(tool === 'pen' || tool === 'highlighter' ? { kind: tool, color, width: w, points: [p] } : { kind: tool, color, width: w, a: p, b: p });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draft || draft.kind === 'text') return;
    let p = toImage(e);
    if (draft.kind === 'pen' || draft.kind === 'highlighter') {
      setDraft({ ...draft, points: [...draft.points, p] });
      return;
    }
    if (e.shiftKey && (draft.kind === 'rect' || draft.kind === 'ellipse')) {
      const d = Math.max(Math.abs(p.x - draft.a.x), Math.abs(p.y - draft.a.y));
      p = { x: draft.a.x + Math.sign(p.x - draft.a.x || 1) * d, y: draft.a.y + Math.sign(p.y - draft.a.y || 1) * d };
    }
    setDraft({ ...draft, b: p });
  };

  const onPointerUp = () => {
    if (!draft) return;
    const tiny = draft.kind !== 'pen' && draft.kind !== 'highlighter' && draft.kind !== 'text' && Math.hypot(draft.b.x - draft.a.x, draft.b.y - draft.a.y) < 3;
    if (!tiny) commit(draft);
    setDraft(null);
  };

  const undo = () => {
    if (!past.length) return;
    setFuture(f => [shapes, ...f]);
    setShapes(past[past.length - 1]);
    setPast(past.slice(0, -1));
  };
  const redoLast = () => {
    if (!future.length) return;
    setPast(p => [...p, shapes]);
    setShapes(future[0]);
    setFuture(future.slice(1));
  };
  const requestClose = () => {
    if (shapes.length && !window.confirm('Close the screenshot and discard your marks?')) return;
    onClose();
  };

  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(n => (n === text ? null : n)), 2200);
  };

  const exportPng = () => {
    render(shapes, null);
    return canvasRef.current!.toDataURL('image/png');
  };
  const copy = async () => {
    if (textAt) commitText();
    flash((await onCopy(exportPng())) ? 'Copied to the clipboard' : 'Could not copy the image');
  };
  const save = async () => {
    if (textAt) commitText();
    const saved = await onSave(exportPng(), fileName);
    if (saved) flash(`Saved to ${saved}`);
  };

  // Shortcuts (capture phase, so the browser's own shortcuts don't fire under the editor).
  const keys = useRef({ undo, redoLast, copy, save, onClose: requestClose, setTool });
  keys.current = { undo, redoLast, copy, save, onClose: requestClose, setTool };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === 'TEXTAREA';
      const ctrl = e.ctrlKey || e.metaKey;
      const k = keys.current;
      if (e.key === 'Escape' && !typing) k.onClose();
      else if (ctrl && e.key.toLowerCase() === 'z' && !typing) e.shiftKey ? k.redoLast() : k.undo();
      else if (ctrl && e.key.toLowerCase() === 'y' && !typing) k.redoLast();
      else if (ctrl && e.key.toLowerCase() === 'c' && !typing) void k.copy();
      else if (ctrl && e.key.toLowerCase() === 's') void k.save();
      else if (!ctrl && !e.altKey && !typing) {
        const t = TOOLS.find(x => x.key === e.key.toUpperCase());
        if (!t) return;
        k.setTool(t.id);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="shot">
      <div className="shot-dialog" role="dialog" aria-modal="true" aria-label="Screenshot">
      <div className="shot-head">
        <span className="shot-title">Screenshot</span>
        {subtitle && <span className="shot-url">{subtitle}</span>}
      </div>
      <div className="shot-bar">
        <div className="shot-group" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map(t => (
            <button
              key={t.id}
              type="button"
              className={`shot-btn${tool === t.id ? ' active' : ''}`}
              title={`${t.label} (${t.key})`}
              aria-label={t.label}
              aria-pressed={tool === t.id}
              onClick={() => setTool(t.id)}
            >
              {t.icon}
            </button>
          ))}
        </div>
        <span className="shot-sep" />
        <div className="shot-group" role="radiogroup" aria-label="Colour">
          {COLORS.map(c => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={`Colour ${c}`}
              className={`shot-swatch${color === c ? ' active' : ''}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <span className="shot-sep" />
        <div className="shot-group" role="radiogroup" aria-label="Thickness">
          {WIDTHS.map(w => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={width === w}
              aria-label={`Thickness ${w}`}
              title={['Thin', 'Medium', 'Thick'][WIDTHS.indexOf(w)]}
              className={`shot-btn${width === w ? ' active' : ''}`}
              onClick={() => setWidth(w)}
            >
              <span className="shot-dot" style={{ width: w + 4, height: w + 4 }} />
            </button>
          ))}
        </div>
        <span className="shot-sep" />
        <button type="button" className="shot-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!past.length} onClick={undo}>
          <Undo2 size={16} />
        </button>
        <button type="button" className="shot-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!future.length} onClick={redoLast}>
          <Redo2 size={16} />
        </button>
        <button
          type="button"
          className="shot-btn"
          title="Clear all marks"
          aria-label="Clear all marks"
          disabled={!shapes.length}
          onClick={() => change([])}
        >
          <Trash2 size={16} />
        </button>
        <span className="shot-grow" />
        <button type="button" className="shot-action" onClick={copy} title="Copy (Ctrl+C)" aria-label="Copy">
          <Copy size={15} /> <span className="shot-action__label">Copy</span>
        </button>
        <button type="button" className="shot-action shot-action--primary" onClick={save} title="Save as PNG (Ctrl+S)" aria-label="Save">
          <Download size={15} /> <span className="shot-action__label">Save</span>
        </button>
        <button type="button" className="shot-btn" title="Close (Esc)" aria-label="Close" onClick={requestClose}>
          <X size={17} />
        </button>
      </div>

      <div className="shot-stage">
        <canvas
          ref={canvasRef}
          className={`shot-canvas shot-canvas--${tool}`}
          // Keep focus where it is: a click on the canvas would otherwise blur (and close) the text box it just opened.
          onMouseDown={e => e.preventDefault()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
        {textAt && (
          <div className="shot-text" style={{ left: textAt.screen.x, top: textAt.screen.y }}>
            <textarea
              autoFocus
              value={textValue}
              placeholder="Type, then Enter"
              style={{ color, fontSize: 14 + width * 2 }}
              onChange={e => setTextValue(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  commitText();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setTextAt(null);
                  setTextValue('');
                }
              }}
              onBlur={commitText}
            />
            <button type="button" className="shot-btn" aria-label="Add text" onMouseDown={e => e.preventDefault()} onClick={commitText}>
              <Check size={14} />
            </button>
          </div>
        )}
      </div>
      {notice && (
        <div className="shot-notice" role="status">
          {notice}
        </div>
      )}
      </div>
    </div>
  );
};
