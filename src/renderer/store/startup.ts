import { useCallback, useEffect, useState } from 'react';
import { StartupStatus } from '../../shared/types';

/**
 * "Start with Windows". The state is read from Windows itself (the user can
 * also switch it off in Settings › Apps › Startup or Task Manager), so it is
 * re-read whenever the window gets focus back.
 */
export function useStartup(): { status: StartupStatus | null; setEnabled: (enabled: boolean) => Promise<StartupStatus | null> } {
  const [status, setStatus] = useState<StartupStatus | null>(null);

  useEffect(() => {
    let alive = true;
    const read = () => {
      window.projectHubAPI
        ?.getStartup()
        .then(s => alive && setStatus(s))
        .catch(() => undefined);
    };
    read();
    window.addEventListener('focus', read);
    return () => {
      alive = false;
      window.removeEventListener('focus', read);
    };
  }, []);

  const setEnabled = useCallback(async (enabled: boolean) => {
    if (!window.projectHubAPI) return null;
    const next = await window.projectHubAPI.setStartup(enabled);
    setStatus(next);
    return next;
  }, []);

  return { status, setEnabled };
}
