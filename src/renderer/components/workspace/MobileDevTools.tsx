import React, { useCallback, useState } from 'react';
import { Bug, ChevronDown, Menu as MenuIcon, RefreshCw } from 'lucide-react';
import { MobileDevAction, ProjectMetadata } from '../../../shared/types';
import { useHubActions } from '../../context/ProjectHubContext';
import { Button, Dropdown, IconButton } from '../ui';

/** Run a mobile developer action (reload, dev menu, DevTools, WebView inspector) with a toast for the result. */
export function useMobileDevAction(projectId: string) {
  const { toast } = useHubActions();
  const [busy, setBusy] = useState<MobileDevAction | null>(null);
  const run = useCallback(
    async (action: MobileDevAction) => {
      setBusy(action);
      try {
        const res = await window.projectHubAPI.mobileDevAction(projectId, action);
        if (res.success) toast(res.message || 'Done', action === 'reload' ? 'info' : 'success');
        else toast(res.error || 'Something went wrong', 'error');
      } finally {
        setBusy(null);
      }
    },
    [projectId, toast]
  );
  return { run, busy };
}

/**
 * React Native controls in the workspace header: Reload, and React Native DevTools with
 * the dev menu — the same as pressing r / j / d in Metro's terminal. They reach every
 * app connected to the project's Metro.
 */
export const ReactNativeDevControls = React.memo(function ReactNativeDevControls({ project, live }: { project: ProjectMetadata; live: boolean }) {
  const { run, busy } = useMobileDevAction(project.id);
  const off = live ? undefined : 'Start the project (Metro) first';
  return (
    <>
      <IconButton label={off || 'Reload app (r)'} disabled={!live || busy === 'reload'} onClick={() => run('reload')} data-testid="rn-reload">
        <RefreshCw size={16} className={busy === 'reload' ? 'spin' : undefined} />
      </IconButton>
      <div className="split-btn">
        <Button
          variant="secondary"
          icon={<Bug size={15} />}
          disabled={!live}
          loading={busy === 'devtools'}
          title={off || 'Open React Native DevTools (j)'}
          onClick={() => run('devtools')}
        >
          DevTools
        </Button>
        <Dropdown
          items={[
            {
              key: 'devtools',
              label: 'React Native DevTools',
              description: 'Console, sources, breakpoints, React components and profiler',
              icon: <Bug size={15} />,
              hint: 'j',
              disabled: !live,
              onSelect: () => run('devtools')
            },
            { key: 'reload', label: 'Reload app', description: 'Reload the JavaScript on every connected device', icon: <RefreshCw size={15} />, hint: 'r', disabled: !live, onSelect: () => run('reload') },
            {
              key: 'dev-menu',
              label: 'Open dev menu',
              description: 'Shows the React Native dev menu on the device',
              icon: <MenuIcon size={15} />,
              hint: 'd',
              disabled: !live,
              onSelect: () => run('dev-menu')
            }
          ]}
        >
          {props => (
            <Button variant="secondary" aria-label="More developer tools" disabled={!live} {...props}>
              <ChevronDown size={14} />
            </Button>
          )}
        </Dropdown>
      </div>
    </>
  );
});
