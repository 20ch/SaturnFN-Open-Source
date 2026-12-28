import { BUILD_VERSION } from './constants';

export const LITE_ROOT = `/Volumes/SaturnFN1340Compact/${BUILD_VERSION}`;
export const LITE_FOLDER = 'SaturnFN-Lite-13.40';
export const LITE_SIZE = 46_774_291_283;
export type LiteTask = { dir: string; mode: 'import' | 'download' };
