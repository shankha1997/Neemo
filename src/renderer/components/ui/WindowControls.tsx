import React, { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import type { NeemoWindowAPI } from '../../../preload/window-controls';
import '../../styles/window-controls.css';

declare global {
  interface Window {
    neemoWindow?: NeemoWindowAPI;
  }
}

/**
 * Neemo's own minimize / maximize / close buttons. Rendered once per window (the
 * app and each Neemo browser), fixed to the top-right corner above everything
 * else, so they stay usable while a dialog or the onboarding screen is open.
 * The top bars leave room for them with `--window-controls`.
 *
 * Render this AFTER the top bar in the DOM. Chromium builds the window's drag
 * area by walking the page in order, adding each `drag` element and cutting out
 * each `no-drag` one. If these buttons come first, the top bar's drag area is
 * added over them afterwards: Windows then treats them as title bar, so they
 * get no hover and swallow clicks. Synthetic (DevTools) mouse events do not
 * show this — check with a real pointer or WM_NCHITTEST.
 *
 * The icons are Lucide, the same set and stroke as the rest of the top bar
 * (refresh, theme). Lucide has no "restore window" icon; Copy (two stacked
 * squares) is the usual stand-in, mirrored in CSS so the back square sits up
 * and to the right as it does on Windows.
 */
export const WindowControls: React.FC = () => {
  const api = window.neemoWindow;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    api
      .isMaximized()
      .then(value => {
        if (alive) setMaximized(value);
      })
      .catch(() => undefined);
    const off = api.onMaximizedChange(setMaximized);
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  if (!api) return null;

  return (
    <div className="window-controls" role="group" aria-label="Window">
      <button type="button" className="window-controls__btn" title="Minimize" aria-label="Minimize" onClick={() => api.minimize()}>
        <Minus size={15} />
      </button>
      <button
        type="button"
        className="window-controls__btn"
        title={maximized ? 'Restore' : 'Maximize'}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        onClick={() => api.toggleMaximize()}
      >
        {maximized ? <Copy size={13} className="window-controls__restore" /> : <Square size={12} />}
      </button>
      <button type="button" className="window-controls__btn window-controls__btn--close" title="Close" aria-label="Close" onClick={() => api.close()}>
        <X size={15} />
      </button>
    </div>
  );
};
