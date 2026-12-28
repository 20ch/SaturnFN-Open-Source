import type { TaskKind, TaskProgress } from '@shared/types';

export type ProgressMap = Partial<Record<TaskKind, TaskProgress>>;

/** Extraction can leave a last running event when its shared signal is aborted.
 * The controller's subsequent download error/paused event is authoritative. */
export function installationProgress(progress: ProgressMap): TaskProgress | undefined {
  return progress.extract?.state === 'running' && progress.download?.state === 'done'
    ? progress.extract : progress.download;
}

export function activeProgress(progress: ProgressMap): TaskProgress | undefined {
  return Object.values(progress).find(item => item?.state === 'running'
    && (item.task !== 'extract' || progress.download?.state === 'done'));
}
