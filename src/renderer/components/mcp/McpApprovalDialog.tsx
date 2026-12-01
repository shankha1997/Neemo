import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { resolveApprovalRequest, useMcpState } from '../../store/mcp';
import { Badge, Button } from '../ui';

export const McpApprovalDialog: React.FC = () => {
  const mcp = useMcpState();
  const request = mcp.pendingApprovals[0] ?? null;
  const [remainingSec, setRemainingSec] = useState(30);

  useEffect(() => {
    if (!request) return;
    const tick = () => {
      const elapsed = Date.now() - request.createdAtMs;
      setRemainingSec(Math.max(0, Math.ceil((request.timeoutMs - elapsed) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [request]);

  if (!request) return null;

  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label="Sensitive action approval">
        <div className="dialog__header">
          <div className="dialog__icon dialog__icon--warning">
            <ShieldAlert size={20} />
          </div>
          <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <h2 className="dialog__title">Approve AI Action?</h2>
              <Badge tone="warning">{remainingSec}s</Badge>
            </div>
            <p className="dialog__desc">
              <strong>{request.clientName}</strong> wants to run <code className="mono">{request.toolName}</code> on a sensitive screen.
            </p>
          </div>
        </div>

        <div className="dialog__body col" style={{ gap: 10 }}>
          <div className="callout callout--warning">
            <ShieldAlert size={15} />
            <span>{request.matchedDetail}</span>
          </div>

          <dl className="kv">
            <dt>Device</dt>
            <dd className="mono">{request.deviceId}</dd>
            {request.packageName && (
              <>
                <dt>Target app</dt>
                <dd className="mono">{request.packageName}</dd>
              </>
            )}
            <dt>Foreground app</dt>
            <dd className="mono">{request.foregroundPackage || 'unknown'}</dd>
            <dt>Reason</dt>
            <dd className="mono">{request.reason}</dd>
          </dl>

          <pre className="mcp-snippet">{JSON.stringify(request.argumentsJson, null, 2)}</pre>
        </div>

        <div className="dialog__footer" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Button variant="danger" onClick={() => void resolveApprovalRequest(request.approvalId, false)}>
            Deny
          </Button>
          <span className="spacer" />
          <Button
            variant="secondary"
            onClick={() =>
              void resolveApprovalRequest(
                request.approvalId,
                true,
                request.packageName ? 'tool_package' : request.projectId ? 'tool_project' : 'tool'
              )
            }
          >
            Always allow {request.action ? `${request.toolName}:${request.action}` : request.toolName}
            {request.packageName ? ` for ${request.packageName}` : ''}
          </Button>
          <Button variant="primary" onClick={() => void resolveApprovalRequest(request.approvalId, true)}>
            Approve once
          </Button>
        </div>
      </div>
    </div>
  );
};

