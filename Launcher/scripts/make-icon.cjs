// Sync the supplied logo and generate macOS app icons: node scripts/make-icon.cjs [logo.png].
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const launcher = resolve(__dirname, '..'), repo = resolve(launcher, '..');
const source = resolve(process.argv[2] || join(launcher, 'src/renderer/public/assets/saturn-logo.png'));
const logo = readFileSync(source);
for (const directory of ['Launcher/src/renderer/public', 'launcherbeta/src/renderer/public', 'Website/public']) {
  writeFileSync(join(repo, directory, 'assets/saturn-logo.png'), logo);
}
execFileSync('/usr/bin/sips', ['-z', '512', '512', source, '--out', join(repo, 'Tools/Cosmetics/Port/series/saturnfn-background.png')], { stdio: 'pipe' });

const temporary = mkdtempSync(join(tmpdir(), 'saturnfn-icon-'));
try {
  const iconset = join(temporary, 'SaturnFN.iconset');
  mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale), suffix = scale === 2 ? '@2x' : '';
      execFileSync('/usr/bin/sips', ['-z', pixels, pixels, source, '--out', join(iconset, `icon_${size}x${size}${suffix}.png`)], { stdio: 'pipe' });
    }
  }
  mkdirSync(join(launcher, 'build'), { recursive: true });
  copyFileSync(join(iconset, 'icon_512x512@2x.png'), join(launcher, 'build/icon.png'));
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(launcher, 'build/icon.icns')], { stdio: 'pipe' });
  mkdirSync(join(repo, 'launcherbeta/build'), { recursive: true });
  copyFileSync(join(launcher, 'build/icon.icns'), join(repo, 'launcherbeta/build/icon.icns'));
  console.log('Logo synchronisé et icônes macOS générées pour SaturnFN et SaturnFN Beta.');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
