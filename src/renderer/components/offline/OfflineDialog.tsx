import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { useHubActions } from '../../context/ProjectHubContext';
import { connectivity, useOfflinePrompt, useOfflineRetry, useOnline } from '../../store/connectivity';
import { Button, IconButton } from '../ui';
import { OfflineIllustration } from './OfflineIllustration';

/**
 * The offline screen. Opens when the user asks for something that needs the
 * internet (a public link, the GitHub sign-in) while there is none, and closes
 * by itself as soon as the connection is back.
 */
export const OfflineDialog: React.FC = () => {
  const open = useOfflinePrompt();
  const online = useOnline();
  const { toast } = useHubActions();
  const wasOpen = useRef(false);

  // It closed because the connection returned (not because the user closed it).
  useEffect(() => {
    if (wasOpen.current && !open && online) toast('You’re back online', 'success');
    wasOpen.current = open;
  }, [open, online, toast]);

  if (!open) return null;
  return <OfflineScreen />;
};

const OfflineScreen: React.FC = () => {
  const { checking, failed, retry } = useOfflineRetry();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        connectivity.dismiss();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) connectivity.dismiss();
      }}
    >
      <div className="dialog offline" role="dialog" aria-modal="true" aria-labelledby="offline-title" data-testid="offline-screen">
        <IconButton label="Close" size="sm" className="offline__close" onClick={() => connectivity.dismiss()}>
          <X size={15} />
        </IconButton>
        <OfflineIllustration className="offline__art" />
        <h2 id="offline-title" className="offline__title">
          You’re offline
        </h2>
        <p className="offline__text">
          Neemo can’t find the internet, and public links and the GitHub sign-in need it. Everything on this computer keeps working: your
          dev servers, the Neemo browser and sharing on your local network.
        </p>
        <div className="offline__actions">
          <Button variant="primary" icon={<RefreshCw size={15} />} loading={checking} onClick={retry}>
            Try again
          </Button>
          <Button onClick={() => connectivity.dismiss()}>Close</Button>
        </div>
        <span className="offline__hint" role="status">
          {failed ? 'Still no connection.' : 'This closes by itself once you’re back online.'}
        </span>
      </div>
    </div>,
    document.body
  );
};
