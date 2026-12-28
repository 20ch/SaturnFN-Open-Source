'use strict';
// Emote port building blocks, on small synthetic data (no build, no key).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { splitStreamedOpus, ue4Opus, STREAM_CHUNK } = require('../lib/audio');
const { applyBaseLayer, sharedFile, SHARED } = require('../lib/layers');
const { buildPak } = require('../lib/pak');
const { DANCE_FIELDS, isUnset, danceAssetPaths } = require('../item-definition');
const { montageExports, chooseMontageTemplate, CLASS_RENAMES } = require('../emote');
const { soundShape, soundWaves, SILENCE } = require('../music');

const packets = (count, size) => Array.from({ length: count }, (_, i) => Buffer.alloc(size, i & 255));
const temporary = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-emote-port-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('streamed music keeps whole packets in chunks of at most 256 KiB, the header first', () => {
  const list = packets(700, 1201), { header, data } = ue4Opus({ rate: 48000, channels: 2, frames: 700 * 2880, packets: list });
  const chunks = splitStreamedOpus(header, list);
  assert(chunks.length > 1);
  assert(chunks.every(chunk => chunk.length <= STREAM_CHUNK));
  assert.deepEqual(chunks[0].subarray(0, 17), header);
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([header, data]), 'the chunks are the UE4OPUS stream, split');
  for (const [i, chunk] of chunks.entries()) {
    let at = i === 0 ? 17 : 0;
    while (at < chunk.length) at += 2 + chunk.readUInt16LE(at);
    assert.equal(at, chunk.length, `chunk ${i} ends on a packet boundary`);
  }
  assert.equal(splitStreamedOpus(header, packets(3, 100)).length, 1, 'a short loop stays in the inline chunk');
  assert.throws(() => splitStreamedOpus(header, [Buffer.alloc(300)], 256), /larger than a stream chunk/);
  assert.throws(() => splitStreamedOpus(header, [Buffer.alloc(65536)]), /Invalid Opus packet/);
});

test('a layer starts from the exact published pak and reads its shared files from it', t => {
  const dir = temporary(t), registry = Buffer.from('registry of the published pak'), text = Buffer.from('published texts');
  const pak = buildPak([{ name: SHARED.registry, data: registry }, { name: SHARED.text('fr'), data: text },
    { name: 'FortniteGame/Content/Weapons/Axe.uasset', data: Buffer.from('axe') }]);
  const file = path.join(dir, 'z_SaturnPickaxes_P.pak'); fs.writeFileSync(file, pak);
  const sha256 = crypto.createHash('sha256').update(pak).digest('hex'), out = path.join(dir, 'out');
  assert.throws(() => applyBaseLayer({ pak: file, sha256: '0'.repeat(64), outputDir: out }), /expected 0{64}/);
  assert.throws(() => applyBaseLayer({ pak: file, outputDir: out }), /SHA-256/);
  const base = applyBaseLayer({ pak: file, sha256, outputDir: out });
  assert.equal(fs.readFileSync(path.join(out, 'FortniteGame/Content/Weapons/Axe.uasset'), 'utf8'), 'axe');
  assert.deepEqual(sharedFile(base, SHARED.registry, () => assert.fail('the native registry is not read')), registry);
  assert.equal(sharedFile(base, SHARED.text('en'), name => 'native ' + name), 'native ' + SHARED.text('en'));
  assert.equal(sharedFile(null, SHARED.registry, () => 'native'), 'native');
});

test('every emote field has exactly one conversion and unset values are recognised', () => {
  const fields = Object.values(DANCE_FIELDS).flat();
  assert.equal(new Set(fields).size, fields.length, 'no field is converted two ways');
  for (const field of ['bMovingEmote', 'bMoveForwardOnly', 'WalkForwardSpeed', 'bGroupEmote', 'GroupEmoteToStartLeader', 'Animation', 'AnimationFemaleOverride', 'FrontendPreviewScale'])
    assert(fields.includes(field), `${field} reaches 13.40`);
  for (const value of [false, 0, '', 'None', [], { assetPathName: 'None', subPathString: '' }, { source: '' }, { removedKeys: [], entries: [] }, { x: 0, y: 0, z: 0 }])
    assert(isUnset(value), JSON.stringify(value));
  for (const value of [true, 1, ['Section'], { assetPathName: '/Game/A.A', subPathString: '' }, { key: 'K', source: 'Text' }, { x: 0, y: 1, z: 0 }])
    assert(!isUnset(value), JSON.stringify(value));
  assert.deepEqual(danceAssetPaths({ Animation: { assetPathName: '/Game/M.M' }, AnimationFemaleOverride: { assetPathName: 'None' }, SmallPreviewImage: { assetPathName: '/Game/I.I' } }),
    ['/Game/M.M', '/Game/I.I']);
  assert.deepEqual(CLASS_RENAMES, { EmoteMusic: 'SoundCue', EmoteMusic3P: 'SoundCue', EmoteFoley: 'SoundCue' });
});

