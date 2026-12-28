import type { SaturnApi } from '@shared/types';

declare global {
  interface Window { saturn?: SaturnApi }
}
export {};
