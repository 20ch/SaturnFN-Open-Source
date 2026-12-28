import { spawnSync } from 'node:child_process';

/** What `ps` reports for a pid, or null when it is gone; pid files outlive reboots, so a pid alone proves nothing. */
function ps(pid: number, field: 'command=' | 'comm='): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const result = spawnSync('/bin/ps', ['-ww', '-p', String(pid), '-o', field], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() || null : null;
}
/** The full command line (as launch.js checks the backend supervisor). */
export const processCommand = (pid: number) => ps(pid, 'command=');
/** The executable path (as launch.js checks the Fortnite client). */
export const processExecutable = (pid: number) => ps(pid, 'comm=');
