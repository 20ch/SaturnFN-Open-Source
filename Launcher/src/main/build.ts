import { existsSync, readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { BUILD_VERSION, CLIENT_EXECUTABLE, CLIENT_UUID, PAK_COUNT } from '@shared/constants';
import type { BuildCheck } from '@shared/types';

const MH_MAGIC_64 = 0xfeedfacf, FAT_MAGIC = 0xcafebabe, CPU_TYPE_X86_64 = 0x01000007, LC_UUID = 0x1b;

async function readAt(file: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

function uuidFromThin(buffer: Buffer): string | null {
  if (buffer.length < 32 || buffer.readUInt32LE(0) !== MH_MAGIC_64) return null;
  const ncmds = buffer.readUInt32LE(16);
  let cursor = 32;
  for (let i = 0; i < ncmds && cursor + 8 <= buffer.length; i++) {
    const cmd = buffer.readUInt32LE(cursor), size = buffer.readUInt32LE(cursor + 4);
    if (size < 8) return null;
    if (cmd === LC_UUID && cursor + 24 <= buffer.length) {
      const hex = buffer.subarray(cursor + 8, cursor + 24).toString('hex').toUpperCase();
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    cursor += size;
  }
  return null;
}

/** LC_UUID of a 64-bit Mach-O, or of the x86_64 slice of a universal binary. */
export async function readMachOUuid(file: string): Promise<string | null> {
  try {
    const head = await readAt(file, 0, 64 * 1024);
    if (head.length >= 8 && head.readUInt32BE(0) === FAT_MAGIC) {
      const count = head.readUInt32BE(4);
      for (let i = 0; i < count && 8 + 20 * (i + 1) <= head.length; i++) {
        const at = 8 + 20 * i;
        if (head.readUInt32BE(at) === CPU_TYPE_X86_64) return uuidFromThin(await readAt(file, head.readUInt32BE(at + 8), 64 * 1024));
      }
      return null;
    }
    return uuidFromThin(head);
  } catch { return null; }
}

const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export async function validateBuild(dir: string): Promise<BuildCheck> {
  const candidates = [dir, join(dir, BUILD_VERSION), ...(basename(dir) === 'FortniteGame' ? [dirname(dir)] : [])];
  const root = candidates.find(candidate => isDir(join(candidate, 'FortniteGame')));
  if (!root) return { ok: false, reason: 'Ce dossier ne contient pas de build Fortnite (dossier FortniteGame introuvable).' };
  const pakDir = join(root, 'FortniteGame/Content/Paks');
  const paks = isDir(pakDir) ? readdirSync(pakDir).filter(name => name.endsWith('.pak') && !name.startsWith('._')).length : 0;
  if (paks < PAK_COUNT) {
    const missing = PAK_COUNT - paks;
    return { ok: false, reason: `Il manque ${missing} pak${missing > 1 ? 's' : ''} sur ${PAK_COUNT} dans FortniteGame/Content/Paks.` };
  }
  if (paks > PAK_COUNT) return { ok: false, reason: `Ce dossier contient ${paks} paks au lieu de ${PAK_COUNT} : ce n’est pas le build 13.40 Mac.` };
  const executable = join(root, CLIENT_EXECUTABLE);
  if (!existsSync(executable)) return { ok: false, reason: 'L’exécutable du jeu est introuvable : ce n’est pas un build Mac.' };
  if (await readMachOUuid(executable) !== CLIENT_UUID) return { ok: false, reason: 'Ce n’est pas le build 13.40 Mac (CL 14190742).' };
  return { ok: true, root };
}
