import React, { useMemo, useState } from 'react';
import {
  Activity,
  Boxes,
  CircleAlert,
  FolderOpen,
  Square,
  Globe,
  MoreHorizontal,
  Play,
  RefreshCw,
  Rocket,
  ScrollText,
  Share2,
  Star,
  Zap
} from 'lucide-react';
import { ProjectMetadata } from '../../../shared/types';
import { useHubActions, useProjectHub } from '../../context/ProjectHubContext';
import { useConsoleCounts } from '../../store/feeds';
import { folderName, frameworkLabel, greeting, pluralize, projectName, projectPort } from '../../lib/format';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { Badge, Button, CountUp, Dropdown, EmptyState, IconButton, StatusPill, TimeAgo, Uptime } from '../ui';
import { RunButton, useProjectMenu } from '../projects/projectActions';
import { CpuSparkline } from '../projects/CpuSparkline';
import { ActivityEvent, useActivity } from '../../store/activity';

const ACTIVITY_ICON: Record<ActivityEvent['kind'], React.ReactNode> = {
  started: <Play size={13} />,
  found: <Activity size={13} />,
  stopped: <Square size={12} />,
  crashed: <CircleAlert size={13} />,
  shared: <Share2 size={13} />,
  unshared: <Share2 size={13} />
};

