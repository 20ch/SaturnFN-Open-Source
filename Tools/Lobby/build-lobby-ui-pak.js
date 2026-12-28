'use strict';
// Development tool: sync Battle Pass previews, fill missing challenge art, adjust shop navigation and switch movies to AVFoundation.
// node Tools/Lobby/build-lobby-ui-pak.js <paks-directory> <output.pak> <https-mp4-url>
const fs = require('node:fs');
const path = require('node:path');
const { Pak, cosmeticTemplate } = require('./pak');
const { readProperties } = require('./uasset');
const { BATTLE_PASS } = require('./season-progression');
const { patchBattlePass } = require('./battle-pass-preview');
const { Package13 } = require('../Cosmetics/Port/lib/package13');
const { load, readProps } = require('../Cosmetics/Port/lib/tagged');
const { R } = require('../Cosmetics/Port/lib/legacy');
const { Properties, property, soft, fname, str, int, float, arrayStructRows } = require('../Cosmetics/Port/properties');
const { buildPak, readPak } = require('../Cosmetics/Port/lib/pak');

const picture = name => `/Game/UI/Foundation/Textures/Icons/Items/${name}.${name}`;
const weeklyArt = { image: picture('T-FNBR-BattlePassChallenge-Silver'), background: picture('T-FNBR-BattlePassChallenge-Silver-L') };
const hasImage = value => typeof value === 'string' && value !== 'None' && value.startsWith('/Game/');

// The map's list/markers read objective HudIcon and Quest.ChallengeIcon tags, not item previews.
// Use the original 13.40 challenge type icons, including for its Season 13 quests with no icon tag.
const iconPath = name => `/Game/Athena/UI/Challenges/Art/ChallengeTypeIcons/UI_ChallengeIcon_${name}.UI_ChallengeIcon_${name}`;
function objectiveIcon(objective) {
  const stats = objective.InlineObjectiveStats || [], text = JSON.stringify(stats);
  if (/ammobox/i.test(text)) return ['AmmoBox', iconPath('Ammo')];
  if (/treasurechest|supplydrop/i.test(text)) return ['Collect', iconPath('Collect')];
  if (/fishing|catchfish/i.test(text)) return ['Fish', iconPath('Fishing')];
  if (/emote|dance/i.test(text)) return ['Emote', iconPath('Emote')];
  const event = String(stats[0]?.Type || '').split('::').pop();
  const kind = { Kill: 'Elim', Damage: 'Damage', Collect: 'Collect', Destroy: 'Destroy',
    Interact: 'Interact', Visit: 'Visit', Land: 'Land', Win: 'Placement' }[event] || 'Find';
  return [kind, kind === 'Placement' ? '/Game/UI/Foundation/Textures/Icons/Quest/T-Icon-Trophy-64.T-Icon-Trophy-64' : iconPath(kind)];
}

function challengeArt(name) {
  return weeklyArt;
}

