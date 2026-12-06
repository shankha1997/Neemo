import React, { useEffect, useMemo } from 'react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { useStoredState } from '../../lib/hooks';
import { projectName } from '../../lib/format';
import { isMobileProject } from '../../../shared/mobile';
import { DevicesTab } from '../workspace/DevicesTab';

/** The Devices page: phones, emulators, Wi-Fi pairing and the live mirror, plus Run app for a chosen mobile project. */
export const DevicesView: React.FC<{ projectId?: string }> = ({ projectId }) => {
  const { projects } = useProjectHub();
  const mobile = useMemo(() => projects.filter(isMobileProject).sort((a, b) => projectName(a).localeCompare(projectName(b))), [projects]);
  const [runId, setRunId] = useStoredState('neemo.devices.runProject', '');

  // Arriving from a project's "Run on device" selects that project.
  useEffect(() => {
    if (projectId) setRunId(projectId);
  }, [projectId, setRunId]);

  const runProject = mobile.find(p => p.id === runId) ?? (mobile.length === 1 ? mobile[0] : undefined);

  return (
    <div className="devices-page">
      <div className="devices-page__header">
        <div className="grow">
          <h1 className="page__title">Devices</h1>
          <p className="page__subtitle">Android phones and emulators: connect, mirror, share your PC's internet and run your app.</p>
        </div>
        {mobile.length > 0 && (
          <label className="devices-page__run">
            <span className="field__label">Run app from</span>
            <select className="select" value={runProject?.id ?? ''} onChange={e => setRunId(e.target.value)}>
              {mobile.length > 1 && <option value="">Choose a project…</option>}
              {mobile.map(p => (
                <option key={p.id} value={p.id}>
                  {projectName(p)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <DevicesTab project={runProject} />
    </div>
  );
};
