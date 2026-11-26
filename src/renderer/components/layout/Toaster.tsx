import React from 'react';
import { CircleCheck, CircleX, Info, X } from 'lucide-react';
import { useHubActions, useToasts } from '../../context/ProjectHubContext';
import { Button, IconButton } from '../ui';

export const Toaster: React.FC = () => {
  const toasts = useToasts();
  const { dismissToast } = useHubActions();
  return (
    <div className="toaster" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast--${t.type}`} role={t.type === 'error' ? 'alert' : 'status'}>
          <span className="toast__icon">
            {t.type === 'success' ? <CircleCheck size={16} /> : t.type === 'error' ? <CircleX size={16} /> : <Info size={16} />}
          </span>
          <div className="toast__body">
            {t.text}
            {t.action && (
              <div className="toast__action">
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    t.action!.onClick();
                    dismissToast(t.id);
                  }}
                >
                  {t.action.label}
                </Button>
              </div>
            )}
          </div>
          <IconButton label="Dismiss" size="xs" onClick={() => dismissToast(t.id)}>
            <X size={13} />
          </IconButton>
        </div>
      ))}
    </div>
  );
};
