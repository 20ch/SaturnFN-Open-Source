import { expect, test } from 'vitest';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { LITE_ROOT, LITE_SIZE } from '@shared/lite';
import { LITE_FILES } from '../src/main/lite-files';
import { ejectLite, mountLite } from '../src/main/lite-volumes';
import { validateBuild } from '../src/main/build';

test('the pinned Lite release contains six data volumes followed by the index', () => {
  expect(LITE_FILES.map(f => f.name)).toEqual([...['0', '2', '3', '4', '5', '6'].map(n => `Saturn1340P${n}.dmg`), 'SaturnFN1340Compact.dmg']);
  expect(LITE_FILES.reduce((sum, f) => sum + f.size, 0)).toBe(LITE_SIZE);
  for (const file of LITE_FILES) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
});

const live = process.env.SATURN_TEST_LITE_IMAGES;
test.skipIf(!live)('mount the real Mac release twice, validate and eject without launching the client', async () => {
  const dir = realpathSync(live!);
  try {
    await mountLite(dir);
    await mountLite(dir);
    expect(await validateBuild(LITE_ROOT)).toEqual({ ok: true, root: LITE_ROOT });
    expect(realpathSync(join(LITE_ROOT, 'FortniteGame/Content/Paks/pakchunk10-MacClient.pak'))).toMatch(/^\/Volumes\/Saturn1340P2\//);
  } finally { await ejectLite(dir); }
}, 180000);

const full = process.env.SATURN_TEST_LITE_IMPORT;
test.skipIf(!full)('verify the full Lite import on its disk with networking disabled, then restore Standard', async () => {
  const { dirname, resolve } = await import('node:path');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { createController } = await import('../src/main/controller');
  const { resolvePaths } = await import('../src/main/paths');
  const { saveSettings, loadSettings } = await import('../src/main/settings');
  const root = realpathSync(full!);
  const original = resolve(dirname(root), '13.40-CL-14190742-Mac');
  const userData = mkdtempSync(join(root, 'tmp', 'import-test-'));
  const paths = resolvePaths({ userData, appPath: userData, resourcesPath: userData });
  saveSettings(paths.settingsFile, { buildRoot: original, setupStep: 'done' });
  const controller = createController({ paths, execPath: process.execPath, manifestUrl: '', emit: () => {},
    fetchImpl: async () => { throw Error('Unexpected network request'); },
    readStatus: async () => ({ backend: 'stopped', client: 'stopped', match: 'idle' }) });
  try {
    await controller.installLite(root, 'import');
    expect(loadSettings(paths.settingsFile)).toMatchObject({ buildRoot: LITE_ROOT, standardBuildRoot: original });
    await controller.unmountLite();
    expect((await controller.validateBuild(LITE_ROOT)).ok).toBe(true);
    expect((await controller.useBuildFolder(original)).ok).toBe(true);
    expect(loadSettings(paths.settingsFile).buildRoot).toBe(original);
  } finally {
    await controller.unmountLite();
    rmSync(userData, { recursive: true, force: true });
  }
}, 2400000);
