import React, { useMemo } from 'react';
import { Activity, Cpu, HardDrive, MemoryStick } from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { formatBytes, projectName, projectPort } from '../../lib/format';
import { ResourcePoint, useResources } from '../../store/resources';
import { EmptyState } from '../ui';
import { LineChart } from './LineChart';

const WINDOW_MS = 5 * 60 * 1000;
const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
const rate = (v: number) => `${formatBytes(v)}/s`;

function stats(points: ResourcePoint[], pick: (p: ResourcePoint) => number) {
  const recent = points.filter(p => p.at >= (points[points.length - 1]?.at ?? 0) - WINDOW_MS).map(pick);
  if (!recent.length) return { now: 0, avg: 0, peak: 0 };
  return { now: recent[recent.length - 1], avg: recent.reduce((a, b) => a + b, 0) / recent.length, peak: Math.max(...recent) };
}

export const ResourcesView: React.FC = () => {
  const { projects, openProject } = useProjectHub();
  const { latest, history } = useResources();
  const live = projects.filter(p => p.status === 'running' || p.status === 'starting');

  const totals = useMemo(() => {
    const t = { cpu: 0, mem: 0, read: 0, write: 0 };
    for (const p of live) {
      const s = latest?.projects[p.id];
      if (!s) continue;
      t.cpu += s.cpuPercent;
      t.mem += s.memoryBytes;
      t.read += s.readBps;
      t.write += s.writeBps;
    }
    return t;
  }, [latest, live]);

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Resources</h1>
          <p className="page__subtitle">CPU, memory and disk use of each running project — its dev server and every process it started. Sampled every 2 s while this page is open.</p>
        </div>
      </div>

      <div className="res-summary">
        <SummaryTile icon={<Activity size={16} />} label="Running projects" value={String(live.length)} />
        <SummaryTile
          icon={<Cpu size={16} />}
          label="CPU (projects / machine)"
          value={latest ? `${pct(totals.cpu)} / ${pct(latest.systemCpuPercent)}` : '—'}
          hint={latest ? `${latest.cores} logical cores` : undefined}
        />
        <SummaryTile
          icon={<MemoryStick size={16} />}
          label="Memory (projects)"
          value={latest ? formatBytes(totals.mem) : '—'}
          hint={latest ? `machine ${formatBytes(latest.usedMemBytes)} of ${formatBytes(latest.totalMemBytes)} in use` : undefined}
        />
        <SummaryTile icon={<HardDrive size={16} />} label="Disk I/O (projects)" value={latest ? `${rate(totals.read)} read · ${rate(totals.write)} write` : '—'} />
      </div>

      {live.length === 0 ? (
        <EmptyState icon={<Activity size={22} />} title="Nothing running" text="Start a project and its CPU, memory and disk use show up here." />
      ) : (
        live.map(p => {
          const points = history[p.id] ?? [];
          const s = latest?.projects[p.id];
          const times = points.map(x => x.at);
          const cpu = stats(points, x => x.cpuPercent);
          const mem = stats(points, x => x.memoryBytes);
          const rd = stats(points, x => x.readBps);
          const wr = stats(points, x => x.writeBps);
          return (
            <section key={p.id} className="card res-card">
              <div className="card__header">
                <span className={`dot dot--${p.status}`} />
                <button type="button" className="res-card__name" onClick={() => openProject(p.id)}>
                  {projectName(p)}
                </button>
                <span className="port-chip">:{projectPort(p)}</span>
                <span className="subtle mono res-card__meta">
                  {s ? `${s.processCount} ${s.processCount === 1 ? 'process' : 'processes'}` : 'waiting for the first sample…'}
                  {p.pid ? ` · PID ${p.pid}` : ''}
                </span>
              </div>
              <div className="card__body res-grid">
                <div className="res-metric">
                  <div className="res-metric__head">
                    <span className="res-metric__label">CPU</span>
                    <span className="res-metric__value tnum">{pct(cpu.now)}</span>
                  </div>
                  <LineChart label={`${projectName(p)} CPU`} times={times} series={[{ name: 'CPU', color: 'var(--chart-1)', values: points.map(x => x.cpuPercent) }]} format={pct} minMax={5} maxValue={100} windowMs={WINDOW_MS} />
                  <MetricStats rows={[['avg', pct(cpu.avg)], ['peak', pct(cpu.peak)]]} />
                </div>
                <div className="res-metric">
                  <div className="res-metric__head">
                    <span className="res-metric__label">Memory</span>
                    <span className="res-metric__value tnum">{formatBytes(mem.now)}</span>
                  </div>
                  <LineChart label={`${projectName(p)} memory`} times={times} series={[{ name: 'Memory', color: 'var(--chart-1)', values: points.map(x => x.memoryBytes) }]} format={formatBytes} minMax={64 * 1024 * 1024} unit={1024 * 1024} windowMs={WINDOW_MS} />
                  <MetricStats rows={[['avg', formatBytes(mem.avg)], ['peak', formatBytes(mem.peak)], ['private', formatBytes(s?.privateBytes)]]} />
                </div>
                <div className="res-metric">
                  <div className="res-metric__head">
                    <span className="res-metric__label">Disk I/O</span>
                    <span className="res-metric__value tnum">{rate(rd.now + wr.now)}</span>
                  </div>
                  <LineChart
                    label={`${projectName(p)} disk read and write`}
                    times={times}
                    series={[
                      { name: 'Read', color: 'var(--chart-1)', values: points.map(x => x.readBps) },
                      { name: 'Write', color: 'var(--chart-2)', values: points.map(x => x.writeBps) }
                    ]}
                    format={rate}
                    minMax={64 * 1024}
                    unit={1024}
                    windowMs={WINDOW_MS}
                  />
                  <div className="res-legend">
                    <span>
                      <i style={{ background: 'var(--chart-1)' }} /> Read {rate(rd.now)}
                    </span>
                    <span>
                      <i style={{ background: 'var(--chart-2)' }} /> Write {rate(wr.now)}
                    </span>
                  </div>
                  <MetricStats rows={[['read total', formatBytes(s?.readTotal)], ['written total', formatBytes(s?.writeTotal)]]} />
                </div>
              </div>
            </section>
          );
        })
      )}
      <p className="subtle res-note">
        Memory is the working set (RAM in use). Disk I/O is what Windows counts per process, which also includes network and device I/O. Totals are since each process started.
      </p>
    </div>
  );
};

const SummaryTile: React.FC<{ icon: React.ReactNode; label: string; value: string; hint?: string }> = ({ icon, label, value, hint }) => (
  <div className="card res-tile">
    <div className="res-tile__label">
      {icon}
      {label}
    </div>
    <div className="res-tile__value tnum">{value}</div>
    {hint && <div className="res-tile__hint">{hint}</div>}
  </div>
);

const MetricStats: React.FC<{ rows: Array<[string, string]> }> = ({ rows }) => (
  <dl className="res-stats">
    {rows.map(([k, v]) => (
      <div key={k}>
        <dt>{k}</dt>
        <dd className="tnum">{v}</dd>
      </div>
    ))}
  </dl>
);
