// Lists and extracts Burbank font files from the 13.40 paks (read-only on the paks).
const path = require('path'), fs = require('fs');
const root = process.argv[2], out = process.argv[3];
const { Pak } = require(path.join(root, 'Tools/Lobby/pak.js'));
const { saved } = require(path.join(root, 'Tools/Lobby/paths.js'));
const keys = JSON.parse(fs.readFileSync(path.join(saved, 'keys.json')));
const dir = path.join(root, 'Saved/Lobby/Runtime/FortniteGame/Content/Paks');
for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.pak') && !n.startsWith('._'))) {
  let pak; try { pak = new Pak(path.join(dir, name), keys); } catch { continue; }
  for (const f of pak.files.keys()) if (/burbank/i.test(f)) {
    console.log(name, f);
    if (f.endsWith('.ufont')) { try { fs.writeFileSync(path.join(out, path.basename(f).replace('.ufont', '.ttf')), pak.extract(f)); } catch (e) { console.log('  extract failed', e.message); } }
  }
  pak.close();
}
