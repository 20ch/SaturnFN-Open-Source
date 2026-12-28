import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { LITE_ROOT } from '@shared/lite';
import type { Actions } from '@/lib/actions';
import { LibraryPage } from '@/pages/Library';

const launcher = vi.hoisted(() => ({
  state: { settings: { buildRoot: '/Games/13.40' }, system: {}, manifest: {}, fortForge: {} },
  progress: {}, buildMissing: false,
}));
vi.mock('@/lib/launcher', () => ({ useLauncher: () => launcher, saturn: null }));
vi.mock('@/lib/preferences', () => ({
  usePreferences: () => ({ t: (fr: string) => fr, preferences: { language: 'fr' } }),
}));
const render = () => renderToStaticMarkup(createElement(LibraryPage, { actions: { pending: null } as Actions }));

test('Library offers recovery instead of Play after uninstall and keeps Lite separate', () => {
  expect(render()).toContain('Réinstaller le jeu');
  launcher.buildMissing = true;
  const missing = render();
  expect(missing).toContain('Réinstaller');
  expect(missing).toContain('Jeu introuvable ou incomplet');
  expect(missing).not.toContain('Jouer');
  expect(missing).not.toContain('Build 13.40 Mac reconnu');
  launcher.buildMissing = false;
  expect(render()).toContain('Jouer');
  launcher.state.settings.buildRoot = LITE_ROOT;
  expect(render()).toContain('Réinstaller Lite');
  expect(render()).not.toContain('Réinstaller le jeu');
});