function patchChallenge(ua, ue, { bundle, art }) {
  const before = readProperties(ua, ue), pkg = new Package13(ua, ue), props = new Properties(pkg);
  if (!bundle && before.Objectives?.length) {
    const image = before.Objectives.find(objective => hasImage(objective.HudIcon))?.HudIcon || objectiveIcon(before.Objectives[0])[1];
    art = { image, background: image };
  } else if (bundle) art = { image: hasImage(before.SmallPreviewImage) ? before.SmallPreviewImage : art.image,
    background: hasImage(before.LargePreviewImage) ? before.LargePreviewImage : art.background };
  let changed = false;
  for (const [key, image] of [['SmallPreviewImage', art.image], ['LargePreviewImage', art.background]]) if (!hasImage(before[key])) {
    props.set(key, 'SoftObjectProperty', soft(pkg, image)); changed = true;
  }
  if (bundle && (!hasImage(before.DisplayStyle?.DisplayImage) || !hasImage(before.DisplayStyle?.CustomBackground))) {
    const loaded = load(ua, ue), tag = loaded.exports[0].props.find(t => t.name === 'DisplayStyle');
    const fields = tag ? readProps(new R(loaded.body, tag.valueAt), loaded.names, loaded.ref).props : [];
    const parts = fields.filter(t => !['DisplayImage', 'CustomBackground'].includes(t.name))
      .map(t => loaded.body.subarray(t.start, t.valueAt + t.size));
    parts.push(property(pkg, 'DisplayImage', 'SoftObjectProperty', soft(pkg, hasImage(before.DisplayStyle?.DisplayImage) ? before.DisplayStyle.DisplayImage : art.image)),
      property(pkg, 'CustomBackground', 'SoftObjectProperty', soft(pkg, hasImage(before.DisplayStyle?.CustomBackground) ? before.DisplayStyle.CustomBackground : art.background)), fname(pkg, 'None'));
    props.set('DisplayStyle', 'StructProperty', Buffer.concat(parts), 'FortChallengeSetStyle'); changed = true;
  }
  if (!bundle && before.Objectives?.some(objective => !hasImage(objective.HudIcon))) {
    const loaded = load(ua, ue), tag = loaded.exports[0].props.find(t => t.name === 'Objectives');
    const rows = arrayStructRows(loaded, tag), values = [];
    for (let index = 0; index < rows.length; index++) {
      const objective = before.Objectives[index], row = rows[index], missing = !hasImage(objective.HudIcon);
      values.push(...row.filter(t => !missing || t.name !== 'HudIcon').map(t => loaded.body.subarray(t.start, t.valueAt + t.size)));
      if (missing) values.push(property(pkg, 'HudIcon', 'SoftObjectProperty', soft(pkg, objectiveIcon(objective)[1])));
      values.push(fname(pkg, 'None'));
    }
    const header = Buffer.from(loaded.body.subarray(tag.valueAt, tag.valueAt + 53));
    // The inner struct tag's serialized size describes all rows (the raw header keeps its native struct name/GUID).
    header.writeInt32LE(Buffer.concat(values).length, 20);
    props.set('Objectives', 'ArrayProperty', Buffer.concat([header, ...values]), 'StructProperty'); changed = true;
  }
  if (!bundle && before.Objectives?.length && !(before.GameplayTags || []).some(tag => tag.startsWith('Quest.ChallengeIcon.'))) {
    const tags = [...(before.GameplayTags || []), `Quest.ChallengeIcon.${objectiveIcon(before.Objectives[0])[0]}`];
    props.set('GameplayTags', 'StructProperty', Buffer.concat([int(tags.length), ...tags.map(tag => fname(pkg, tag))]), 'GameplayTagContainer'); changed = true;
  }
  if (!changed) return null;
  props.finish();
  const result = pkg.build(), after = readProperties(result.ua, result.ue);
  if (!bundle && after.Objectives?.some(objective => !hasImage(objective.HudIcon))) throw new Error('Objective icon readback failed.');
  if (!hasImage(after.SmallPreviewImage) || !hasImage(after.LargePreviewImage) ||
      (bundle && (!hasImage(after.DisplayStyle?.DisplayImage) || !hasImage(after.DisplayStyle?.CustomBackground)))) throw new Error('Challenge art readback failed.');
  // Changing art must not change objectives, rewards, unlock conditions or localization.
  const gameplay = value => Object.fromEntries(Object.entries(value).filter(([key]) => !['SmallPreviewImage', 'LargePreviewImage', 'DisplayStyle', 'GameplayTags'].includes(key))
    .map(([key, data]) => [key, key === 'Objectives' ? data.map(({ HudIcon, ...objective }) => objective) : data]));
  if (JSON.stringify(gameplay(before)) !== JSON.stringify(gameplay(after))) throw new Error('Challenge gameplay changed while patching its art.');
  return result;
}

