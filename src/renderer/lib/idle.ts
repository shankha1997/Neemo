/**
 * Marks <html data-idle> while this window is not focused or not visible.
 *
 * An endless animation makes the compositor draw a new frame 60 times a
 * second for as long as it runs — even with Neemo sitting unfocused on a
 * second screen. The stylesheet pauses the endless decorative loop (the
 * network "Recording" light) under [data-idle]; it resumes on focus. Finite
 * decorations are not paused: they finish and free their GPU layers.
 */
export function trackWindowIdle(): void {
  const root = document.documentElement;
  const sync = () => {
    const idle = document.visibilityState !== 'visible' || !document.hasFocus();
    if (idle) root.setAttribute('data-idle', '');
    else root.removeAttribute('data-idle');
  };
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
}
