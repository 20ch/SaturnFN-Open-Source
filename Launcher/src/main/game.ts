import { spawn } from 'node:child_process';
import { readFileSync, readlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LITE_ROOT } from '@shared/lite';
import { BACKEND_URL } from '@shared/constants';
import type { GameStatus, PreferredItemSlots } from '@shared/types';
import { processExecutable } from './processes';

export type EngineScriptOptions = { execPath: string; engineRoot: string; script: string; args: string[]; prebuilt: boolean;
  onLine?: (line: string) => void; env?: Record<string, string> };

/** Runs one of the engine's Node scripts with the app's own runtime (ELECTRON_RUN_AS_NODE). */
export function runEngineScript(options: EngineScriptOptions): Promise<{ code: number; lastLine: string }> {
  const { execPath, engineRoot, script, args, prebuilt, onLine } = options;
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...options.env, ELECTRON_RUN_AS_NODE: '1' };
    if (prebuilt) env.FORT_PREBUILT = '1'; else delete env.FORT_PREBUILT;
    const child = spawn(execPath, [join(engineRoot, script), ...args], { cwd: engineRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let lastLine = '';
    const reader = () => {
      let pending = '';
      return {
        push(chunk: Buffer) {
          pending += chunk.toString('utf8');
          const lines = pending.split('\n'); pending = lines.pop() ?? '';
          for (const line of lines) emit(line);
        },
        flush() { if (pending) emit(pending); pending = ''; },
      };
    };
    const emit = (raw: string) => {
      const line = raw.replace(/\r$/, '');
      if (!line.trim()) return;
      lastLine = line.trim(); onLine?.(line);
    };
    const out = reader(), err = reader();
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.once('error', reject);
    child.once('close', code => { out.flush(); err.flush(); resolve({ code: code ?? 1, lastLine }); });
  });
}