function patchMovie(ua, ue, url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.pathname.endsWith('.mp4')) throw new Error('An HTTPS MP4 URL is required.');
  const pkg = new Package13(ua, ue);
  pkg.rename('FileMediaSource', 'StreamMediaSource');
  pkg.rename('Default__FileMediaSource', 'Default__StreamMediaSource');
  const props = new Properties(pkg);
  props.remove('FilePath').remove('PrecacheFile').set('StreamUrl', 'StrProperty', str(url)).finish();
  const result = pkg.build(), readback = load(result.ua, result.ue);
  if (readback.exports[0].className !== 'StreamMediaSource' || readProperties(result.ua, result.ue).StreamUrl !== url)
    throw new Error('Movie source readback failed.');
  return result;
}

// A portrait and a pair of stacked accessory cards share the same baseline.
const shopCards = new Map([
  ['AthenaDirectAcquisitionOfferWidgetResizable', [768, 608, 524]],
  ['AthenaDirectAcquisitionOfferWidgetSmall', [292, 256, 252]],
  ['ResizableTileStorefront', null], ['SmallTileStorefront', null],
]);

function patchShopCards(ua, ue, name) {
  if (!shopCards.has(name)) throw Error('Unknown shop widget');
  const dimensions = shopCards.get(name);
  const source = load(ua, ue);
  const widget = dimensions ? 'SBTileSize' : 'EntryBox_OfferEntries';
  const matches = source.exports.filter(e => e.name === widget);
  if (matches.length !== 1) throw Error('Unexpected shop widget: ' + widget);
  const body = Buffer.from(source.body);
  function field(key, type, values, next) {
    const prop = matches[0].props.find(t => t.name === key && t.type === type);
    if (prop?.size !== values.length * 4 || values.some((v, i) => body.readFloatLE(prop.valueAt + 4 * i) !== v))
      throw Error('Unexpected shop layout: ' + key);
    next.forEach((v, i) => body.writeFloatLE(v, prop.valueAt + 4 * i));
  }
  if (dimensions) {
    field('WidthOverride', 'FloatProperty', [dimensions[0]], [304]);
    field('HeightOverride', 'FloatProperty', [dimensions[1]], [dimensions[2]]);
  } else field('EntrySpacing', 'StructProperty', [4, 4], [20, 20]);
  return { ua, ue: body.subarray(ua.length) };
}

// Place a non-interactive blue wash underneath the native shop. Do not tint other lobby screens.
function shopBackdrop(pkg, source) {
  const root = source.exports.findIndex(e => e.name === 'Overlay_0' && e.className === 'Overlay');
  if (root < 0 || source.exports.some(e => e.name === 'SaturnShopBlue')) return;
  const panel = source.exports[root], slots = panel.props.find(t => t.name === 'Slots');
  if (slots?.size !== 8 || source.body.readInt32LE(slots.valueAt) !== 1) throw Error('Unexpected shop overlay');
  const child = source.body.readInt32LE(slots.valueAt + 4), slot = source.exports[child - 1];
  if (slot.className !== 'OverlaySlot' || slot.outer !== root + 1) throw Error('Unexpected shop overlay slot');
  const end = [fname(pkg, 'None'), int(0)];
  const index = source.exports.length + 1;
  const bg = pkg.appendExport({ name: 'SaturnShopBlue', outer: panel.outer,
    cls: pkg.assetImport('/Script/UMG', 'Border', 'Class', '/Script/CoreUObject'),
    tmpl: pkg.assetImport('/Script/UMG', 'Default__Border', 'Border', '/Script/UMG') }, Buffer.concat([
    property(pkg, 'BrushColor', 'StructProperty', Buffer.concat([0.001, 0.112, 0.95, 0.85].map(float)), 'LinearColor'),
    property(pkg, 'Visibility', 'ByteProperty', fname(pkg, 'ESlateVisibility::HitTestInvisible'), 'ESlateVisibility'),
    property(pkg, 'Slot', 'ObjectProperty', int(index + 1)), ...end]));
  const layer = pkg.appendExport({ name: 'SaturnShopBlueSlot', outer: root + 1, cls: slot.cls, tmpl: slot.tmpl },
    Buffer.concat([property(pkg, 'Parent', 'ObjectProperty', int(root + 1)),
      property(pkg, 'Content', 'ObjectProperty', int(bg)), ...end]));
  pkg.addDependency(bg - 1, 1, layer);
  pkg.addDependency(layer - 1, 1, bg);
  pkg.addDependency(root, 1, layer);
  new Properties(pkg, root).set('Slots', 'ArrayProperty',
    Buffer.concat([int(2), int(layer), int(child)]), 'ObjectProperty').finish();
}

