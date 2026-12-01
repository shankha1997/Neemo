import React, { useState } from 'react';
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
import { McpConnectDialog } from './components/mcp/McpConnectDialog';
import { McpApprovalDialog } from './components/mcp/McpApprovalDialog';
import { SettingsView } from './components/settings/SettingsView';
import { Onboarding } from './components/onboarding/Onboarding';
import { PortConflictDialog } from './components/ports/PortConflictDialog';
import { TunnelSignInDialog } from './components/ports/TunnelSignInDialog';
import { OfflineDialog } from './components/offline/OfflineDialog';
import { useEventListener } from './lib/hooks';
import { WindowControls } from './components/ui/WindowControls';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export const App: React.FC = () => {
  const { view, ready, settings, paletteOpen, setPaletteOpen, navigate, goBack, portConflict } = useProjectHub();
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
          {view.name === 'settings' && <SettingsView />}
        </main>
      </div>

      <CommandPalette />
      {portConflict && <PortConflictDialog conflict={portConflict} />}
      <TunnelSignInDialog />
      <OfflineDialog />
      <McpConnectDialog />
      <McpApprovalDialog />
      {showOnboarding && <Onboarding onSkip={() => setOnboardingDismissed(true)} />}
      <Toaster />
      <WindowControls />
    </div>
  );
};
