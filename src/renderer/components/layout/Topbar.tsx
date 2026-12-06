import React from 'react';
import { ArrowLeft, ChevronRight, LoaderCircle, Moon, RefreshCw, Search, Sun } from 'lucide-react';
import { useProjectHub, useScanProgress } from '../../context/ProjectHubContext';
import { IconButton, Kbd } from '../ui';
import { projectName } from '../../lib/format';

const TITLES: Record<string, string> = {
  overview: 'Home',
  projects: 'Projects',
  ports: 'Port inspector',
  logs: 'Output',
  api: 'API Client',
  resources: 'Resources',
  devices: 'Devices',
  mcp: 'AI Agents',
  settings: 'Settings'
};

export const Topbar: React.FC = () => {
  const { view, navigate, goBack, canGoBack, getProject, setPaletteOpen, isScanning, scanProjects, settings, saveSettings, resolvedTheme } =
    useProjectHub();
  const scanProgress = useScanProgress();

  const project = view.name === 'project' ? getProject(view.projectId) : undefined;

  return (
    <header className="topbar">
      {canGoBack && (
        <IconButton label="Back (Alt+←)" size="sm" onClick={goBack}>
          <ArrowLeft size={16} />
        </IconButton>
      )}
      <div className="topbar__crumbs">
        {view.name === 'project' ? (
          <>
            <button type="button" className="topbar__crumb" onClick={() => navigate({ name: 'projects' })}>
              Projects
            </button>
            <ChevronRight size={14} className="topbar__sep" />
            <span className="truncate">{project ? projectName(project) : 'Project'}</span>
          </>
        ) : (
          <span>{TITLES[view.name]}</span>
        )}
      </div>

      <div className="topbar__actions">
        {isScanning && (
          <span className="scan-indicator" title={scanProgress?.currentPath}>
            <LoaderCircle size={13} className="spin" />
            Scanning{scanProgress ? ` · ${scanProgress.discoveredCount} found` : '…'}
          </span>
        )}
        <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)}>
          <Search size={14} />
          <span>Search projects and actions</span>
          <Kbd>Ctrl K</Kbd>
        </button>
        <IconButton
          label="Rescan projects folder"
          size="sm"
          disabled={isScanning || !settings?.activeRootDirectory}
          onClick={() => scanProjects()}
        >
          <RefreshCw size={15} className={isScanning ? 'spin' : undefined} />
        </IconButton>
        <IconButton
          label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          size="sm"
          onClick={() => saveSettings({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' }, { silent: true })}
        >
          {resolvedTheme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </IconButton>
      </div>
    </header>
  );
};