function patchShopNavigation(ua, ue) {
  const source = load(ua, ue);
  const widget = (name, ...classes) => {
    const index = source.exports.findIndex(entry => entry.name === name && classes.includes(entry.className));
    if (index < 0) throw new Error(`Unexpected item shop widget: ${name}`);
    return index;
  };
  const root = widget('VerticalBox_Sections', 'VerticalBox');
  const panel = widget('HBox_Sections', 'HorizontalBox', 'VerticalBox');
  const scroll = widget('ScrollBox_Sections', 'ScrollBox');
  const scale = widget('ScaleBox_3', 'ScaleBox');
  const slotFor = (type, content) => {
    const index = source.exports.findIndex(entry => entry.className === type &&
      entry.props.some(tag => tag.name === 'Content' && tag.value === content));
    if (index < 0) throw new Error(`Unexpected item shop slot for ${content}`);
    return index;
  };
  const viewport = slotFor('VerticalBoxSlot', 'ScaleBox_3');
  const safeZone = slotFor('SafeZoneSlot', 'VerticalBox');
  const slots = source.exports[root].props.find(tag => tag.name === 'Slots' && tag.inner === 'ObjectProperty');
  if (slots?.size !== 12 || source.body.readInt32LE(slots.valueAt) !== 2) throw new Error('Unexpected item shop navigation layout.');
  const children = [4, 8].map(offset => source.body.readInt32LE(slots.valueAt + offset));
  const contents = children.map(child => source.exports[child - 1]?.props.find(tag => tag.name === 'Content')?.value);
  if (contents[0] === 'HorizontalBox_SelectionBox' && contents[1] === 'SafeZone_4') children.reverse();
  else if (contents[0] !== 'SafeZone_4' || contents[1] !== 'HorizontalBox_SelectionBox') throw new Error('Unexpected item shop navigation slots.');
  const pkg = new Package13(ua, ue);
  new Properties(pkg, root).set('Slots', 'ArrayProperty', Buffer.concat([int(2), ...children.map(int)]), 'ObjectProperty').finish();

  // The screen populates HBox_Sections by name. Change only this empty panel, keeping
  // the horizontal tab strip and the offer layout within each storefront intact.
  const sectionBox = source.exports[panel], vertical = source.exports[root];
  if (sectionBox.props.some(tag => tag.name === 'Slots')) throw new Error('Expected an empty dynamic shop panel.');
  pkg.ua.writeInt32LE(vertical.cls, sectionBox.at);
  pkg.ua.writeInt32LE(vertical.tmpl, sectionBox.at + 8);
  pkg.dependencies[panel][2] = pkg.dependencies[panel][2].map(ref =>
    ref === sectionBox.cls ? vertical.cls : ref === sectionBox.tmpl ? vertical.tmpl : ref);

  // Give the scroller the space left between the fixed controls. Fit the widest
  // row to the viewport, leaving the combined height free to scroll.
  new Properties(pkg, safeZone).set('VAlign', 'ByteProperty', fname(pkg, 'VAlign_Fill'), 'EVerticalAlignment').finish();
  const fill = Buffer.concat([property(pkg, 'SizeRule', 'ByteProperty', fname(pkg, 'ESlateSizeRule::Fill'), 'ESlateSizeRule'), fname(pkg, 'None')]);
  new Properties(pkg, viewport).set('Size', 'StructProperty', fill, 'SlateChildSize').finish();
  new Properties(pkg, scale).set('Stretch', 'ByteProperty', fname(pkg, 'EStretch::ScaleToFitX'), 'EStretch')
    .remove('UserSpecifiedScale').finish();
  new Properties(pkg, scroll).set('Orientation', 'ByteProperty', fname(pkg, 'Orient_Vertical'), 'EOrientation')
    .set('NavigationScrollPadding', 'FloatProperty', float(24)).finish();
  shopBackdrop(pkg, source);
  const result = pkg.build();
  return result.ua.equals(ua) && result.ue.equals(ue) ? null : result;
}