/** Fortnite is open when client-pid.json's pid still runs the executable launch.js recorded (as launch.js checks). */
export function clientRunning(saved: string, executableOf: (pid: number) => string | null = processExecutable): boolean {
  try {
    const { pid, executable } = JSON.parse(readFileSync(join(saved, 'client-pid.json'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 && typeof executable === 'string' && executableOf(pid) === executable;
  } catch { return false; }
}

export class GameLauncher {
  private inFlight: Promise<void> | null = null;
  private preparing: Promise<void> | null = null;
  constructor(private readonly deps: { execPath: string; engineRoot: string; saved: string; prebuilt: boolean;
    onLine?: (line: string) => void; isClientRunning?: () => boolean; syncRuntimePaks?: () => void;
    /** Fetches the server's cosmetic paks for this session (cosmetic-paks.ts). */
    installCosmetics?: () => Promise<void>; getStretchedResolution?: () => string; getPerformanceMode?: () => boolean; getResetOnRelease?: () => boolean;
    /** True when the player turned off editing the build preview (F before placing). */
    getDisablePreEdit?: () => boolean;
    /** True when one key may drive several actions (« Touches multiples »). */
    getDualKeybinds?: () => boolean;
    getPreferredItemSlots?: () => PreferredItemSlots }) {}

  /** One launch at a time: a second call while one runs gets the same promise. `server` is the SaturnFN server Fortnite talks to,
   *  with the one-time code of its login (Tools/Lobby/launch.js serverLaunch); without it, the repo's offline lobby. */
  launch(buildRoot: string, previousBuildRoot: string | null, server?: { url: string; code: string }): Promise<void> {
    this.inFlight ??= this.run(buildRoot, previousBuildRoot, server).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  /** Player engines only prepare the local runtime; catalog extraction stays in the development repo. */
  prepare(buildRoot: string, previousBuildRoot?: string | null): Promise<void> {
    const script = this.deps.prebuilt || buildRoot === LITE_ROOT ? 'Tools/Lobby/runtime.js' : 'Tools/Lobby/prepare.js';
    this.preparing ??= Promise.resolve().then(() => {
      if (this.deps.syncRuntimePaks) {
        if (this.isRunning()) throw new Error('Quitte Fortnite pour modifier le style des constructions.');
        this.resetMirrorIfNeeded(buildRoot, previousBuildRoot);
        this.deps.syncRuntimePaks();
      }
      return this.script(script, buildRoot, 'La préparation a échoué. Voir les logs.');
    }).finally(() => { this.preparing = null; });
    return this.preparing;
  }

  private resetMirrorIfNeeded(buildRoot: string, previous?: string | null) {
    // Native links can predate the saved preference, or come from a preparation without a launch.
    const mirror = join(this.deps.saved, 'Runtime');
    let changed = previous && previous !== buildRoot;
    try { changed ||= readlinkSync(join(mirror, 'Engine')) !== join(buildRoot, 'Engine'); }
    catch { /* no existing mirror */ }
    if (!changed) return;
    if (this.isRunning()) throw new Error('Quitte Fortnite avant de changer de dossier de build.');
    rmSync(mirror, { recursive: true, force: true });
  }

  private async run(buildRoot: string, previousBuildRoot: string | null, server?: { url: string; code: string }) {
    this.resetMirrorIfNeeded(buildRoot, previousBuildRoot);
    // launch.js fills this runtime with links to the original paks and keeps SaturnFN's additional paks.
    // An already open client can be reused, but its mounted files must not change.
    if (!this.isRunning()) {
      this.deps.syncRuntimePaks?.();
      await this.deps.installCosmetics?.();
    }
    const preferredSlots = this.deps.getPreferredItemSlots?.();
    await this.script('Tools/Lobby/launch.js', buildRoot, 'Le lancement a échoué. Voir les logs.',
      { SATURN_STRETCHED_RESOLUTION: this.deps.getStretchedResolution?.() ?? '',
        SATURN_PERFORMANCE_MODE: this.deps.getPerformanceMode?.() === true ? '1' : '0',
        SATURN_RESET_ON_RELEASE: this.deps.getResetOnRelease?.() === true ? '1' : '0',
        SATURN_DISABLE_PRE_EDIT: this.deps.getDisablePreEdit?.() === true ? '1' : '0',
        SATURN_DUAL_KEYBINDS: this.deps.getDualKeybinds?.() === true ? '1' : '0',
        SATURN_PREFERRED_ITEM_SLOTS: preferredSlots?.enabled === true ? preferredSlots.slots.join(',') : '',
        ...(server ? { SATURNFN_SERVICE_URL: server.url, SATURNFN_EXCHANGE_CODE: server.code } : {}) });
  }

  private isRunning() { return (this.deps.isClientRunning ?? (() => clientRunning(this.deps.saved)))(); }

  private async script(script: string, buildRoot: string, fallback: string, env?: Record<string, string>) {
    const { execPath, engineRoot, prebuilt, onLine } = this.deps;
    const result = await runEngineScript({ execPath, engineRoot, script, args: [buildRoot], prebuilt, onLine,
      env: buildRoot === LITE_ROOT ? { ...env, SATURNFN_METAL_IN_PLACE: '1' } : env });
    if (result.code !== 0) throw new Error(result.lastLine || fallback);
  }
}

/** The repo's offline lobby only (no SaturnFN server): its /health, on this Mac. */
async function defaultHealth(): Promise<any | null> {
  try {
    const response = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

export async function readGameStatus(saved: string, fetchHealth: () => Promise<any | null> = defaultHealth,
  executableOf: (pid: number) => string | null = processExecutable): Promise<Pick<GameStatus, 'backend' | 'client' | 'match'>> {
  const health = await fetchHealth();
  const backend = health?.service === 'FortExternalServer-lobby' ? 'running' : 'stopped';
  return { backend, client: clientRunning(saved, executableOf) ? 'running' : 'stopped',
    match: backend === 'running' && typeof health.match?.state === 'string' ? health.match.state : 'idle' };
}
