import React, { useCallback, useMemo } from 'react';
import {
  Activity,
  ChevronDown,
  CircleAlert,
  ExternalLink,
  FolderOpen,
  Gauge,
  Globe,
  LayoutDashboard,
  MoreHorizontal,
  RotateCw,
  ScrollText,
  Settings,
  Share2,
  Star,
  TerminalSquare,
  SquareTerminal,
  SearchX,
  Package,
  Smartphone
} from 'lucide-react';
import { ProjectMetadata } from '../../../shared/types';
import { useHubActions, useProjectHub, WorkspaceTab } from '../../context/ProjectHubContext';
import { latestLoadId, useConsole, useConsoleCounts, useNetwork, useProjectLogs } from '../../store/feeds';
import { clockTime, frameworkLabel, projectName, projectPort, projectUrl, shortPath } from '../../lib/format';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { Badge, Button, CopyButton, Dropdown, EmptyState, IconButton, StatusPill, Tabs, Uptime } from '../ui';
import { RunButton, isLive, useProjectMenu } from '../projects/projectActions';
import { TerminalPanel } from './TerminalPanel';
import { NetworkPanel } from './network/NetworkPanel';
import { ConsolePanel } from './ConsolePanel';
import { SharingTab } from './SharingTab';
import { ProjectSettingsTab } from './ProjectSettingsTab';
import { DevicesTab } from './DevicesTab';
import { ReactNativeDevControls } from './MobileDevTools';
import { isMobileProject } from '../../../shared/mobile';