function build({ paks, output, videoUrl, keys, ports = [] }) {
  const quests = require('./Season13/quests.json');
  const daily = Object.values(require('./Season13/quest-rules.json').quests).filter(quest => quest.daily);
  const templates = new Map([...Object.values(quests.ChallengeBundles), ...Object.values(quests.Quests), ...daily]
    .map(item => [item.templateId.split(':')[1].toLowerCase(), item.templateId.startsWith('ChallengeBundle:')]));
  const artNames = new Set(Object.values(weeklyArt).map(image => image.split('.').pop().toLowerCase()));
  // The Battle Pass has two native video actions: its purchase movie and the season cinematic replay.
  const movieNames = ['FNBR_SeasonCurrent_BP_CONSOLE', 'FNBR_SeasonCurrent_BP_MOBILE', 'FNBR_Season11_Cine_CONSOLE', 'FNBR_Season11_Cine_MOBILE'];
  const shopName = 'ItemShopScreen';
  const seasonAsset = 'FortniteGame/Content/Athena/Items/Seasons/AthenaSeason13.uasset';
  const wantedRewards = new Set(Object.values(BATTLE_PASS.tiers).flatMap(rows =>
    Object.values(rows).flatMap(row => row.cosmetics.map(id => id.split(':').pop().toLowerCase()))));
  const rewardAssets = new Map(), sources = new Map(), opened = [], entries = [], report = { challenges: 0, movies: 0, battlePass: false };
  // SaturnFN Series rewards live in the cosmetic paks, outside the original build.
  for (const { templateId, path: assetPath } of ports) {
    rewardAssets.set(templateId.split(':')[1].toLowerCase(), assetPath);
    rewardAssets.set(templateId.toLowerCase(), assetPath);
  }
  try {
    for (const filename of fs.readdirSync(paks).filter(name => name.endsWith('.pak') && !name.startsWith('._')).sort()) {
      const pak = new Pak(path.join(paks, filename), keys); let used = false;
      for (const file of pak.files.keys()) if (file.endsWith('.uasset')) {
        const name = path.basename(file, '.uasset'), canonical = (pak.mount + file).replace(/^(?:\.\.\/)+/, '');
        const assetName = name.toLowerCase();
        if (wantedRewards.has(assetName)) {
          const template = cosmeticTemplate(canonical);
          if (template) {
            const assetPath = canonical.replace(/^FortniteGame\/Content/, '/Game').slice(0, -7) + '.' + name;
            rewardAssets.set(assetName, assetPath);
            rewardAssets.set(template.toLowerCase(), assetPath);
          }
        }
        if (!templates.has(assetName) && !artNames.has(assetName) && !movieNames.includes(name) && name !== shopName && !shopCards.has(name) &&
            !/ChallengeTypeIcons\//.test(file) && name !== 'T-Icon-Trophy-64' && canonical !== seasonAsset) continue;
        sources.set(canonical.toLowerCase(), { pak, file, canonical }); used = true;
      }
      if (used) opened.push(pak); else pak.close();
    }
    const wanted = new Map([...sources.values()].filter(source => templates.has(path.basename(source.file, '.uasset').toLowerCase()))
      .map(source => [path.basename(source.file, '.uasset').toLowerCase(), source]));
    for (const [name, bundle] of templates) {
      const source = wanted.get(name);
      if (!source) throw new Error(`Challenge absent from build: ${name}`);
      const art = challengeArt(name);
      for (const image of Object.values(art)) if (!sources.has(image.split('.')[0].replace('/Game/', 'FortniteGame/Content/').toLowerCase() + '.uasset'))
        throw new Error(`Challenge texture absent from build: ${image}`);
      const ua = source.pak.extract(source.file), ue = source.pak.extract(source.file.replace('.uasset', '.uexp'));
      for (const objective of readProperties(ua, ue).Objectives || []) if (!hasImage(objective.HudIcon)) {
        const image = objectiveIcon(objective)[1];
        if (!sources.has(image.split('.')[0].replace('/Game/', 'FortniteGame/Content/').toLowerCase() + '.uasset'))
          throw new Error(`Objective icon absent from build: ${image}`);
      }
      const patched = patchChallenge(ua, ue, { bundle, art });
      if (patched) {
        entries.push({ name: source.canonical, data: patched.ua }, { name: source.canonical.replace('.uasset', '.uexp'), data: patched.ue });
        report.challenges++;
      }
    }
    for (const name of movieNames) {
      const source = [...sources.values()].find(source => path.basename(source.file, '.uasset') === name);
      if (!source) throw new Error(`Movie source absent from build: ${name}`);
      const patched = patchMovie(source.pak.extract(source.file), source.pak.extract(source.file.replace('.uasset', '.uexp')), videoUrl);
      entries.push({ name: source.canonical, data: patched.ua }, { name: source.canonical.replace('.uasset', '.uexp'), data: patched.ue });
      report.movies++;
    }
    for (const name of shopCards.keys()) {
      const src = [...sources.values()].find(s => path.basename(s.file, '.uasset') === name);
      if (!src) throw Error('Missing shop widget: ' + name);
      const card = patchShopCards(src.pak.extract(src.file), src.pak.extract(src.file.replace('.uasset', '.uexp')), name);
      entries.push({ name: src.canonical, data: card.ua }, { name: src.canonical.replace('.uasset', '.uexp'), data: card.ue });
    }
    const shop = [...sources.values()].find(source => path.basename(source.file, '.uasset') === shopName);
    if (!shop) throw new Error('Item shop screen absent from build.');
    const shopNavigation = patchShopNavigation(shop.pak.extract(shop.file), shop.pak.extract(shop.file.replace('.uasset', '.uexp')));
    if (shopNavigation) entries.push({ name: shop.canonical, data: shopNavigation.ua },
      { name: shop.canonical.replace('.uasset', '.uexp'), data: shopNavigation.ue });
    const season = sources.get(seasonAsset.toLowerCase());
    if (!season) throw new Error('AthenaSeason13 absent from build.');
    const preview = patchBattlePass(season.pak.extract(season.file), season.pak.extract(season.file.replace('.uasset', '.uexp')),
      BATTLE_PASS, rewardAssets);
    if (preview) {
      entries.push({ name: season.canonical, data: preview.ua }, { name: season.canonical.replace('.uasset', '.uexp'), data: preview.ue });
      report.battlePass = true;
    }
    const bytes = buildPak(entries);
    if (readPak(bytes).files.size !== entries.length) throw new Error('Lobby UI pak readback failed.');
    fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, bytes);
    return { ...report, files: entries.length, bytes: bytes.length, output };
  } finally { for (const pak of opened) pak.close(); }
}

if (require.main === module) {
  try { console.log(JSON.stringify(build({ paks: process.argv[2], output: process.argv[3], videoUrl: process.argv[4],
    keys: require('../../Saved/Lobby/keys.json'), ports: require('../../Saved/Lobby/cosmetic-ports.json').cosmetics }))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { challengeArt, objectiveIcon, patchChallenge, patchMovie, patchShopNavigation, patchShopCards, build };
