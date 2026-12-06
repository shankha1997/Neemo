/** The program's file name from a command line: `"C:\x\node.exe" server.js` → `node.exe`. */
export function processLabel(command: string, pid: number): string {
  const exe = command.startsWith('"') ? command.slice(1, command.indexOf('"', 1)) : command.split(' ')[0];
  return exe.split(/[\\/]/).pop() || `PID ${pid}`;
}

/** Windows' own services: no readable command line (another user's process) or run from the Windows folder. */
export function isSystemProcess(command: string, pid: number): boolean {
  return pid === 4 || !command || /^"?[a-z]:\\windows\\/i.test(command);
}
