import React from 'react';
import {
  Share2,
  Activity,
  Bug,
  ExternalLink,
  FolderOpen,
  Globe,
  Link2,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Settings,
  Smartphone,
  Square,
  SquareTerminal,
  Star,
  TerminalSquare
} from 'lucide-react';
import { MobileDevAction, ProjectMetadata } from '../../../shared/types';
import { useHubActions, usePendingAction } from '../../context/ProjectHubContext';
import { copyText, projectUrl } from '../../lib/format';
import { openDevicePicker } from '../../store/devices';
import { Button, MenuItem } from '../ui';

export function isLive(status: string): boolean {
  return status === 'running' || status === 'starting';
}

export function useProjectMenu(project: ProjectMetadata): () => MenuItem[] {
  const ctx = useHubActions();
  return () => {
    const live = isLive(project.status);
    const rn = project.framework === 'react-native';
    const devAction = async (action: MobileDevAction) => {
      const res = await window.projectHubAPI.mobileDevAction(project.id, action);
      ctx.toast(res.success ? res.message || 'Done' : res.error || 'Something went wrong', res.success ? 'success' : 'error');
    };
    // React Native's dev server (Metro) has no page to browse: offer the device and its tools instead.
    const openItems: MenuItem[] = rn
      ? [
          { key: 'device', label: 'Run on device', icon: <Smartphone size={15} />, onSelect: () => openDevicePicker(project.id) },
          { key: 'rn-devtools', label: 'React Native DevTools', icon: <Bug size={15} />, hint: 'j', disabled: !live, onSelect: () => devAction('devtools') },
          { key: 'rn-reload', label: 'Reload app', icon: <RefreshCw size={15} />, hint: 'r', disabled: !live, onSelect: () => devAction('reload') }
        ]
      : [
      {
        key: 'browser',
        label: live ? 'Open in Neemo browser' : 'Start & open in Neemo browser',
        icon: <Globe size={15} />,
        onSelect: () => ctx.openInBrowser(project)
      },
      {
        key: 'external',
        label: 'Open in default browser',
        icon: <ExternalLink size={15} />,
        disabled: !live,
        onSelect: () => ctx.openInBrowser(project, { external: true })
      },
      {
        key: 'devtools',
        label: 'Open DevTools',
        icon: <TerminalSquare size={15} />,
        hint: 'F12',
        disabled: !live,
        onSelect: () => ctx.openDevTools(project.id)
      }
        ];
    const items: MenuItem[] = [
      ...openItems,
      { type: 'separator' },
      { key: 'network', label: 'Network requests', icon: <Activity size={15} />, onSelect: () => ctx.openProject(project.id, 'network') },
      { key: 'output', label: 'Logs', icon: <ScrollText size={15} />, onSelect: () => ctx.openProject(project.id, 'logs') },
      { key: 'share', label: 'Share…', icon: <Share2 size={15} />, onSelect: () => ctx.openProject(project.id, 'sharing') },
      { type: 'separator' }
    ];
    if (live) {
      items.push({ key: 'restart', label: rn ? 'Restart Metro' : 'Restart', icon: <RotateCw size={15} />, onSelect: () => ctx.restartProject(project.id) });
    }
    items.push(
      { key: 'folder', label: 'Open folder', icon: <FolderOpen size={15} />, onSelect: () => ctx.openFolder(project.path) },
      { key: 'terminal', label: 'Open terminal here', icon: <SquareTerminal size={15} />, onSelect: () => ctx.openTerminal(project.path) },
      {
        key: 'copy',
        label: 'Copy local URL',
        icon: <Link2 size={15} />,
        onSelect: async () => {
          if (await copyText(projectUrl(project))) ctx.toast('URL copied', 'success');
        }
      },
      { type: 'separator' },
      {
        key: 'fav',
        label: project.isFavorite ? 'Remove from favorites' : 'Add to favorites',
        icon: <Star size={15} />,
        onSelect: () => ctx.toggleFavorite(project.id)
      },
      { key: 'settings', label: 'Project settings', icon: <Settings size={15} />, onSelect: () => ctx.openProject(project.id, 'settings') }
    );
    return items;
  };
}

/** Start / Stop button that reflects in-flight actions. */
export const RunButton = React.memo(function RunButton({
  project,
  size = 'sm',
  variant = 'solid'
}: {
  project: ProjectMetadata;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'solid' | 'quiet';
}) {
  const { startProject, stopProject } = useHubActions();
  const action = usePendingAction(project.id);
  const iconSize = size === 'md' ? 14 : 13;

  if (project.status === 'running' || project.status === 'starting' || project.status === 'stopping') {
    const stopping = action === 'stop' || project.status === 'stopping';
    return (
      <Button
        size={size}
        variant={variant === 'solid' ? 'secondary' : 'ghost'}
        loading={stopping || action === 'restart'}
        icon={<Square size={iconSize - 2} fill="currentColor" />}
        onClick={e => {
          e.stopPropagation();
          stopProject(project.id);
        }}
        title={project.status === 'starting' ? 'Cancel start' : 'Stop the dev server'}
      >
        {stopping ? 'Stopping' : action === 'restart' ? 'Restarting' : 'Stop'}
      </Button>
    );
  }

  return (
    <Button
      size={size}
      // Lists show many Start buttons at once, so they use the soft (tonal) red; a lone
      // full-size button stays solid.
      variant={variant !== 'solid' ? 'ghost' : size === 'md' ? 'primary' : 'tonal'}
      loading={action === 'start'}
      icon={<Play size={iconSize} fill="currentColor" />}
      onClick={e => {
        e.stopPropagation();
        // A React Native app needs a phone to run on: pick it first (Metro starts with the build).
        if (project.framework === 'react-native') openDevicePicker(project.id);
        else startProject(project.id);
      }}
      title={project.framework === 'react-native' ? 'Choose a device and run the app' : 'Start the dev server'}
    >
      {action === 'start' ? 'Starting' : 'Start'}
    </Button>
  );
});
