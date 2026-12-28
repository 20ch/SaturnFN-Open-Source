// Also serve direct visits to /shop/ on static hosts without SPA fallback.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const html = await readFile('dist/index.html', 'utf8');
await mkdir('dist/shop', { recursive: true });
await writeFile('dist/shop/index.html', html
  .replaceAll('SaturnFN, la saison 13 sur Mac', 'Boutique · SaturnFN')
  .replaceAll(/SaturnFN fait revivre [^"]+/g, 'Full Locker et tenue Skeleton pour ton compte SaturnFN.'));

await mkdir('dist/admin', { recursive: true });
await writeFile('dist/admin/index.html', html.replace('<head>', '<head><meta name="robots" content="noindex,nofollow">')
  .replaceAll('SaturnFN, la saison 13 sur Mac', 'Administration · SaturnFN'));
