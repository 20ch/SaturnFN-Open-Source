import { describe, expect, it, vi } from 'vitest';
import { betaStorage, createBetaLifecycle, parseAfterLaunch } from '../src/main/beta-policy';
import type { AfterLaunch } from '../src/shared/beta';

const idle = { client: 'stopped' as const, launching: false, match: 'idle' };
function scenario(afterLaunch: AfterLaunch = 'keep') {
  const window = { hide: vi.fn(), minimize: vi.fn(), show: vi.fn(), isMinimized: () => false, restore: vi.fn(), focus: vi.fn() };
  const closeIdle = vi.fn();
  const gameStatus = vi.fn(async () => idle as { client: 'stopped' | 'running'; launching: boolean; match: string });
  return { window, closeIdle, gameStatus, lifecycle: createBetaLifecycle({ window: () => window, afterLaunch: () => afterLaunch, gameStatus, closeIdle }) };
}

describe('beta native isolation', () => {
  it('always uses a distinct preferences/engine/session and default installation namespace', () => {
    expect(betaStorage('/Users/test/Library/Application Support', '/Users/test')).toEqual({
      userData: '/Users/test/Library/Application Support/SaturnFNBeta', defaultInstallDir: '/Users/test/SaturnFNBeta',
    });
  });
  it('rejects malformed IPC after-launch values instead of accepting executable/window actions', () => {
    for (const input of [null, {}, 'quit', '../SaturnFN', 60]) expect(() => parseAfterLaunch(input)).toThrow();
  });
});

describe('beta native window lifecycle', () => {
  it.each([
    { client: 'running' as const, launching: false, match: 'idle' },
    { client: 'stopped' as const, launching: true, match: 'idle' },
    { client: 'stopped' as const, launching: false, match: 'starting' },
  ])('keeps the process and match agent alive when Close is requested during activity %j', async game => {
    const s = scenario(); s.gameStatus.mockResolvedValue(game);
    await s.lifecycle.close();
    expect(s.window.hide).toHaveBeenCalledOnce(); expect(s.closeIdle).not.toHaveBeenCalled();
    s.lifecycle.observe(idle);
    expect(s.window.show).toHaveBeenCalledOnce(); expect(s.window.focus).toHaveBeenCalledOnce();
  });
  it('after-launch Close hides only after a successful launch and restores after the game ends', () => {
    const s = scenario('close');
    s.lifecycle.observe({ ...idle, launching: true });
    expect(s.window.hide).not.toHaveBeenCalled();
    s.lifecycle.observe({ ...idle, client: 'running' });
    expect(s.window.hide).toHaveBeenCalledOnce(); expect(s.closeIdle).not.toHaveBeenCalled();
    s.lifecycle.observe(idle); expect(s.window.show).toHaveBeenCalledOnce();
  });
  it('failed launches stay visible and an idle explicit Close can close the app', async () => {
    const s = scenario('close'); s.lifecycle.observe({ ...idle, launching: true }); s.lifecycle.observe(idle);
    expect(s.window.hide).not.toHaveBeenCalled();
    await s.lifecycle.close(); expect(s.closeIdle).toHaveBeenCalledOnce();
  });
  it('does not quit the process if the status preflight fails', async () => {
    const s = scenario(); s.gameStatus.mockRejectedValue(new Error('status failed'));
    await expect(s.lifecycle.close()).rejects.toThrow('status failed');
    expect(s.closeIdle).not.toHaveBeenCalled();
  });
});
