import { describe, expect, it, vi } from 'vitest';
import { createLauncherLifecycle, parseAfterLaunch } from '../src/main/beta-policy';
import type { AfterLaunch } from '../src/shared/beta';
import type { GameStatus } from '../src/shared/types';

type GameActivity = Pick<GameStatus, 'client' | 'launching' | 'match'>;
const idle: GameActivity = { client: 'stopped', launching: false, match: 'idle' };
function scenario(afterLaunch: AfterLaunch = 'keep') {
  const window = { hide: vi.fn(), minimize: vi.fn(), show: vi.fn(), isMinimized: vi.fn(() => false), restore: vi.fn(), focus: vi.fn() };
  const closeIdle = vi.fn();
  const gameStatus = vi.fn(async (): Promise<GameActivity> => idle);
  return { window, closeIdle, gameStatus, lifecycle: createLauncherLifecycle({ window: () => window, afterLaunch: () => afterLaunch, gameStatus, closeIdle }) };
}

describe('native settings validation', () => {
  it('accepts only supported window actions from IPC', () => {
    for (const input of ['keep', 'minimize', 'close'] as const) expect(parseAfterLaunch(input)).toBe(input);
    for (const input of [null, {}, 'quit', '../SaturnFN', 60]) expect(() => parseAfterLaunch(input)).toThrow();
  });
});

describe('production native window lifecycle', () => {
  it.each([
    { client: 'running' as const, launching: false, match: 'idle' },
    { client: 'stopped' as const, launching: true, match: 'idle' },
    { client: 'stopped' as const, launching: false, match: 'starting' },
  ])('keeps the process and match agent alive during activity %j', async game => {
    const s = scenario(); s.gameStatus.mockResolvedValue(game);
    await s.lifecycle.close();
    expect(s.window.hide).toHaveBeenCalledOnce(); expect(s.closeIdle).not.toHaveBeenCalled();
    s.lifecycle.observe(idle);
    expect(s.window.show).toHaveBeenCalledOnce(); expect(s.window.focus).toHaveBeenCalledOnce();
  });

  it.each(['close', 'minimize'] as const)('applies %s only after a successful launch and restores when idle', action => {
    const s = scenario(action);
    s.lifecycle.observe({ ...idle, launching: true });
    expect(s.window.hide).not.toHaveBeenCalled(); expect(s.window.minimize).not.toHaveBeenCalled();
    s.lifecycle.observe({ ...idle, client: 'running' });
    expect(action === 'close' ? s.window.hide : s.window.minimize).toHaveBeenCalledOnce();
    expect(s.closeIdle).not.toHaveBeenCalled();
    s.window.isMinimized.mockReturnValue(true);
    s.lifecycle.observe(idle);
    expect(s.window.show).toHaveBeenCalledOnce(); expect(s.window.restore).toHaveBeenCalledOnce();
    s.lifecycle.observe(idle);
    expect(s.window.show).toHaveBeenCalledOnce();
  });

  it('keeps a successful launch visible when requested', () => {
    const s = scenario();
    s.lifecycle.observe({ ...idle, launching: true });
    s.lifecycle.observe({ ...idle, client: 'running' });
    s.lifecycle.observe(idle);
    expect(s.window.hide).not.toHaveBeenCalled(); expect(s.window.minimize).not.toHaveBeenCalled();
    expect(s.window.show).not.toHaveBeenCalled();
  });

  it('failed launches stay visible and an idle explicit Close can close the app', async () => {
    const s = scenario('close'); s.lifecycle.observe({ ...idle, launching: true }); s.lifecycle.observe(idle);
    expect(s.window.hide).not.toHaveBeenCalled();
    await s.lifecycle.close(); expect(s.closeIdle).toHaveBeenCalledOnce();
  });

  it('coalesces concurrent Close requests and allows retry after a failed status check', async () => {
    const s = scenario();
    let resolveStatus!: (game: GameActivity) => void;
    s.gameStatus.mockImplementationOnce(() => new Promise(resolve => { resolveStatus = resolve; }));
    const closing = s.lifecycle.close();
    expect(s.lifecycle.close()).toBe(closing);
    expect(s.gameStatus).toHaveBeenCalledOnce();
    resolveStatus({ ...idle, client: 'running' });
    await closing;
    expect(s.window.hide).toHaveBeenCalledOnce();
    s.gameStatus.mockRejectedValueOnce(new Error('status failed'));
    await expect(s.lifecycle.close()).rejects.toThrow('status failed');
    expect(s.closeIdle).not.toHaveBeenCalled();
    await s.lifecycle.close();
    expect(s.closeIdle).toHaveBeenCalledOnce();
  });
});
