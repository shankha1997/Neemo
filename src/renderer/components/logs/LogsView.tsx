import React, { useMemo, useState } from 'react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { useAllLogs } from '../../store/feeds';
import { projectName } from '../../lib/format';
import { TerminalPanel } from '../workspace/TerminalPanel';

export const LogsView: React.FC<{ initialProjectId?: string }> = ({ initialProjectId }) => {
  const { projects, clearLogs, toast } = useProjectHub();
  const all = useAllLogs();
  const [projectId, setProjectId] = useState(initialProjectId || 'all');

  const logs = useMemo(() => (projectId === 'all' ? all : all.filter(l => l.projectId === projectId)), [all, projectId]);
  const withOutput = useMemo(() => {
    const ids = new Set(all.map(l => l.projectId));
    return projects.filter(p => ids.has(p.id) || p.status !== 'stopped');
  }, [all, projects]);

  return (
    <div className="workspace">
      <TerminalPanel
        logs={logs}
        showProject={projectId === 'all'}
        onClear={() => clearLogs(projectId === 'all' ? undefined : projectId)}
        onCopied={() => toast('Output copied', 'success')}
        emptyText="Output from every dev server you start in Neemo appears here."
        toolbarStart={
          <select className="select select--sm" style={{ width: 200 }} value={projectId} onChange={e => setProjectId(e.target.value)} aria-label="Project">
            <option value="all">All projects</option>
            {withOutput.map(p => (
              <option key={p.id} value={p.id}>
                {projectName(p)}
              </option>
            ))}
          </select>
        }
      />
    </div>
  );
};
