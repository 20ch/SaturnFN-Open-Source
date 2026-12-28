import { expect, test } from 'vitest';
import { allowNavigation } from '../src/main/window-guard';

test('the window only reloads its own page', () => {
  expect(allowNavigation('http://localhost:5173/', 'http://localhost:5173/')).toBe(true);
  expect(allowNavigation('http://localhost:5173/?x=1#y', 'http://localhost:5173/')).toBe(true);
  expect(allowNavigation('file:///Applications/SaturnFN.app/Contents/Resources/app.asar/out/renderer/index.html',
    'file:///Applications/SaturnFN.app/Contents/Resources/app.asar/out/renderer/index.html')).toBe(true);
  expect(allowNavigation('https://evil.example/', 'http://localhost:5173/')).toBe(false);
  expect(allowNavigation('file:///Users/toi/Downloads/page.html', 'file:///Applications/SaturnFN.app/Contents/Resources/app.asar/out/renderer/index.html')).toBe(false);
  expect(allowNavigation('not a url', 'http://localhost:5173/')).toBe(false);
});
