'use strict';

// The 13.40 Mac shipping client ignores -GameUserSettingsINI, -EngineINI and any user Engine.ini (verified live: the
// engine never opened those files). The injected client applies this preset once at startup, at a priority the
// graphics menu can override. MacPerformance keeps just the mesh and texture overrides when Fortnite reloads
// the corresponding Low group during travel. Replaying the whole preset would erase lobby choices.
const PERFORMANCE_CVARS = {
  // Every menu group at its lowest. Effects and Shading select Low material quality: switching to it reloads the
  // shader maps once per Fortnite launch, about 5 s in the lobby when the menu was higher (nothing when it is at Low).
  'sg.ViewDistanceQuality': '0',
  'sg.AntiAliasingQuality': '0',
  'sg.ShadowQuality': '0',
  'sg.PostProcessQuality': '0',
  'sg.TextureQuality': '0',
  'sg.EffectsQuality': '0',
  'sg.FoliageQuality': '0',
  'sg.ShadingQuality': '0',
  'r.MaterialQualityLevel': '0',
  // No V-Sync, and frames capped at the display's refresh rate (performanceClientEnvironment; 60 when unknown), whatever the
  // menu's frame rate limit (console t.MaxFPS replaces it, verified live). Uncapped (t.MaxFPS 0) the game rendered ~97 FPS on
  // a 60 Hz screen and ran out of Metal drawables: the RHI thread then waited the 1 s nextDrawable timeout, ~1 s freezes in
  // match and in the lobby (STAT_MetalMakeDrawableTime in every one).
  't.MaxFPS': '60',
  'r.VSync': '0',
  // Leave the 3D render scale to Fortnite so the saved menu value survives a restart.
  // Occlusion by the depth pyramid instead of one hardware query per object: 3050 draw calls became 950 for the
  // RHI thread, whose CPU cost Rosetta multiplies.
  'r.HZBOcclusion': '1',
  // More aggressive initial values for variables the quality groups also control. The menu can replace them.
  // Keep visual switches absent from the shipped scalability sections (fog, grass.Enable, reflection environment,
  // landscape bias, contact shadows, single-layer water reflections) at their native defaults: menu High cannot
  // undo those switches, even after their priority is lowered.
  'r.ViewDistanceScale': '0.4',
  // Use the models' existing lower polygon LODs earlier, without forcing a single LOD on every asset.
  'r.StaticMeshLODDistanceScale': '8',
  'r.SkeletalMeshLODBias': '3',
  // The Mac equivalent of the coarse texture look from a positive driver LOD bias. Request 1/8 normal
  // detail and cap the screen size used by the streamer only. 13.40 Low already sets MipBias=16 (budget)
  // and MaxAnisotropy=0. Avoid a global sampler bias affecting UI textures or landscape height maps.
  'r.Streaming.Boost': '0.125',
  'r.Streaming.MaxEffectiveScreenSize': '256',
  'foliage.DensityScale': '0',
  'grass.DensityScale': '0',
  // What Low still draws, with matching setters in the quality groups.
  'r.BloomQuality': '0',
  'r.LightFunctionQuality': '0',
  // Game thread: no automatic Battle Royale replay (it recorded every frame over budget, 0.8 to 1.4 ms, plus
  // checkpoints) and a full garbage collection every 3 minutes instead of every 61 seconds (each one froze the game
  // for 0.4 to 2.9 s). The animation budget stays Fortnite's 1.5 ms: at 1.0 ms Rosetta's cost per character made the
  // allocator skip most frames of the other players' animations, which then moved in jerks.
  'Fort.AutomaticClientReplayRecordingBR': '0',
  'gc.TimeBetweenPurgingPendingKillObjects': '180',
};

function performanceMode(env = process.env) { return env.SATURN_PERFORMANCE_MODE === '1'; }
function canReusePerformanceClient(previous, enabled) { return (previous.performanceMode === true) === enabled; }

/** The main display's refresh rate in Hz (`system_profiler`, about 0.4 s), or null when unknown. */
function displayRefreshRate(run = () => require('node:child_process').execFileSync('/usr/sbin/system_profiler',
  ['SPDisplaysDataType', '-json'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })) {
  try {
    const displays = (JSON.parse(run()).SPDisplaysDataType || []).flatMap(card => card.spdisplays_ndrvs || []);
    const main = displays.find(display => display.spdisplays_main === 'spdisplays_yes') || displays[0];
    const hz = Number(String(main?._spdisplays_resolution || main?.spdisplays_resolution || '').match(/@\s*([\d.]+)\s*Hz/i)?.[1]);
    return hz >= 30 && hz <= 500 ? Math.round(hz) : null;
  } catch { return null; }
}

/** Startup-only defaults, including for guests. An explicit empty value prevents inherited presets in standard mode.
 *  `refreshRate` (Hz) replaces the preset's 60 FPS cap with the screen's own. */
function performanceClientEnvironment(enabled, refreshRate = null) {
  if (enabled !== true) return { SATURN_PERFORMANCE_CVARS: '' };
  const cvars = { ...PERFORMANCE_CVARS };
  if (Number.isInteger(refreshRate) && refreshRate >= 30) cvars['t.MaxFPS'] = String(refreshRate);
  return { SATURN_PERFORMANCE_CVARS: Object.entries(cvars).map(([name, value]) => `${name}=${value}`).join('\n') };
}

/** Match-specific GC policy consumes this value; graphics belong to client startup, never match startup. */
function performanceHostArguments(client) {
  if (client?.performanceMode !== true) return [];
  const name = 'gc.TimeBetweenPurgingPendingKillObjects';
  return ['--client-cvar', `${name}=${PERFORMANCE_CVARS[name]}`];
}

module.exports = { PERFORMANCE_CVARS, displayRefreshRate, performanceMode, canReusePerformanceClient, performanceClientEnvironment, performanceHostArguments };
