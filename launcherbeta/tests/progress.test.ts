import { describe, expect, it } from 'vitest';
import type { TaskProgress } from '../../Launcher/src/shared/types';
import { activeProgress, installationProgress } from '../src/renderer/src/lib/progress';

const extract: TaskProgress = { task: 'extract', state: 'running', done: 3, total: 10 };
const download = (state: TaskProgress['state']): TaskProgress => ({ task: 'download', state, done: 10, total: 10 });

describe('controller extraction lifecycle', () => {
  it.each(['paused', 'error'] as const)('restores retry after extraction becomes %s', state => {
    const progress = { extract, download: download(state) };
    expect(installationProgress(progress)?.state).toBe(state);
    expect(activeProgress(progress)).toBeUndefined();
  });
  it('shows extraction only after its download completed', () => {
    const progress = { extract, download: download('done') };
    expect(installationProgress(progress)).toBe(extract);
    expect(activeProgress(progress)).toBe(extract);
  });
  it('prefers a resumed download over stale extraction state', () => {
    const progress = { extract, download: download('running') };
    expect(installationProgress(progress)?.task).toBe('download');
    expect(activeProgress(progress)?.task).toBe('download');
  });
});
