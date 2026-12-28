import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { EXTRACTED_BUILD_BYTES, SPACE_MARGIN_BYTES } from '@shared/constants';
import type { Result, SystemInfo } from '@shared/types';

export type Run = (file: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export const defaultRun: Run = (file, args) => new Promise(resolve => {
  execFile(file, args, { timeout: 15 * 60_000 }, (error, stdout, stderr) => {
    const code = error ? (typeof (error as NodeJS.ErrnoException).code === 'number' ? (error as any).code : 1) : 0;
    resolve({ code, stdout: String(stdout), stderr: String(stderr) });
  });
});

export async function detectSystem(arch: string = process.arch, run: Run = defaultRun): Promise<SystemInfo> {
  const version = await run('/usr/bin/sw_vers', ['-productVersion']);
  const macosVersion = version.stdout.trim();
  if (arch !== 'arm64') return { arch: 'x64', rosettaNeeded: false, rosettaInstalled: false, macosVersion };
  // An Intel-only binary runs only when Rosetta is installed.
  const probe = await run('/usr/bin/arch', ['-x86_64', '/usr/bin/true']);
  return { arch: 'arm64', rosettaNeeded: true, rosettaInstalled: probe.code === 0, macosVersion };
}

export async function installRosetta(run: Run = defaultRun): Promise<Result> {
  const script = 'do shell script "/usr/sbin/softwareupdate --install-rosetta --agree-to-license" with administrator privileges';
  const result = await run('/usr/bin/osascript', ['-e', script]);
  if (result.code === 0) return { ok: true };
  if (result.stderr.includes('(-128)')) return { ok: false, reason: 'Installation annulée.' };
  return { ok: false, reason: `Rosetta n’a pas pu s’installer : ${result.stderr.trim() || `code ${result.code}`}` };
}

export async function freeSpace(dir: string): Promise<number> {
  let current = resolve(dir);
  while (!existsSync(current) && dirname(current) !== current) current = dirname(current);
  const stats = await statfs(current);
  return stats.bavail * stats.bsize;
}

export function requiredSpace(zipSize: number): number {
  return zipSize + EXTRACTED_BUILD_BYTES + SPACE_MARGIN_BYTES;
}