test('a montage template must match the source notifies; only asset-free native notifies are appended', () => {
  const template = ['AnimNotifyState_HolsterWeapon_C_0', 'FortAnimNotifyState_EmoteSound_0'];
  const meta = (...extra) => ({ name: 'Emote_Test_CMM_M', exports: [{ name: 'Emote_Test_CMM_M' }, ...template.map(name => ({ name })), ...extra] });
  const same = Object.fromEntries(template.map(name => [name, name]));
  assert.deepEqual(montageExports(meta(), template), { subobjects: same, appendExports: [] });
  assert.deepEqual(montageExports(meta({ name: 'FortAnimNotifyState_EmoteRetargeting_0', className: '/Script/FortniteGame.FortAnimNotifyState_EmoteRetargeting' }), template),
    { subobjects: same, appendExports: [{ source: 'FortAnimNotifyState_EmoteRetargeting_0', className: 'FortAnimNotifyState_EmoteRetargeting', classPackage: '/Script/FortniteGame' }] });
  assert.throws(() => montageExports(meta({ name: 'FortAnimNotifyState_SpawnProp_0', className: '/Script/FortniteGame.FortAnimNotifyState_SpawnProp' }), template), /not supported yet/);
  assert.throws(() => montageExports({ name: 'Emote_Test_CMM_M', exports: [{ name: 'Emote_Test_CMM_M' }, { name: template[0] }] }, template), /subobjects the source lacks/);
  // The same notify, cooked under another number, takes the template's subobject.
  const renumbered = { name: 'Emote_Test_CMF_M', exports: [{ name: 'Emote_Test_CMF_M' }, { name: 'AnimNotifyState_HolsterWeapon_C_0' }, { name: 'FortAnimNotifyState_EmoteSound_1' }] };
  assert.deepEqual(montageExports(renumbered, template).subobjects, { ...same, FortAnimNotifyState_EmoteSound_0: 'FortAnimNotifyState_EmoteSound_1' });
});

test('a montage takes the first template that fits its notifies and leaves none of the template assets referenced', () => {
  const holster = 'AnimNotifyState_HolsterWeapon_C_0', retargeting = 'FortAnimNotifyState_EmoteRetargeting_0', sound = 'FortAnimNotifyState_EmoteSound_0';
  const twoCues = { AnimSequence: 2, SoundCue: 2 }, oneCue = { AnimSequence: 2, SoundCue: 1 };
  const full = { base: 'JulyBooks_CMF_M', exports: [holster, retargeting, sound], imports: twoCues };
  const plain = { base: 'ArtGiant_CMF_M', exports: [holster, sound], imports: twoCues };
  const single = { base: 'Luchador_CMF_M', exports: [holster, sound], imports: oneCue };
  const montage = (name, ...subobjects) => ({ name, exports: [{ name }, ...subobjects.map(n => ({ name: n, className: '/Script/FortniteGame.' + n.replace(/_\d+$/, '') }))] });
  const templates = [full, plain, single];
  assert.equal(chooseMontageTemplate(montage('A_CMF_M', holster, retargeting, sound), templates, twoCues).base, 'JulyBooks_CMF_M');
  const renumbered = chooseMontageTemplate(montage('B_CMF_M', holster, 'FortAnimNotifyState_EmoteSound_1'), templates, twoCues);
  assert.equal(renumbered.base, 'ArtGiant_CMF_M', 'no retargeting notify to fill');
  assert.equal(renumbered.subobjects[sound], 'FortAnimNotifyState_EmoteSound_1');
  // One foley cue in both perspectives: a two-cue template would keep importing its own music.
  const foley = chooseMontageTemplate(montage('C_CMF_M', holster, retargeting, sound), templates, oneCue);
  assert.equal(foley.base, 'Luchador_CMF_M');
  assert.deepEqual(foley.appendExports.map(e => e.className), ['FortAnimNotifyState_EmoteRetargeting']);
  assert.throws(() => chooseMontageTemplate(montage('D_CMM_M'), templates, { AnimSequence: 1, SoundCue: 0 }),
    /fits none of its montage templates — JulyBooks_CMF_M: imports more AnimSequence and SoundCue .* \/ Luchador_CMF_M: /);
});

test('an emote sound is a loop, a sound played once or an intro then a delayed loop', () => {
  const silence = { node: 3, wave: SILENCE, looping: true };
  assert.deepEqual(soundShape('Music', [silence, { node: 4, wave: '/Game/S/Loop', looping: true }], []), { kind: 'loop', wave: '/Game/S/Loop' });
  // A foley cue behind a licensed-content switcher: the silence is not part of the port.
  assert.deepEqual(soundShape('Foley', [silence, { node: 4, wave: '/Game/S/Shout' }], []), { kind: 'oneShot', wave: '/Game/S/Shout' });
  const intro = { node: 4, wave: '/Game/S/Intro', looping: false }, loop = { node: 5, wave: '/Game/S/Loop', looping: true };
  const shape = soundShape('IntroLoop', [intro, loop], [{ min: 1.267, max: 1.267, children: [5] }]);
  assert.deepEqual(shape, { kind: 'introLoop', intro: '/Game/S/Intro', wave: '/Game/S/Loop', delay: 1.267 });
  assert.deepEqual(soundWaves(shape), ['/Game/S/Intro', '/Game/S/Loop']);
  assert.throws(() => soundShape('Random', [intro, loop], [{ min: 1, max: 2, children: [5] }]), /random delay/);
  assert.throws(() => soundShape('Misplaced', [intro, loop], [{ min: 1, max: 1, children: [4] }]), /delay is not on the loop/);
  assert.throws(() => soundShape('Two', [loop, { node: 6, wave: '/Game/S/Other', looping: true }], []), /converts a loop, a sound played once or an intro then a loop/);
  assert.throws(() => soundShape('Empty', [silence], []), /no sound/);
});
