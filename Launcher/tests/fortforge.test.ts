import { expect, test } from 'vitest';
import { FORTFORGE_API, FORTFORGE_MAC_BUILD_ID, fortForgeBuild, fortForgeDownloadUrl } from '../src/main/fortforge';

const build = { id: FORTFORGE_MAC_BUILD_ID, title: 'v13.40 - macOS Build', platform: 'macos', download_count: 249, release_date: '2020-08-05',
  file_size_bytes: 51969104282, availability: { has_aes: true, has_mappings: false, has_uefn: false, link_offline: false } };
const answer = (body: unknown, status = 200) => (async (url: string | URL | Request) => {
  requested.push(String(url));
  return new Response(JSON.stringify(body), { status });
}) as unknown as typeof fetch;
let requested: string[] = [];

test('reads the 13.40 Mac build from the public catalogue', async () => {
  requested = [];
  expect(await fortForgeBuild(answer(build))).toEqual({ size: 51969104282, releaseDate: '2020-08-05', downloads: 249, available: true });
  expect(requested).toEqual([`${FORTFORGE_API}/builds/${FORTFORGE_MAC_BUILD_ID}`]);
});

test('an offline link, a missing size or another build are reported', async () => {
  expect(await fortForgeBuild(answer({ ...build, file_size_bytes: 0, availability: { link_offline: true } }))).toMatchObject({ size: null, available: false });
  await expect(fortForgeBuild(answer({ ...build, platform: 'pc' }))).rejects.toThrow('un autre build que le 13.40 Mac');
  await expect(fortForgeBuild(answer({ error: 'rate_limited' }, 429))).rejects.toThrow('trop de demandes');
  await expect(fortForgeBuild((async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch)).rejects.toThrow('FortForge est injoignable');
});

test('the download link must stay on FortForge over HTTPS', async () => {
  const url = `https://dl.fortforge.co.uk/download/${FORTFORGE_MAC_BUILD_ID}/build`;
  expect(await fortForgeDownloadUrl(answer({ url, expires_at: null, file_size_bytes: 51969104282 }))).toBe(url);
  await expect(fortForgeDownloadUrl(answer({ url: 'https://evil.example.com/build.zip' }))).rejects.toThrow('ne pointe pas vers FortForge');
  await expect(fortForgeDownloadUrl(answer({ url: 'http://dl.fortforge.co.uk/build' }))).rejects.toThrow('ne pointe pas vers FortForge');
  await expect(fortForgeDownloadUrl(answer({}))).rejects.toThrow();
});
