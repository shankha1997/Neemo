import React from 'react';
import { useProjectResources } from '../../store/resources';
import { formatBytes } from '../../lib/format';

const POINTS = 60; // the last 2 minutes at one sample per 2 s
const W = 120;
const H = 28;

/** SVG path of the last samples; the scale floor of 10 % keeps an idle server from looking busy. */
export function sparkPath(values: number[], width = W, height = H): { line: string; area: string } {
  if (values.length < 2) return { line: '', area: '' };
  const top = Math.max(10, ...values) * 1.15;
  const step = width / (POINTS - 1);
  const x0 = width - (values.length - 1) * step;
  const pts = values.map((v, i) => `${(x0 + i * step).toFixed(1)},${(height - (v / top) * height).toFixed(1)}`);
  const line = `M${pts.join('L')}`;
  return { line, area: `${line}L${width},${height}L${x0.toFixed(1)},${height}Z` };
}

/**
 * Live CPU of a running project (its whole process tree), from the Resources sampler.
 * Mounting it turns sampling on, so render it only for live projects.
 */
export const CpuSparkline = React.memo(function CpuSparkline({ projectId, compact }: { projectId: string; compact?: boolean }) {
  const history = useProjectResources(projectId);
  const recent = history ? history.slice(-POINTS) : [];
  const last = recent[recent.length - 1];
  const { line, area } = sparkPath(recent.map(p => p.cpuPercent));
  return (
    <div className={`cpu-spark${compact ? ' cpu-spark--compact' : ''}`} title="CPU of the dev server and every process it started, last 2 minutes">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {area && <path className="cpu-spark__area" d={area} />}
        {line && <path className="cpu-spark__line" d={line} />}
      </svg>
      <span className="cpu-spark__value tnum">
        {last ? (
          <>
            CPU {last.cpuPercent < 10 ? last.cpuPercent.toFixed(1) : Math.round(last.cpuPercent)}%{!compact && <> · {formatBytes(last.memoryBytes)}</>}
          </>
        ) : (
          'Measuring…'
        )}
      </span>
    </div>
  );
});
