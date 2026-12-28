import { useEffect, useState } from 'react';

// Both endpoints live on the VPS that serves the site (proxied in dev), so they are read same-origin. Its earlier
// address (legacy.saturnfn.invalid) serves the same files: older releases in the manifest still name it.
const VPS_HOSTS = ['saturnfn.invalid', 'legacy.saturnfn.invalid'];
export const DISCORD_URL = 'https://discord.invalid/invite/example';

export type Health = 'checking' | 'online' | 'maintenance' | 'offline';

async function fetchJson(url: string, timeout = 6000) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

/** The lobby's own health check, polled like the launcher does (once a minute). */
export function useHealth(): Health {
  const [health, setHealth] = useState<Health>('checking');
  useEffect(() => {
    let alive = true;
    const check = () => fetchJson('/v1/health')
      .then(body => body?.service === 'saturnfn' ? (body.game ? 'online' : 'maintenance') : 'offline')
      .catch(() => 'offline' as const)
      .then(state => { if (alive) setHealth(state); });
    void check();
    const timer = setInterval(check, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return health;
}

export type Release = { version: string; dmgUrl: string; bytes: number | null };

const sameOrigin = (url: string) => {
  const parsed = new URL(url);
  return VPS_HOSTS.includes(parsed.hostname) ? parsed.pathname : url;
};

/** The launcher the update channel is handing out right now, and the size of its .dmg. */
export function useRelease() {
  const [release, setRelease] = useState<Release | null | 'unavailable'>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const manifest = await fetchJson('/releases/manifest.json');
      const { version, dmgUrl } = manifest?.launcher ?? {};
      if (typeof version !== 'string' || typeof dmgUrl !== 'string') throw new Error('manifest without a dmg');
      let bytes: number | null = null;
      try {
        const head = await fetch(sameOrigin(dmgUrl), { method: 'HEAD', signal: AbortSignal.timeout(6000) });
        bytes = Number(head.headers.get('content-length')) || null;
      } catch { /* the size is a nicety; the link still works */ }
      if (alive) setRelease({ version, dmgUrl, bytes });
    })().catch(() => { if (alive) setRelease('unavailable'); });
    return () => { alive = false; };
  }, []);
  return release;
}

export const megabytes = (bytes: number, lang: 'fr' | 'en') =>
  `${new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 0 }).format(bytes / 1_000_000)} ${lang === 'fr' ? 'Mo' : 'MB'}`;
