import React, { useLayoutEffect, useRef, useState } from 'react';
import { clockTime } from '../../lib/format';

export interface ChartSeries {
  name: string;
  /** CSS colour (a token), e.g. var(--chart-1) */
  color: string;
  values: number[];
}

/**
 * Small time-series line chart: 2px lines, three recessive grid lines, a
 * crosshair + tooltip on hover. One y-scale only; the x-axis is the sample
 * time (a gap longer than 3 intervals breaks the line instead of bridging it).
 */
export const LineChart: React.FC<{
  times: number[];
  series: ChartSeries[];
  format: (v: number) => string;
  /** The y-axis never goes below this top value (keeps idle charts from magnifying noise). */
  minMax: number;
  maxValue?: number;
  /** Round the axis top in this unit (1024² for MB) so ticks read as whole numbers. */
  unit?: number;
  windowMs: number;
  label: string;
}> = ({ times, series, format, minMax, maxValue, unit = 1, windowMs, label }) => {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<number | null>(null);
  const height = 132;
  const pad = { top: 10, right: 8, bottom: 20, left: 52 };

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(160, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const now = times.length ? times[times.length - 1] : Date.now();
  const t0 = now - windowMs;
  const peak = Math.max(minMax, ...series.flatMap(s => s.values));
  const nice = niceCeil(peak / unit) * unit;
  const top = maxValue !== undefined ? Math.min(maxValue, nice) : nice;
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (t: number) => pad.left + ((t - t0) / windowMs) * plotW;
  const y = (v: number) => pad.top + plotH - (Math.min(v, top) / top) * plotH;

  const gapMs = times.length > 1 ? Math.max(2000, (times[times.length - 1] - times[0]) / (times.length - 1)) * 3 : Infinity;
  const path = (values: number[]) => {
    let d = '';
    for (let i = 0; i < values.length; i++) {
      if (times[i] < t0) continue;
      const broke = i === 0 || times[i] - times[i - 1] > gapMs || times[i - 1] < t0;
      d += `${broke ? 'M' : 'L'}${x(times[i]).toFixed(1)},${y(values[i]).toFixed(1)}`;
    }
    return d;
  };

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - rect.left) / rect.width) * windowMs;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < times.length; i++) {
      const d = Math.abs(times[i] - t);
      if (times[i] >= t0 && d < bestDist) {
        best = i;
        bestDist = d;
      }
    }
    setHover(best >= 0 ? best : null);
  };

  const hx = hover !== null ? x(times[hover]) : 0;
  return (
    <div ref={wrap} className="lchart">
      <svg width={width} height={height} role="img" aria-label={label}>
        {[0, 0.5, 1].map(f => (
          <g key={f}>
            <line className="lchart__grid" x1={pad.left} x2={width - pad.right} y1={y(top * f)} y2={y(top * f)} />
            <text className="lchart__tick" x={pad.left - 8} y={y(top * f) + 4} textAnchor="end">
              {format(top * f)}
            </text>
          </g>
        ))}
        <text className="lchart__tick" x={pad.left} y={height - 4}>
          −{Math.round(windowMs / 60000)} min
        </text>
        <text className="lchart__tick" x={width - pad.right} y={height - 4} textAnchor="end">
          now
        </text>
        {series.map(s => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {hover !== null && (
          <g>
            <line className="lchart__cross" x1={hx} x2={hx} y1={pad.top} y2={pad.top + plotH} />
            {series.map(s => (
              <circle key={s.name} cx={hx} cy={y(s.values[hover])} r={4} fill={s.color} className="lchart__dot" />
            ))}
          </g>
        )}
        <rect
          x={pad.left}
          y={pad.top}
          width={plotW}
          height={plotH}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      {hover !== null && (
        <div className="lchart__tip" style={{ left: Math.min(hx + 10, width - 150) }}>
          <div className="lchart__tip-time">{clockTime(times[hover])}</div>
          {series.map(s => (
            <div key={s.name} className="lchart__tip-row">
              <span className="lchart__swatch" style={{ background: s.color }} />
              {series.length > 1 && <span>{s.name}</span>}
              <span className="tnum lchart__tip-val">{format(s.values[hover])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/** 1, 2, 2.5 or 5 × a power of ten, at or above v. */
function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
