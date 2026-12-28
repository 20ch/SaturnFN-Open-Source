'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { PERFORMANCE_CVARS, displayRefreshRate, performanceMode, canReusePerformanceClient, performanceClientEnvironment, performanceHostArguments } = require('../Tools/Lobby/performance');

const host = path.join(__dirname, '../Binaries/Mac/FortExternalServer');

test('Performance is opt-in and old client metadata counts as standard', () => {
  assert.equal(performanceMode({ SATURN_PERFORMANCE_MODE: '1' }), true);
  for (const value of [undefined, '0', 'true', '', 'yes']) assert.equal(performanceMode({ SATURN_PERFORMANCE_MODE: value }), false);
  assert.equal(canReusePerformanceClient({}, false), true);
  assert.equal(canReusePerformanceClient({}, true), false);
  assert.equal(canReusePerformanceClient({ performanceMode: true }, true), true);
  assert.equal(canReusePerformanceClient({ performanceMode: true }, false), false);
  assert.equal(canReusePerformanceClient({ performanceMode: false }, true), false);
});

test('Performance defaults reach the client at startup, including when it joins as a guest', () => {
  for (const enabled of [undefined, null, false, 'true', 1])
    assert.deepEqual(performanceClientEnvironment(enabled), { SATURN_PERFORMANCE_CVARS: '' });
  const preset = performanceClientEnvironment(true).SATURN_PERFORMANCE_CVARS;
  assert.deepEqual(Object.fromEntries(preset.split('\n').map(line => line.split('='))), PERFORMANCE_CVARS);
});

test('match startup never overwrites graphics chosen in the lobby or a previous match', () => {
  for (const client of [undefined, null, {}, { performanceMode: false }, { performanceMode: 'true' }, { performanceMode: 1 }])
    assert.deepEqual(performanceHostArguments(client), []);
  assert.deepEqual(performanceHostArguments({ pid: 42, performanceMode: true }),
    ['--client-cvar', 'gc.TimeBetweenPurgingPendingKillObjects=180']);
});

test('Potato preserves the native 3D resolution across launches and display changes', () => {
  for (const hz of [null, 60, 120, 180]) {
    const preset = performanceClientEnvironment(true, hz).SATURN_PERFORMANCE_CVARS;
    assert.doesNotMatch(preset, /^(r\.ScreenPercentage|sg\.ResolutionQuality)=/im);
    assert.match(preset, /^sg\.ShadowQuality=0$/m);
  }
});

test('the profile uses potato graphics with a display-based frame cap', () => {
  assert.equal(PERFORMANCE_CVARS['t.MaxFPS'], '60');
  assert.equal(PERFORMANCE_CVARS['r.VSync'], '0');
  assert.equal(PERFORMANCE_CVARS['r.HZBOcclusion'], '1');
  assert.equal(PERFORMANCE_CVARS['r.ViewDistanceScale'], '0.4');
  assert.equal(PERFORMANCE_CVARS['r.MaterialQualityLevel'], '0');
  assert.equal(PERFORMANCE_CVARS['gc.TimeBetweenPurgingPendingKillObjects'], '180');
  for (const group of ['ViewDistance', 'AntiAliasing', 'Shadow', 'PostProcess', 'Texture', 'Effects', 'Foliage', 'Shading'])
    assert.equal(PERFORMANCE_CVARS[`sg.${group}Quality`], '0', group);
  for (const name of ['foliage.DensityScale', 'grass.DensityScale', 'r.BloomQuality', 'r.LightFunctionQuality', 'Fort.AutomaticClientReplayRecordingBR'])
    assert.equal(PERFORMANCE_CVARS[name], '0', name);
  for (const name of ['grass.Enable', 'r.Fog', 'r.ReflectionEnvironment', 'r.ContactShadows', 'r.LandscapeLODBias', 'r.Water.SingleLayer.Reflection'])
    assert.equal(PERFORMANCE_CVARS[name], undefined, `${name} cannot be restored by a menu quality change`);
  // FortExternalServer takes at most 64 --client-cvar.
  assert.ok(Object.keys(PERFORMANCE_CVARS).length <= 64);
});

test('Potato requests coarser textures and models independently of 3D resolution', () => {
  const names = Object.keys(PERFORMANCE_CVARS);
  for (const [group, overrides] of Object.entries({
    'sg.TextureQuality': { 'r.Streaming.Boost': '0.125', 'r.Streaming.MaxEffectiveScreenSize': '256' },
    'sg.ViewDistanceQuality': { 'r.StaticMeshLODDistanceScale': '8', 'r.SkeletalMeshLODBias': '3' },
  })) {
    for (const [name, value] of Object.entries(overrides)) {
      assert.equal(PERFORMANCE_CVARS[name], value);
      assert.ok(names.indexOf(group) < names.indexOf(name), `${name} must follow the Low group it overrides`);
    }
  }
  // Leave non-streamed textures and the game's texture memory budget alone.
  for (const name of ['r.MipMapLODBias', 'r.Streaming.PoolSize', 'r.Streaming.UsePerTextureBias'])
    assert.equal(PERFORMANCE_CVARS[name], undefined);
});

test('the other players keep Fortnite\'s animation budget, so they do not move in jerks', () => {
  // At 1.0 ms (Fortnite: 1.5 ms) the allocator skipped most of their animation frames under Rosetta.
  assert.equal(PERFORMANCE_CVARS['a.Budget.BudgetMs'], undefined);
  assert.equal(PERFORMANCE_CVARS['a.Budget.Enabled'], undefined);
});

test('the native host accepts the whole profile and refuses anything but dotted variables with numbers', { skip: !fs.existsSync(host) && 'host not built' }, () => {
  const run = (...args) => spawnSync(host, [...args, '--help'], { encoding: 'utf8' });
  assert.equal(run(...Object.entries(PERFORMANCE_CVARS).flatMap(([name, value]) => ['--client-cvar', `${name}=${value}`])).status, 0);
  for (const value of ['open=1', 'exit=1', 'r.X=1;quit', 'r.X=', '=1', 'r.=1', 'r.X=abc', 'r.X=1.2.3', 'r.X=1-2', 'r.X=5.'])
    assert.match(run('--client-cvar', value).stderr, /Invalid client console variable/, value);
});

test('the frame cap follows the main display, 60 FPS when it is unknown', () => {
  const lines = env => Object.fromEntries(env.SATURN_PERFORMANCE_CVARS.split('\n').map(line => line.split('=')));
  assert.equal(lines(performanceClientEnvironment(true, 120))['t.MaxFPS'], '120');
  assert.equal(lines(performanceClientEnvironment(true, null))['t.MaxFPS'], '60');
  assert.deepEqual(performanceClientEnvironment(false, 120), { SATURN_PERFORMANCE_CVARS: '' });
  const profile = displays => () => JSON.stringify({ SPDisplaysDataType: [{ spdisplays_ndrvs: displays }] });
  assert.equal(displayRefreshRate(profile([{ _spdisplays_resolution: '1920 x 1080 @ 60.00Hz', spdisplays_main: 'spdisplays_yes' }])), 60);
  assert.equal(displayRefreshRate(profile([{ _spdisplays_resolution: '2560 x 1440 @ 144.00Hz' },
    { _spdisplays_resolution: '3024 x 1964 @ 120.00Hz', spdisplays_main: 'spdisplays_yes' }])), 120);
  assert.equal(displayRefreshRate(profile([{ _spdisplays_resolution: '1920 x 1080' }])), null);
  assert.equal(displayRefreshRate(() => { throw new Error('absent'); }), null);
});
