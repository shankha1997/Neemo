import React from 'react';
import { Activity, CircleAlert, Clock, Folder, Globe, MoreHorizontal, Star } from 'lucide-react';
import { ProjectMetadata } from '../../../shared/types';
import { useHubActions } from '../../context/ProjectHubContext';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { frameworkLabel, projectName, projectPort, shortPath } from '../../lib/format';
import { Button, Dropdown, IconButton, StatusPill, TimeAgo, Uptime, useContextMenu } from '../ui';
import { RunButton, isLive, useProjectMenu } from './projectActions';
import { CpuSparkline } from './CpuSparkline';

/**
 * Cards and rows only re-render when their own project changes: they read the
 * stable action functions (not the whole app state) and their time labels
 * tick by themselves.
 */
export const ProjectCard = React.memo(function ProjectCard({ project }: { project: ProjectMetadata }) {
  const { openProject, toggleFavorite, openInBrowser } = useHubActions();
  const menu = useProjectMenu(project);
  const ctxMenu = useContextMenu();
  const live = isLive(project.status);
  const port = projectPort(project);

  return (
    <div
      className={`project-card${project.status === 'running' ? ' is-running' : ''}`}
      onClick={() => openProject(project.id)}
      onContextMenu={e => ctxMenu.open(e, menu())}
    >
      <div className="project-card__head">
        <span className="fw-tile">
          <FrameworkIcon framework={project.framework} size={21} />
        </span>
        <div className="grow">
          <div className="project-card__name truncate" title={projectName(project)}>
            {projectName(project)}
          </div>
          <div className="project-card__tech truncate">{frameworkLabel(project)}</div>
        </div>
        <IconButton
          label={project.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          size="sm"
          className={`project-card__star${project.isFavorite ? ' is-on' : ''}`}
          onClick={e => {
            e.stopPropagation();
            toggleFavorite(project.id);
          }}
        >
          <Star size={15} fill={project.isFavorite ? 'currentColor' : 'none'} />
        </IconButton>
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="project-card__path" title={project.path}>
          <Folder size={12} />
          <span className="truncate">{shortPath(project.path, 3)}</span>
        </div>
        <div className="project-card__meta">
          <StatusPill status={project.status} />
          <span className={`port-chip${project.status === 'running' ? ' port-chip--live' : ''}`}>:{port}</span>
          {project.status === 'running' && project.lastStarted ? (
            <span className="row" style={{ gap: 4 }}>
              <Clock size={11} /> <Uptime since={project.lastStarted} />
            </span>
          ) : project.lastUsed ? (
            <span>
              used <TimeAgo ts={project.lastUsed} />
            </span>
          ) : null}
        </div>
      </div>

      {project.status === 'running' && <CpuSparkline projectId={project.id} />}

      {project.status === 'error' && project.errorMessage && (
        <div className="project-card__error">
          <CircleAlert size={13} style={{ marginTop: 1 }} />
          <span className="truncate">{project.errorMessage}</span>
        </div>
      )}

      <div className="project-card__actions" onClick={e => e.stopPropagation()}>
        <RunButton project={project} />
        <Button
          size="sm"
          variant="ghost"
          icon={<Globe size={14} />}
          onClick={() => openInBrowser(project)}
          title={live ? 'Open in the Neemo browser' : 'Start and open in the Neemo browser'}
        >
          Open
        </Button>
        <span className="spacer" />
        <IconButton label="Network requests" size="sm" onClick={() => openProject(project.id, 'network')}>
          <Activity size={15} />
        </IconButton>
        <Dropdown items={menu}>
          {props => (
            <IconButton label="More actions" size="sm" {...props}>
              <MoreHorizontal size={16} />
            </IconButton>
          )}
        </Dropdown>
      </div>
      {ctxMenu.element}
    </div>
  );
});

export const ProjectRow = React.memo(function ProjectRow({ project }: { project: ProjectMetadata }) {
  const { openProject, openInBrowser } = useHubActions();
  const menu = useProjectMenu(project);
  const ctxMenu = useContextMenu();
  return (
    <div className="list-row" onClick={() => openProject(project.id)} onContextMenu={e => ctxMenu.open(e, menu())}>
      <div className="row" style={{ gap: 12, minWidth: 0 }}>
        <span className="fw-tile fw-tile--sm">
          <FrameworkIcon framework={project.framework} size={16} />
        </span>
        <div className="grow">
          <div className="row" style={{ gap: 6 }}>
            <span className="truncate" style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
              {projectName(project)}
            </span>
            {project.isFavorite && <Star size={12} fill="#f5b83d" color="#f5b83d" />}
          </div>
          <div className="subtle truncate" style={{ fontSize: 'var(--text-xs)' }} title={project.path}>
            {project.path}
          </div>
        </div>
      </div>
      <div className="subtle truncate" style={{ fontSize: 'var(--text-xs)' }}>
        {frameworkLabel(project)}
      </div>
      <div>
        <span className={`port-chip${project.status === 'running' ? ' port-chip--live' : ''}`}>:{projectPort(project)}</span>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <StatusPill status={project.status} />
        {project.status === 'running' && project.lastStarted && (
          <span className="subtle tnum" style={{ fontSize: 'var(--text-2xs)' }}>
            <Uptime since={project.lastStarted} />
          </span>
        )}
      </div>
      <div className="list-row__actions" onClick={e => e.stopPropagation()}>
        <RunButton project={project} variant="quiet" />
        <IconButton label="Open in Neemo browser" size="sm" onClick={() => openInBrowser(project)}>
          <Globe size={15} />
        </IconButton>
        <Dropdown items={menu}>
          {props => (
            <IconButton label="More actions" size="sm" {...props}>
              <MoreHorizontal size={16} />
            </IconButton>
          )}
        </Dropdown>
      </div>
      {ctxMenu.element}
    </div>
  );
});
