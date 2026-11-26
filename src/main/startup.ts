import { app } from 'electron';
import { StartupStatus } from '../shared/types';

/**
 * "Start with Windows": registers Neemo under the current user's Run key
 * (HKCU\Software\Microsoft\Windows\CurrentVersion\Run), which is what Windows
 * lists in Settings › Apps › Startup and Task Manager › Startup apps.
 *
 * Windows is the source of truth, not Neemo's settings file: the user can also
 * switch the entry off in those lists, and Neemo then shows it as off.
 */

function loginItem(): { path: string; args: string[]; name: string } {
  // A portable build unpacks to a temp folder on every launch; the file the
  // user actually runs is in PORTABLE_EXECUTABLE_FILE.
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  return {
    // Windows runs the registry value as a command line and Electron writes it
    // as given, so quote both parts (install folders can contain spaces).
    path: `"${exe}"`,
    // An unpackaged run is electron.exe + the project folder; it gets its own
    // entry so a dev build never replaces the installed app's.
    args: app.isPackaged ? [] : [`"${app.getAppPath()}"`],
    name: app.isPackaged ? 'Neemo' : 'Neemo (dev)'
  };
}

export function getStartupStatus(): StartupStatus {
  if (process.platform !== 'win32') return { supported: false, enabled: false };
  try {
    const item = loginItem();
    // Not `openAtLogin`: Electron only fills that for an entry named after the
    // AppUserModelID. `launchItems` lists every Run entry that starts this
    // executable, with `enabled` false when Windows' Startup apps list has it
    // switched off.
    const state = app.getLoginItemSettings({ path: item.path, args: item.args });
    const entry = (state.launchItems || []).find(i => i.name === item.name);
    return { supported: true, enabled: !!entry && entry.enabled };
  } catch (err) {
    console.warn('[startup] Could not read the login item:', err);
    return { supported: true, enabled: false };
  }
}

export function setStartup(enabled: boolean): StartupStatus {
  if (process.platform !== 'win32') return { supported: false, enabled: false };
  try {
    const item = loginItem();
    // `enabled: true` also clears a "Disabled" mark left in Windows' Startup apps list.
    app.setLoginItemSettings({ openAtLogin: enabled, enabled: true, path: item.path, args: item.args, name: item.name });
  } catch (err) {
    console.warn('[startup] Could not change the login item:', err);
  }
  return getStartupStatus();
}
