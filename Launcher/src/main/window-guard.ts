/** A dropped link or a script must not take the window (and its window.saturn) elsewhere: only the app's own page may load. */
export function allowNavigation(target: string, current: string): boolean {
  try {
    const next = new URL(target), here = new URL(current);
    return next.protocol === here.protocol && next.host === here.host && next.pathname === here.pathname;
  } catch { return false; }
}
