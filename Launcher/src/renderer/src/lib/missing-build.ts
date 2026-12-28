import { LITE_ROOT } from '@shared/lite';
import type { SaturnApi } from '@shared/types';

export async function missingBuild(root: string, validate: SaturnApi['validateBuild']): Promise<boolean> {
  // Validating an ejected Lite image would mount it again without a Play request.
  if (root === LITE_ROOT) return false;
  try { return !(await validate(root)).ok; }
  catch { return true; }
}
