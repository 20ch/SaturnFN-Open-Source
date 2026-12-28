import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({
  load: vi.fn(),
  virtualAsarStat: vi.fn(),
  virtualAsarRead: vi.fn(),
  run: vi.fn(async (file: string) => ({
    stdout: file.endsWith('/plutil')
      ? JSON.stringify({ CFBundleIdentifier: 'fn.saturn.launcher', CFBundleShortVersionString: '1.2.1', CFBundleExecutable: 'SaturnFN' })
      : file.endsWith('/lipo') ? 'x86_64 arm64' : '',
    stderr: '',
  })),
}));

// Model Electron's virtual fs while keeping an independent physical fs module.
vi.mock('node:fs', async importOriginal => {
  const physical = await importOriginal<typeof import('node:fs')>();
  return {
    ...physical,
    lstatSync: (path: string, ...args: unknown[]) => {
      if (String(path).endsWith('.asar')) {
        native.virtualAsarStat(path);
        return physical.statSync(dirname(String(path)));
      }
      return Reflect.apply(physical.lstatSync, physical, [path, ...args]);
    },
    readdirSync: (path: string, ...args: unknown[]) => {
      if (String(path).endsWith('.asar')) {
        native.virtualAsarRead(path);
        throw new Error('Unexpected traversal inside the ASAR archive');
      }
      return Reflect.apply(physical.readdirSync, physical, [path, ...args]);
    },
  };
});
vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>();
  const physical = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    createRequire: () => (id: string) => {
      native.load(id);
      if (id !== 'original-fs') throw new Error(`Unexpected native module: ${id}`);
      return physical;
    },
  };
});
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: native.run }) };
});

let workspace: string | undefined;
const electron = Object.getOwnPropertyDescriptor(process.versions, 'electron');
afterEach(() => {
  if (workspace) rmSync(workspace, { recursive: true, force: true });
  workspace = undefined;
  if (electron) Object.defineProperty(process.versions, 'electron', electron);
  else Reflect.deleteProperty(process.versions, 'electron');
  vi.resetModules();
  vi.clearAllMocks();
});

function fixture() {
  workspace = mkdtempSync(join(tmpdir(), 'saturn-updater-physical-fs-'));
  const app = join(workspace, 'SaturnFN.app');
  for (const directory of ['Resources', 'MacOS']) mkdirSync(join(app, 'Contents', directory), { recursive: true });
  for (const resource of ['app.asar', 'engine.zip']) writeFileSync(join(app, 'Contents/Resources', resource), 'physical resource');
  writeFileSync(join(app, 'Contents/MacOS/SaturnFN'), 'universal executable');
  writeFileSync(join(app, 'Contents/Info.plist'), 'plist');
  return app;
}

test('Electron validates the physical ASAR file without traversing its virtual directory', async () => {
  Object.defineProperty(process.versions, 'electron', { value: '44.8.0', configurable: true });
  const { validateLauncherBundle } = await import('../src/main/launcher-update');
  await expect(validateLauncherBundle(fixture(), '1.2.1', 'fn.saturn.launcher')).resolves.toBeUndefined();
  expect(native.load).toHaveBeenCalledWith('original-fs');
  expect(native.virtualAsarStat).not.toHaveBeenCalled();
  expect(native.virtualAsarRead).not.toHaveBeenCalled();
  expect(native.run.mock.calls.map(([file]) => file)).toEqual(['/usr/bin/plutil', '/usr/bin/lipo', '/usr/bin/codesign']);
});

test('plain Node keeps its native fs and never loads Electron original-fs', async () => {
  Reflect.deleteProperty(process.versions, 'electron');
  const { installedLauncherBundle } = await import('../src/main/launcher-update');
  const app = fixture();
  expect(installedLauncherBundle(join(app, 'Contents/MacOS/SaturnFN'))).toBe(realpathSync(app));
  expect(native.load).not.toHaveBeenCalled();
});
