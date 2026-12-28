import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { detectSystem, freeSpace, installRosetta, requiredSpace, type Run } from '../src/main/system';

function fakeRun(codes: Record<string, number>, outputs: Record<string, { stdout?: string; stderr?: string }> = {}) {
  const calls: string[] = [];
  const run: Run = async (file, args) => {
    calls.push(file);
    return { code: codes[file] ?? 0, stdout: outputs[file]?.stdout ?? '', stderr: outputs[file]?.stderr ?? '' };
  };
  return { run, calls };
}

test('Apple Silicon needs Rosetta and checks it by running an Intel binary', async () => {
  const installed = fakeRun({ '/usr/bin/arch': 0 }, { '/usr/bin/sw_vers': { stdout: '26.1\n' } });
  expect(await detectSystem('arm64', installed.run)).toEqual({ arch: 'arm64', rosettaNeeded: true, rosettaInstalled: true, macosVersion: '26.1' });
  const missing = fakeRun({ '/usr/bin/arch': 1 });
  expect((await detectSystem('arm64', missing.run)).rosettaInstalled).toBe(false);
});

test('Intel Macs do not need Rosetta', async () => {
  const intel = fakeRun({});
  const info = await detectSystem('x64', intel.run);
  expect(info).toMatchObject({ arch: 'x64', rosettaNeeded: false });
  expect(intel.calls).not.toContain('/usr/bin/arch');
});

test('Rosetta installation maps a cancelled password prompt and other failures', async () => {
  expect(await installRosetta(fakeRun({ '/usr/bin/osascript': 0 }).run)).toEqual({ ok: true });
  const cancelled = fakeRun({ '/usr/bin/osascript': 1 }, { '/usr/bin/osascript': { stderr: 'execution error: User canceled. (-128)' } });
  expect(await installRosetta(cancelled.run)).toEqual({ ok: false, reason: 'Installation annulée.' });
  const failed = await installRosetta(fakeRun({ '/usr/bin/osascript': 1 }, { '/usr/bin/osascript': { stderr: 'boom' } }).run);
  expect(failed.ok).toBe(false);
  expect(!failed.ok && failed.reason.startsWith('Rosetta n’a pas pu s’installer')).toBe(true);
});

test('free space is read on the closest existing parent folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-space-'));
  try { expect(await freeSpace(join(dir, 'a/b/c'))).toBeGreaterThan(0); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the download needs the zip, the extracted build and a margin', () => {
  expect(requiredSpace(51971424291)).toBe(51971424291 + 97 * 2 ** 30 + 5 * 2 ** 30);
});
