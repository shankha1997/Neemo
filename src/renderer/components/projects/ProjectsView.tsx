import React, { useMemo, useState } from 'react';
import { FolderOpen, LayoutGrid, List, RefreshCw, SearchX } from 'lucide-react';
import { useProjectHub, ProjectFilter } from '../../context/ProjectHubContext';
import { useStoredState } from '../../lib/hooks';
import { folderName, matchesQuery, pluralize, projectName, projectPort } from '../../lib/format';
import { FRAMEWORK_DISPLAY_NAMES } from '../../../shared/constants';
import { Button, EmptyState, IconButton, SearchInput, Segmented } from '../ui';
import { ProjectCard, ProjectRow } from './ProjectCard';

type SortKey = 'status' | 'name' | 'recent';

export const ProjectsView: React.FC = () => {
  const { projects, view, settings, scanProjects, selectDirectory, isScanning } = useProjectHub();
  const initialFilter = view.name === 'projects' && view.filter ? view.filter : 'all';
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ProjectFilter>(initialFilter);
  const [framework, setFramework] = useState('all');
  const [sort, setSort] = useStoredState<SortKey>('neemo.projects.sort', 'status');
  const [layout, setLayout] = useStoredState<'grid' | 'list'>('neemo.projects.layout', 'grid');

  const counts = useMemo(
    () => ({
      all: projects.length,
      running: projects.filter(p => p.status === 'running' || p.status === 'starting').length,
      stopped: projects.filter(p => p.status === 'stopped').length,
      favorites: projects.filter(p => p.isFavorite).length,
      error: projects.filter(p => p.status === 'error').length
    }),
    [projects]
  );

  const frameworks = useMemo(() => Array.from(new Set(projects.map(p => p.framework))).sort(), [projects]);

  const visible = useMemo(() => {
    const list = projects.filter(p => {
      if (filter === 'running' && !(p.status === 'running' || p.status === 'starting')) return false;
      if (filter === 'stopped' && p.status !== 'stopped') return false;
      if (filter === 'favorites' && !p.isFavorite) return false;
      if (filter === 'error' && p.status !== 'error') return false;
      if (framework !== 'all' && p.framework !== framework) return false;
      return matchesQuery(`${projectName(p)} ${p.name} ${p.technology} ${p.framework} ${projectPort(p)} ${p.path}`, query);
    });
    const rank = (s: string) => (s === 'running' ? 0 : s === 'starting' || s === 'stopping' ? 1 : s === 'error' ? 2 : 3);
    return list.sort((a, b) => {
      if (sort === 'recent') return (b.lastUsed || 0) - (a.lastUsed || 0) || projectName(a).localeCompare(projectName(b));
      if (sort === 'name') return projectName(a).localeCompare(projectName(b));
      return (
        Number(!!b.isFavorite) - Number(!!a.isFavorite) ||
        rank(a.status) - rank(b.status) ||
        projectName(a).localeCompare(projectName(b))
      );
    });
  }, [projects, filter, framework, query, sort]);

  const filterOptions = [
    { value: 'all' as const, label: 'All', count: counts.all },
    { value: 'running' as const, label: 'Running', count: counts.running },
    { value: 'stopped' as const, label: 'Stopped', count: counts.stopped },
    { value: 'favorites' as const, label: 'Favorites', count: counts.favorites },
    ...(counts.error ? [{ value: 'error' as const, label: 'Crashed', count: counts.error }] : [])
  ];

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Projects</h1>
          <p className="page__subtitle">
            {pluralize(projects.length, 'project')}
            {settings?.activeRootDirectory ? ` in ${folderName(settings.activeRootDirectory)}` : ''}
          </p>
        </div>
        <div className="page__actions">
          <Button icon={<FolderOpen size={15} />} onClick={() => selectDirectory()}>
            Change folder
          </Button>
          <Button icon={<RefreshCw size={15} />} loading={isScanning} disabled={!settings?.activeRootDirectory} onClick={() => scanProjects()}>
            Rescan
          </Button>
        </div>
      </div>

      <div className="toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="Filter by name, framework, port or path" className="grow" />
        <Segmented value={filter} options={filterOptions} onChange={setFilter} />
        {frameworks.length > 1 && (
          <select className="select" style={{ width: 170 }} value={framework} onChange={e => setFramework(e.target.value)} aria-label="Framework">
            <option value="all">All frameworks</option>
            {frameworks.map(f => (
              <option key={f} value={f}>
                {FRAMEWORK_DISPLAY_NAMES[f]}
              </option>
            ))}
          </select>
        )}
        <select className="select" style={{ width: 150 }} value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort by">
          <option value="status">Sort: status</option>
          <option value="name">Sort: name</option>
          <option value="recent">Sort: recently used</option>
        </select>
        <div className="segmented">
          <IconButton label="Grid view" size="xs" active={layout === 'grid'} onClick={() => setLayout('grid')}>
            <LayoutGrid size={14} />
          </IconButton>
          <IconButton label="List view" size="xs" active={layout === 'list'} onClick={() => setLayout('list')}>
            <List size={14} />
          </IconButton>
        </div>
      </div>

      {projects.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<FolderOpen size={22} />}
            title="No projects yet"
            text="Choose the folder that contains your projects and Neemo will detect them automatically."
            actions={
              <Button variant="primary" icon={<FolderOpen size={15} />} onClick={() => selectDirectory()}>
                Choose folder
              </Button>
            }
          />
        </div>
      ) : visible.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<SearchX size={22} />}
            title="No projects match"
            text="Try a different search or clear the filters."
            actions={
              <Button
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                  setFramework('all');
                }}
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : layout === 'grid' ? (
        <div className="project-grid">
          {visible.map(p => (
            <ProjectCard key={p.id} project={p} />
          ))}
        </div>
      ) : (
        <div className="card" style={{ overflow: 'hidden' }}>
          {visible.map(p => (
            <ProjectRow key={p.id} project={p} />
          ))}
        </div>
      )}
    </div>
  );
};
