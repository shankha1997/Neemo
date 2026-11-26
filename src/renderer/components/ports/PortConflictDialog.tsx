import React, { useEffect, useState } from 'react';
import { ArrowRight, Link2, Power, TriangleAlert } from 'lucide-react';
import { PortConflictInfo } from '../../../shared/types';
import { useProjectHub } from '../../context/ProjectHubContext';
import { Button } from '../ui';

export const PortConflictDialog: React.FC<{ conflict: PortConflictInfo }> = ({ conflict }) => {
  const { resolvePortConflict, setPortConflict, startProject } = useProjectHub();
  const [busy, setBusy] = useState<'attach' | 'kill' | 'alt' | null>(null);
  const close = () => !busy && setPortConflict(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) setPortConflict(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, setPortConflict]);

  const run = async (kind: 'attach' | 'kill' | 'alt') => {
    setBusy(kind);
    try {
      if (kind === 'alt' && conflict.suggestedPort) {
        setPortConflict(null);
        await startProject(conflict.projectId, { port: conflict.suggestedPort });
      } else {
        await resolvePortConflict(conflict.projectId, kind === 'kill');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="dialog-backdrop" onMouseDown={e => e.target === e.currentTarget && close()} onKeyDown={e => e.key === 'Escape' && close()}>
      <div className="dialog" role="alertdialog" aria-modal="true">
        <div className="dialog__header">
          <div className="dialog__icon dialog__icon--warning">
            <TriangleAlert size={20} />
          </div>
          <div className="grow">
            <div className="dialog__title">Port {conflict.port} is already in use</div>
            <div className="dialog__desc">
              {conflict.projectName} wants port <strong className="mono">{conflict.port}</strong>, but it is held by{' '}
              <strong>{conflict.processName || 'another process'}</strong>
              {conflict.pid ? ` (PID ${conflict.pid})` : ''}. Neemo never switches ports silently — choose what to do.
            </div>
          </div>
        </div>

        <div className="dialog__body col" style={{ gap: 8 }}>
          <button type="button" className="quick-card" onClick={() => run('attach')} disabled={!!busy}>
            <span className="share-option__icon">
              <Link2 size={16} />
            </span>
            <span className="grow" style={{ textAlign: 'left' }}>
              <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>It's already my app — attach to it</div>
              <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                Use the server that is running (for example one started from a terminal).
              </div>
            </span>
            <ArrowRight size={15} className="subtle" />
          </button>

          {conflict.suggestedPort && (
            <button type="button" className="quick-card" onClick={() => run('alt')} disabled={!!busy}>
              <span className="share-option__icon">
                <ArrowRight size={16} />
              </span>
              <span className="grow" style={{ textAlign: 'left' }}>
                <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                  Start on port <span className="mono">{conflict.suggestedPort}</span> instead
                </div>
                <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                  Leave the other process alone. Only for this run — the preferred port stays {conflict.port}.
                </div>
              </span>
              <ArrowRight size={15} className="subtle" />
            </button>
          )}

          <button type="button" className="quick-card" onClick={() => run('kill')} disabled={!!busy}>
            <span className="share-option__icon" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
              <Power size={16} />
            </span>
            <span className="grow" style={{ textAlign: 'left' }}>
              <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>Stop the other process and start</div>
              <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                Force-stops {conflict.processName || 'it'}
                {conflict.pid ? ` (PID ${conflict.pid})` : ''} and frees port {conflict.port}.
              </div>
            </span>
            {busy === 'kill' ? <span className="subtle">Stopping…</span> : <ArrowRight size={15} className="subtle" />}
          </button>
        </div>

        <div className="dialog__footer">
          <Button variant="ghost" onClick={close} disabled={!!busy}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
};