const OverviewTab = React.memo(function OverviewTab({ project, browserOpen }: { project: ProjectMetadata; browserOpen: boolean }) {
  const { openProject, openInBrowser, openDevTools, openFolder, openTerminal } = useHubActions();
  const network = useNetwork(project.id);
  const consoleEntries = useConsole(project.id);
  const logs = useProjectLogs(project.id);
  const live = isLive(project.status);

  const pageStats = useMemo(() => {
    const latest = latestLoadId(network);
    const current = network.filter(e => (e.loadId || 0) === latest);
    return {
      requests: current.length,
      failed: current.filter(e => e.failed || e.status >= 400).length,
      api: current.filter(e => e.type === 'fetch').length
    };
  }, [network]);

  const consoleCounts = useMemo(() => {
    const latest = latestLoadId(consoleEntries);
    let errors = 0;
    let warnings = 0;
    for (const e of consoleEntries) {
      if ((e.loadId || 0) !== latest) continue;
      if (e.level === 'error') errors++;
      else if (e.level === 'warning') warnings++;
    }
    return { errors, warnings };
  }, [consoleEntries]);

  const problems = useMemo(() => {
    const list: Array<{ id: string; time: number; text: string; source: 'console' | 'terminal' }> = [];
    for (const e of consoleEntries) if (e.level === 'error') list.push({ id: e.id, time: e.timestamp, text: e.text, source: 'console' });
    for (const l of logs) if (l.isError) list.push({ id: l.id, time: l.timestamp, text: l.text.trim(), source: 'terminal' });
    return list.sort((a, b) => b.time - a.time).slice(0, 6);
  }, [consoleEntries, logs]);

  const scripts = Object.entries(project.availableScripts || {});

  return (
    <div className="workspace__scroll">
      <div className="grid grid--2">
        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="card__header">
              <Gauge size={15} className="subtle" />
              <span className="card__title">Dev server</span>
              <span className="spacer" />
              <StatusPill status={project.status} />
            </div>
            <div className="card__body">
              <dl className="kv">
                <dt>Local URL</dt>
                <dd className="row" style={{ gap: 4 }}>
                  <button type="button" className="url-link" onClick={() => openInBrowser(project)}>
                    {projectUrl(project)}
                  </button>
                  <CopyButton size="xs" text={projectUrl(project)} label="Copy URL" />
                </dd>
                <dt>Port</dt>
                <dd className="mono">
                  {projectPort(project)}
                  {project.allocatedPort && project.allocatedPort !== project.preferredPort && (
                    <span className="subtle"> (preferred {project.preferredPort})</span>
                  )}
                </dd>
                <dt>Process</dt>
                <dd className="mono">{project.pid ? `PID ${project.pid}` : '—'}</dd>
                <dt>Uptime</dt>
                <dd>{project.status === 'running' && project.lastStarted ? <Uptime since={project.lastStarted} /> : '—'}</dd>
                <dt>Start command</dt>
                <dd className="mono">{project.customCommand || (project.defaultScript ? `${project.packageManager} run ${project.defaultScript}` : 'auto-detected')}</dd>
              </dl>
              {project.status === 'error' && project.errorMessage && (
                <div className="callout callout--danger" style={{ marginTop: 14 }}>
                  <CircleAlert size={15} />
                  <span>{project.errorMessage}</span>
                </div>
              )}
            </div>
            <div className="card__footer">
              <RunButton project={project} />
              {live && (
                <Button size="sm" variant="ghost" icon={<ScrollText size={14} />} onClick={() => openProject(project.id, 'terminal')}>
                  View output
                </Button>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card__header">
              <CircleAlert size={15} className="subtle" />
              <span className="card__title">Recent problems</span>
              <span className="spacer" />
              <button type="button" className="link-btn" onClick={() => openProject(project.id, 'console')}>
                Console
              </button>
              <button type="button" className="link-btn" onClick={() => openProject(project.id, 'terminal')}>
                Terminal
              </button>
            </div>
            <div className="card__body">
              {problems.length === 0 ? (
                <div className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
                  No errors from the dev server or the browser. 🎉
                </div>
              ) : (
                problems.map(p => (
                  <div key={p.id} className="problem">
                    <Badge tone={p.source === 'console' ? 'danger' : 'warning'}>{p.source === 'console' ? 'Browser' : 'Server'}</Badge>
                    <span className="problem__text grow">{p.text}</span>
                    <span className="problem__time tnum">{clockTime(p.time)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="card__header">
              <Globe size={15} className="subtle" />
              <span className="card__title">Neemo browser</span>
              <span className="spacer" />
              {browserOpen ? <Badge tone="success">Open · capturing</Badge> : <Badge>Closed</Badge>}
            </div>
            <div className="card__body">
              <div className="stats" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                <button type="button" className="stat" onClick={() => openProject(project.id, 'network')}>
                  <span className="stat__label">Requests</span>
                  <span className="stat__value">{pageStats.requests}</span>
                  <span className="stat__hint">{pageStats.api} API calls</span>
                </button>
                <button type="button" className={`stat${pageStats.failed ? ' stat--danger' : ''}`} onClick={() => openProject(project.id, 'network')}>
                  <span className="stat__label">Failed</span>
                  <span className="stat__value">{pageStats.failed}</span>
                  <span className="stat__hint">4xx, 5xx or blocked</span>
                </button>
                <button type="button" className={`stat${consoleCounts.errors ? ' stat--danger' : ''}`} onClick={() => openProject(project.id, 'console')}>
                  <span className="stat__label">Console errors</span>
                  <span className="stat__value">{consoleCounts.errors}</span>
                  <span className="stat__hint">{consoleCounts.warnings} warnings</span>
                </button>
              </div>
              <p className="subtle" style={{ fontSize: 'var(--text-xs)', marginTop: 12, lineHeight: 1.5 }}>
                Counts are for the current page. The Neemo browser runs your app exactly like Chrome and records traffic through the DevTools
                Protocol — DevTools is docked inside it (F12).
              </p>
            </div>
            <div className="card__footer">
              <Button size="sm" variant="primary" icon={<Globe size={14} />} onClick={() => openInBrowser(project)}>
                {live ? 'Open browser' : 'Start & open'}
              </Button>
              <Button size="sm" variant="ghost" icon={<TerminalSquare size={14} />} disabled={!live} onClick={() => openDevTools(project.id)}>
                DevTools
              </Button>
              <Button size="sm" variant="ghost" icon={<ExternalLink size={14} />} disabled={!live} onClick={() => openInBrowser(project, { external: true })}>
                Default browser
              </Button>
            </div>
          </div>

          <div className="card">
            <div className="card__header">
              <Package size={15} className="subtle" />
              <span className="card__title">Project</span>
            </div>
            <div className="card__body">
              <dl className="kv">
                <dt>Framework</dt>
                <dd>{frameworkLabel(project)}</dd>
                <dt>Technology</dt>
                <dd>{project.technology}</dd>
                <dt>Runtime</dt>
                <dd>
                  {project.runtime} · {project.packageManager}
                </dd>
                <dt>Folder</dt>
                <dd className="row" style={{ gap: 6 }}>
                  <span className="mono truncate" title={project.path}>
                    {project.path}
                  </span>
                </dd>
              </dl>
              {scripts.length > 0 && (
                <>
                  <div className="field__label" style={{ margin: '16px 0 8px' }}>
                    Scripts
                  </div>
                  <div className="row row--wrap" style={{ gap: 6 }}>
                    {scripts.slice(0, 14).map(([name, cmd]) => (
                      <span key={name} className={`badge${name === project.defaultScript ? ' badge--accent' : ' badge--outline'}`} title={cmd}>
                        {name}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="card__footer">
              <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => openFolder(project.path)}>
                Open folder
              </Button>
              <Button size="sm" variant="ghost" icon={<SquareTerminal size={14} />} onClick={() => openTerminal(project.path)}>
                Open terminal
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

/** Tab bar with live error counts. It subscribes to the feeds itself, so new output only re-renders the tab bar. */
const WorkspaceTabs = React.memo(function WorkspaceTabs({ projectId, tab, mobile }: { projectId: string; tab: WorkspaceTab; mobile: boolean }) {
  const { openProject } = useHubActions();
  const logs = useProjectLogs(projectId);
  const network = useNetwork(projectId);
  const { errors } = useConsoleCounts(projectId);

  const terminalErrors = useMemo(() => {
    let n = 0;
    for (const l of logs) if (l.isError) n++;
    return n;
  }, [logs]);
  const failedRequests = useMemo(() => {
    const latest = latestLoadId(network);
    let n = 0;
    for (const e of network) if ((e.loadId || 0) === latest && (e.failed || e.status >= 400)) n++;
    return n;
  }, [network]);

  return (
    <Tabs
      value={tab}
      onChange={t => openProject(projectId, t)}
      tabs={[
        { value: 'overview', label: 'Overview', icon: <LayoutDashboard size={14} /> },
        { value: 'terminal', label: 'Terminal', icon: <ScrollText size={14} />, count: terminalErrors, tone: 'danger' },
        ...(mobile ? [{ value: 'devices' as const, label: 'Devices', icon: <Smartphone size={14} /> }] : []),
        { value: 'network', label: 'Network', icon: <Activity size={14} />, count: failedRequests || undefined, tone: 'danger' },
        { value: 'console', label: 'Console', icon: <TerminalSquare size={14} />, count: errors, tone: 'danger' },
        { value: 'sharing', label: 'Ports & sharing', icon: <Share2 size={14} /> },
        { value: 'settings', label: 'Settings', icon: <Settings size={14} /> }
      ]}
    />
  );
});

/** The Terminal tab: subscribes to its project's output so the rest of the workspace doesn't re-render per line. */
const ProjectTerminal = React.memo(function ProjectTerminal({ projectId, live }: { projectId: string; live: boolean }) {
  const { clearLogs, toast } = useHubActions();
  const logs = useProjectLogs(projectId);
  const onClear = useCallback(() => clearLogs(projectId), [clearLogs, projectId]);
  const onCopied = useCallback(() => toast('Output copied', 'success'), [toast]);
  return (
    <TerminalPanel
      logs={logs}
      onClear={onClear}
      onCopied={onCopied}
      emptyText={live ? 'Waiting for output…' : 'Start the project to see its dev server output here.'}
    />
  );
});

export const ProjectWorkspace: React.FC<{ projectId: string; tab: WorkspaceTab }> = ({ projectId, tab }) => {
  const { getProject, projects, browserSessions, openInBrowser, openDevTools, restartProject, toggleFavorite, openFolder, navigate, openProject, toast } = useProjectHub();
  const project = useMemo(() => projects.find(p => p.id === projectId), [projects, projectId]);
  const menu = useProjectMenu(project || (getProject(projectId) as ProjectMetadata));

  if (!project) {
    return (
      <div className="page">
        <EmptyState
          icon={<SearchX size={22} />}
          title="Project not found"
          text="It may have been removed or renamed. Rescan your projects folder to refresh the list."
          actions={<Button onClick={() => navigate({ name: 'projects' })}>Back to projects</Button>}
        />
      </div>
    );
  }

  const live = isLive(project.status);
  const mobile = isMobileProject(project);
  const shownTab: WorkspaceTab = tab === 'devices' && !mobile ? 'overview' : tab;
  const reactNative = project.framework === 'react-native';
  const inspectOnDevice = async () => {
    const res = await window.projectHubAPI.mobileDevAction(project.id, 'inspect-webview');
    toast(res.success ? res.message || 'Done' : res.error || 'Could not open the inspector', res.success ? 'success' : 'error');
  };

  return (
    <div className="workspace">
      <div className="workspace__header">
        <span className="fw-tile fw-tile--lg">
          <FrameworkIcon framework={project.framework} size={26} />
        </span>
        <div className="grow">
          <div className="workspace__title">
            <span className="truncate">{projectName(project)}</span>
            <IconButton
              label={project.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              size="xs"
              onClick={() => toggleFavorite(project.id)}
              style={{ color: project.isFavorite ? '#f5b83d' : 'var(--text-4)' }}
            >
              <Star size={15} fill={project.isFavorite ? 'currentColor' : 'none'} />
            </IconButton>
            <StatusPill status={project.status} />
          </div>
          <div className="workspace__sub">
            <span>{frameworkLabel(project)}</span>
            <span>·</span>
            <span className="mono">:{projectPort(project)}</span>
            <span>·</span>
            <button type="button" className="workspace__path" onClick={() => openFolder(project.path)} title={`${project.path} — open folder`}>
              <FolderOpen size={12} />
              <span className="truncate">{shortPath(project.path, 3)}</span>
            </button>
          </div>
        </div>
        <div className="workspace__actions">
          {mobile && (
            <Button variant="secondary" icon={<Smartphone size={15} />} onClick={() => openProject(project.id, 'devices')}>
              Run on device
            </Button>
          )}
          {reactNative ? (
            <ReactNativeDevControls project={project} live={live} />
          ) : (
            <div className="split-btn">
              <Button variant="secondary" icon={<Globe size={15} />} onClick={() => openInBrowser(project)}>
                {live ? 'Open in browser' : 'Start & open'}
              </Button>
              <Dropdown
                items={[
                  { key: 'neemo', label: 'Neemo browser', description: 'Chromium with DevTools and exact capture', icon: <Globe size={15} />, onSelect: () => openInBrowser(project) },
                  { key: 'external', label: 'Default browser', icon: <ExternalLink size={15} />, disabled: !live, onSelect: () => openInBrowser(project, { external: true }) },
                  { type: 'separator' },
                  { key: 'devtools', label: 'DevTools — Console', icon: <TerminalSquare size={15} />, disabled: !live, onSelect: () => openDevTools(project.id, 'console') },
                  { key: 'devtools-net', label: 'DevTools — Network', icon: <Activity size={15} />, disabled: !live, onSelect: () => openDevTools(project.id, 'network') },
                  ...(mobile
                    ? [
                        { type: 'separator' as const },
                        {
                          key: 'inspect-device',
                          label: 'Inspect app on device',
                          description: "Chrome's inspector for the app's WebView on a connected phone",
                          icon: <Smartphone size={15} />,
                          onSelect: inspectOnDevice
                        }
                      ]
                    : [])
                ]}
              >
                {props => (
                  <Button variant="secondary" aria-label="More ways to open" {...props}>
                    <ChevronDown size={14} />
                  </Button>
                )}
              </Dropdown>
            </div>
          )}
          {live && !reactNative && (
            <IconButton label="Restart" onClick={() => restartProject(project.id)}>
              <RotateCw size={16} />
            </IconButton>
          )}
          <RunButton project={project} size="md" />
          <Dropdown items={menu}>
            {props => (
              <IconButton label="More actions" {...props}>
                <MoreHorizontal size={17} />
              </IconButton>
            )}
          </Dropdown>
        </div>
      </div>

      <WorkspaceTabs projectId={project.id} tab={shownTab} mobile={mobile} />

      <div className="workspace__body">
        {shownTab === 'overview' && <OverviewTab project={project} browserOpen={!!browserSessions[project.id]} />}
        {shownTab === 'terminal' && <ProjectTerminal projectId={project.id} live={live} />}
        {shownTab === 'network' && <NetworkPanel project={project} />}
        {shownTab === 'console' && <ConsolePanel project={project} />}
        {shownTab === 'devices' && <DevicesTab project={project} />}
        {shownTab === 'sharing' && <SharingTab project={project} />}
        {shownTab === 'settings' && <ProjectSettingsTab project={project} />}
      </div>
    </div>
  );
};