/** Starts, stops, crashes and shares since Neemo opened. */
const ActivityFeed: React.FC<{ names: Map<string, string>; onOpen: (id: string) => void }> = ({ names, onOpen }) => {
  const events = useActivity();
  return (
    <section className="section">
      <div className="section__header">
        <h2 className="section__title">Activity</h2>
        <span className="section__hint">Since Neemo opened</span>
      </div>
      <div className="card">
        {events.length === 0 ? (
          <p className="activity__empty subtle">Starts, stops, crashes and shared links show up here as they happen.</p>
        ) : (
          <ul className="activity">
            {events.slice(0, 8).map(e => (
              <li key={e.id}>
                <button type="button" className="activity__item" onClick={() => onOpen(e.projectId)}>
                  <span className={`activity__icon activity__icon--${e.kind}`}>{ACTIVITY_ICON[e.kind]}</span>
                  <span className="grow truncate">
                    <strong>{names.get(e.projectId) ?? 'A project'}</strong> {e.text}
                  </span>
                  <span className="subtle activity__time">
                    <TimeAgo ts={e.at} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};

const RunningRow = React.memo(function RunningRow({ project, browserOpen }: { project: ProjectMetadata; browserOpen: boolean }) {
  const { openProject, openInBrowser } = useHubActions();
  const { errors } = useConsoleCounts(project.id);
  const menu = useProjectMenu(project);

  return (
    <div className="running-row" onClick={() => openProject(project.id)}>
      <div className="row" style={{ gap: 12, minWidth: 0 }}>
        <span className="fw-tile">
          <FrameworkIcon framework={project.framework} size={20} />
        </span>
        <div className="grow">
          <div className="row" style={{ gap: 8 }}>
            <span className="truncate" style={{ fontWeight: 600 }}>
              {projectName(project)}
            </span>
            <StatusPill status={project.status} />
            {errors > 0 && (
              <Badge tone="danger" title="Console errors on the current page">
                <CircleAlert size={11} /> {errors}
              </Badge>
            )}
          </div>
          <div className="row subtle" style={{ gap: 10, fontSize: 'var(--text-xs)', marginTop: 3 }}>
            <span className="mono">localhost:{projectPort(project)}</span>
            {project.status === 'running' && project.lastStarted && (
              <span>
                up <Uptime since={project.lastStarted} />
              </span>
            )}
            {browserOpen && (
              <span className="row" style={{ gap: 4 }}>
                <Globe size={11} /> browser open
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="row" style={{ gap: 12 }} onClick={e => e.stopPropagation()}>
        {project.status === 'running' && <CpuSparkline projectId={project.id} compact />}
        <Button size="sm" variant="secondary" icon={<Globe size={14} />} onClick={() => openInBrowser(project)}>
          Open
        </Button>
        <Button size="sm" variant="ghost" icon={<Activity size={14} />} onClick={() => openProject(project.id, 'network')}>
          Network
        </Button>
        <RunButton project={project} variant="quiet" />
      </div>
      <div onClick={e => e.stopPropagation()}>
        <Dropdown items={menu}>
          {props => (
            <IconButton label="More actions" size="sm" {...props}>
              <MoreHorizontal size={16} />
            </IconButton>
          )}
        </Dropdown>
      </div>
    </div>
  );
});

export const OverviewView: React.FC = () => {
  const { projects, settings, portForwards, browserSessions, navigate, openProject, scanProjects, selectDirectory, isScanning, openInBrowser, stopProject } =
    useProjectHub();

  // The hero glow drifts only when the Overview opens in a window you're looking at (see .hero__glow--drift).
  const [heroDrift] = useState(() => document.visibilityState === 'visible' && document.hasFocus());
  const live = useMemo(() => projects.filter(p => p.status === 'running' || p.status === 'starting' || p.status === 'stopping'), [projects]);
  const crashed = useMemo(() => projects.filter(p => p.status === 'error'), [projects]);
  const quick = useMemo(() => {
    const idle = projects.filter(p => p.status === 'stopped' || p.status === 'error');
    return idle
      .sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite) || (b.lastUsed || 0) - (a.lastUsed || 0) || projectName(a).localeCompare(projectName(b)))
      .slice(0, 6);
  }, [projects]);

  const names = useMemo(() => new Map(projects.map(p => [p.id, projectName(p)])), [projects]);
  const workspace = settings?.activeRootDirectory;

  if (projects.length === 0) {
    return (
      <div className="page">
        <div className="page__header">
          <div>
            <h1 className="page__title">{greeting()}</h1>
            <p className="page__subtitle">{workspace ? `No projects found in ${workspace}` : 'Choose the folder that contains your projects to get started.'}</p>
          </div>
        </div>
        <div className="card">
          <EmptyState
            icon={<FolderOpen size={22} />}
            title={workspace ? 'No projects detected yet' : 'Pick your projects folder'}
            text={
              workspace
                ? 'Neemo looks for package.json, angular.json, .csproj, Python and Java projects. Try rescanning, increasing the scan depth in Settings, or choosing another folder.'
                : 'Neemo scans the folder for Angular, React, Next.js, Vue, .NET, Python and Java projects and lets you run each one with a click.'
            }
            actions={
              <>
                <Button variant="primary" icon={<FolderOpen size={15} />} onClick={() => selectDirectory()}>
                  {workspace ? 'Choose another folder' : 'Choose folder'}
                </Button>
                {workspace && (
                  <Button icon={<RefreshCw size={15} />} loading={isScanning} onClick={() => scanProjects()}>
                    Rescan
                  </Button>
                )}
              </>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page__header hero">
        <span className={`hero__glow${heroDrift ? ' hero__glow--drift' : ''}`} aria-hidden="true" />
        <div>
          <div className="hero__eyebrow">{greeting()}</div>
          <h1 className="page__title">{live.length ? `${pluralize(live.length, 'server')} running` : 'Nothing running'}</h1>
          <p className="page__subtitle">
            {pluralize(projects.length, 'project')} in {workspace ? folderName(workspace) : 'your workspace'}
            {crashed.length > 0 && ` · ${crashed.length} ${crashed.length === 1 ? 'needs' : 'need'} attention`}
            {portForwards.length > 0 && ` · ${pluralize(portForwards.length, 'shared link')}`}
          </p>
        </div>
        <div className="page__actions">
          <Button icon={<RefreshCw size={15} />} loading={isScanning} onClick={() => scanProjects()}>
            Rescan
          </Button>
          <Button variant="primary" icon={<Boxes size={15} />} onClick={() => navigate({ name: 'projects' })}>
            All projects
          </Button>
        </div>
      </div>

      {crashed.map(p => (
        <div key={p.id} className="attention" role="alert">
          <span className="attention__icon">
            <CircleAlert size={17} />
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="attention__title">{projectName(p)} crashed</div>
            <div className="subtle truncate" style={{ fontSize: 'var(--text-xs)' }}>
              {p.errorMessage || 'The process exited unexpectedly'}
            </div>
          </div>
          <Button size="sm" variant="ghost" icon={<ScrollText size={14} />} onClick={() => openProject(p.id, 'terminal')}>
            View output
          </Button>
          <RunButton project={p} />
        </div>
      ))}

      <div className="stats">
        <button type="button" className="stat" onClick={() => navigate({ name: 'projects' })}>
          <span className="stat__label">
            <Boxes size={14} /> Projects
          </span>
          <span className="stat__value"><CountUp value={projects.length} /></span>
          <span className="stat__hint">{projects.filter(p => p.isFavorite).length} favorites</span>
        </button>
        <button type="button" className={`stat${live.length ? ' stat--success' : ''}`} onClick={() => navigate({ name: 'projects', filter: 'running' })}>
          <span className="stat__label">
            <Zap size={14} /> Running
          </span>
          <span className="stat__value"><CountUp value={live.length} /></span>
          <span className={`stat__hint${live.length ? ' mono' : ''}`}>{live.map(p => `:${projectPort(p)}`).slice(0, 4).join('  ') || 'start one below'}</span>
        </button>
        <div className="stat">
          <span className="stat__label">
            <Globe size={14} /> Browsers open
          </span>
          <span className="stat__value"><CountUp value={Object.keys(browserSessions).length} /></span>
          <span className="stat__hint">with DevTools attached</span>
        </div>
        <button type="button" className="stat" onClick={() => navigate({ name: 'ports' })}>
          <span className="stat__label">
            <Share2 size={14} /> Shared
          </span>
          <span className="stat__value"><CountUp value={portForwards.length} /></span>
          <span className="stat__hint">{portForwards.length ? 'LAN or tunnel links' : 'share on LAN or a tunnel'}</span>
        </button>
      </div>

      <section className="section">
        <div className="section__header">
          <h2 className="section__title">Running now</h2>
          <span className="section__hint">Live dev servers and their browsers</span>
          {live.length > 1 && (
            <Button className="section__end" size="sm" variant="ghost" icon={<Square size={13} />} onClick={() => live.forEach(p => p.status !== 'stopping' && stopProject(p.id))}>
              Stop all
            </Button>
          )}
        </div>
        <div className="card">
          {live.length === 0 ? (
            <EmptyState
              icon={<Rocket size={22} />}
              title="Nothing is running"
              text="Start a project below or press Ctrl K and type its name. Frontend projects open in the Neemo browser automatically with DevTools attached."
            />
          ) : (
            live.map(p => <RunningRow key={p.id} project={p} browserOpen={!!browserSessions[p.id]} />)
          )}
        </div>
      </section>

      <ActivityFeed names={names} onOpen={openProject} />

      {quick.length > 0 && (
        <section className="section">
          <div className="section__header">
            <h2 className="section__title">Quick start</h2>
            <span className="section__hint">Favorites and recently used</span>
            <button type="button" className="link-btn" onClick={() => navigate({ name: 'projects' })}>
              View all projects
            </button>
          </div>
          <div className="grid grid--3">
            {quick.map(p => (
              <div key={p.id} className="quick-card" onClick={() => openProject(p.id)}>
                <span className="fw-tile">
                  <FrameworkIcon framework={p.framework} size={20} />
                </span>
                <div className="grow">
                  <div className="row" style={{ gap: 6 }}>
                    <span className="truncate" style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                      {projectName(p)}
                    </span>
                    {p.isFavorite && <Star size={12} fill="#f5b83d" color="#f5b83d" />}
                  </div>
                  <div className="subtle truncate" style={{ fontSize: 'var(--text-xs)', marginTop: 2 }}>
                    {frameworkLabel(p)} · :{projectPort(p)} · {p.lastUsed ? <TimeAgo ts={p.lastUsed} /> : 'not run yet'}
                  </div>
                </div>
                <IconButton
                  label={`Start ${projectName(p)} and open it`}
                  size="sm"
                  onClick={e => {
                    e.stopPropagation();
                    openInBrowser(p);
                  }}
                >
                  <Play size={15} />
                </IconButton>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
