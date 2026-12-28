import { execFile } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LITE_ROOT } from '@shared/lite';
import { validateBuild } from './build';
import { LITE_FILES } from './lite-files';

const exec = promisify(execFile);
const volumes = LITE_FILES.map(({ name }) => ({ name, mount: join('/Volumes', name.slice(0, -4)) }));

/** Plist values include paths with spaces. Never infer ownership from a volume label alone. */
async function mounted() {
  const { stdout } = await exec('/usr/bin/hdiutil', ['info', '-plist'], { maxBuffer: 8 * 1024 * 1024 });
  const json = await new Promise<string>((resolve, reject) => {
    const child = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { maxBuffer: 8 * 1024 * 1024 },
      (err, data) => err ? reject(err) : resolve(data));
    child.stdin!.end(stdout);
  });
  const result = new Map<string, string>();
  for (const image of JSON.parse(json).images) {
    for (const entity of image['system-entities'] ?? []) {
      if (entity['mount-point'] && image['image-path']) result.set(entity['mount-point'], image['image-path']);
    }
  }
  return result;
}

async function detach(dir: string, targets = volumes) {
  const current = await mounted();
  for (const { name, mount } of [...targets].reverse()) {
    const source = current.get(mount);
    if (!source || source !== join(dir, name)) continue;
    await exec('/usr/bin/hdiutil', ['detach', '-quiet', mount]);
  }
}

export async function ejectLite(dir: string) {
  try { await exec('/usr/bin/pgrep', ['-ix', 'FortniteClient-Mac-Shipping']); }
  catch (error) {
    if ((error as { code?: number }).code === 1) return detach(dir);
    throw error;
  }
  throw new Error('Ferme Fortnite avant d’éjecter Lite.');
}

export async function mountLite(dir: string) {
  const created: typeof volumes = [];
  let current = await mounted();
  try {
    for (const { name, mount } of volumes) {
      const file = join(dir, name);
      if (!current.has(mount)) {
        if (existsSync(mount)) throw new Error(`Le volume ${mount} est déjà utilisé.`);
        await exec('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-noverify', '-quiet', '-mountpoint', mount, file]);
        created.push({ name, mount });
        current = await mounted();
      }
      if (current.get(mount) !== file) throw new Error('Une autre copie de Lite est déjà montée. Éjecte-la avant de changer de dossier.');
    }
    const check = await validateBuild(LITE_ROOT);
    if (!check.ok) throw new Error(check.reason);
    // The compact index contains absolute links to the six read-only data volumes.
    for (const { mount } of volumes.slice(0, -1)) {
      if (statSync(mount).dev === statSync('/Volumes').dev) throw new Error(`Volume Lite absent (${mount}).`);
    }
    const paks = join(LITE_ROOT, 'FortniteGame/Content/Paks');
    for (const pak of readdirSync(paks).filter(file => file.endsWith('.pak'))) {
      const path = realpathSync(join(paks, pak));
      if (!volumes.some(v => path.startsWith(v.mount + '/')) || !statSync(path).isFile()) throw new Error(`Archive Lite invalide (${pak}).`);
    }
  } catch (error) {
    if (created.length) await detach(dir, created).catch(() => {});
    throw error;
  }
}
