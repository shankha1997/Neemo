import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useProjectHub } from './context/ProjectHubContext';
import { Sidebar } from './components/layout/Sidebar';
import { Topbar } from './components/layout/Topbar';
import { Toaster } from './components/layout/Toaster';
import { CommandPalette } from './components/layout/CommandPalette';
import { OverviewView } from './components/overview/OverviewView';
import { ProjectsView } from './components/projects/ProjectsView';
import { ProjectWorkspace } from './components/workspace/ProjectWorkspace';
import { PortsView } from './components/ports/PortsView';
import { LogsView } from './components/logs/LogsView';
import { McpView } from './components/mcp/McpView';
import { ApiClientView } from './components/api/ApiClientView';
import { ResourcesView } from './components/resources/ResourcesView';
import { DevicesView } from './components/devices/DevicesView';
import { McpConnectDialog } from './components/mcp/McpConnectDialog';
import { McpApprovalDialog } from './components/mcp/McpApprovalDialog';
import { SettingsView } from './components/settings/SettingsView';
import { Onboarding } from './components/onboarding/Onboarding';
import { PortConflictDialog } from './components/ports/PortConflictDialog';
import { TunnelSignInDialog } from './components/ports/TunnelSignInDialog';
import { OfflineDialog } from './components/offline/OfflineDialog';
import { RunOnDeviceDialog } from './components/workspace/RunOnDeviceDialog';
import { useEventListener } from './lib/hooks';
import { WindowControls } from './components/ui/WindowControls';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export const App: React.FC = () => {
  const { view, ready, settings, paletteOpen, setPaletteOpen, navigate, goBack, goForward, portConflict } = useProjectHub();

  // Mouse back / forward buttons: DOM buttons 3 / 4, and Windows' app command as a fallback (keyboard Browser Back key).
  // The same press can arrive both ways, so one step per 250 ms per direction.
  const lastNav = useRef({ dir: '', at: 0 });
  const step = useCallback(
    (dir: 'back' | 'forward') => {
      const now = performance.now();
      if (lastNav.current.dir === dir && now - lastNav.current.at < 250) return;
      lastNav.current = { dir, at: now };
      if (dir === 'back') goBack();
      else goForward();
    },
    [goBack, goForward]
  );
  useEffect(() => window.projectHubAPI?.onAppNavigate(step), [step]);
  useEventListener('mouseup', e => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      step(e.button === 3 ? 'back' : 'forward');
    }
  });
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  useEventListener('keydown', e => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) {
      e.preventDefault();
      setPaletteOpen(!paletteOpen);
    } else if (ctrl && e.key === ',') {
      e.preventDefault();
      navigate({ name: 'settings' });
    } else if (e.altKey && e.key === 'ArrowLeft' && !isTyping(e.target)) {
      e.preventDefault();
      goBack();
    } else if (e.altKey && e.key === 'ArrowRight' && !isTyping(e.target)) {
      e.preventDefault();
      goForward();
    }
  });

  const showOnboarding = ready && !onboardingDismissed && !settings?.activeRootDirectory;

  return (
    <div className="app">
      <Sidebar />
      <div className="main">
        <Topbar />
        <main className="content">
          {view.name === 'overview' && <OverviewView />}
          {view.name === 'projects' && <ProjectsView />}
          {view.name === 'project' && <ProjectWorkspace key={view.projectId} projectId={view.projectId} tab={view.tab} />}
          {view.name === 'ports' && <PortsView />}
          {view.name === 'logs' && <LogsView initialProjectId={view.projectId} />}
          {view.name === 'mcp' && <McpView />}
          {view.name === 'api' && <ApiClientView />}
          {view.name === 'resources' && <ResourcesView />}
          {view.name === 'devices' && <DevicesView projectId={view.projectId} />}
          {view.name === 'settings' && <SettingsView />}
        </main>
      </div>

      <CommandPalette />
      {portConflict && <PortConflictDialog conflict={portConflict} />}
      <TunnelSignInDialog />
      <RunOnDeviceDialog />
      <OfflineDialog />
      <McpConnectDialog />
      <McpApprovalDialog />
      {showOnboarding && <Onboarding onSkip={() => setOnboardingDismissed(true)} />}
      <Toaster />
      <WindowControls />
    </div>
  );
};
