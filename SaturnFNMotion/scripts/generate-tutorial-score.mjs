import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Score for the 64 s tutorial (src/tutorial). Same synth voices as the film
// score, calmer: a pad bed, a soft pulse while you follow along, a key click
// on every typed character and a click on every pointer press.
const script = JSON.parse(readFileSync(new URL("../src/tutorial/script.json", import.meta.url), "utf8"));
const rate = 48000;
const seconds = script.total;
const length = Math.round(rate * seconds);
const L = new Float64Array(length);
const R = new Float64Array(length);
const sendL = new Float64Array(length);
const sendR = new Float64Array(length);
const tau = Math.PI * 2;
let seed = 1313;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed / 0x100000000) * 2 - 1;
};
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const smooth = (x) => {
  const y = Math.max(0, Math.min(1, x));
  return y * y * (3 - 2 * y);
};
const add = (i, v, pan = 0, send = 0.18) => {
  if (i < 0 || i >= length) return;
  const gl = Math.sqrt((1 - pan) / 2);
  const gr = Math.sqrt((1 + pan) / 2);
  L[i] += v * gl;
  R[i] += v * gr;
  sendL[i] += v * gl * send;
  sendR[i] += v * gr * send;
};
const at = (t) => Math.round(t * rate);

/* ---------------------------------------------------------------- voices */

const pad = (start, end, notes, gain = 1, bright = 0.3, pan = 0) => {
  const dur = end - start;
  let lp = 0;
  for (let j = 0; j < rate * (dur + 1.2); j++) {
    const t = j / rate;
    const env = smooth(t / 0.9) * smooth((dur + 1.2 - t) / 1.6) * 0.016 * gain;
    let s = 0;
    notes.forEach((m, k) => {
      const f = hz(m);
      s +=
        (Math.sin(tau * f * t + Math.sin(t * 0.7 + k) * 0.2) +
          Math.sin(tau * f * 1.003 * t) * 0.6 +
          Math.sin(tau * f * 2.001 * t) * 0.18 * bright) /
        (1 + k * 0.15);
    });
    lp += (s - lp) * (0.05 + bright * 0.4);
    add(at(start) + j, lp * env, pan + Math.sin(t * 0.5) * 0.2, 0.5);
  }
};

const pluck = (t0, midi, gain = 1, pan = 0, decay = 7) => {
  const f = hz(midi);
  for (let j = 0; j < rate * 1.6; j++) {
    const t = j / rate;
    const env = smooth(t / 0.003) * Math.exp(-t * decay);
    const s =
      Math.sin(tau * f * t + Math.sin(tau * f * 2 * t) * 0.5 * Math.exp(-t * 14)) +
      Math.sin(tau * f * 3.0 * t) * 0.12 * Math.exp(-t * 20);
    add(at(t0) + j, s * env * 0.05 * gain, pan, 0.45);
  }
};

const bell = (t0, midi, gain = 1, pan = 0) => {
  const f = hz(midi);
  const partials = [
    [1, 1, 2.2],
    [2.76, 0.45, 4],
    [5.4, 0.22, 7],
    [8.93, 0.1, 11],
  ];
  for (let j = 0; j < rate * 4; j++) {
    const t = j / rate;
    let s = 0;
    for (const [r, a, d] of partials) s += Math.sin(tau * f * r * t) * a * Math.exp(-t * d * 0.5);
    add(at(t0) + j, s * smooth(t / 0.002) * 0.05 * gain, pan, 0.7);
  }
};

const kick = (t0, gain = 1) => {
  for (let j = 0; j < rate * 0.5; j++) {
    const t = j / rate;
    const s = Math.sin(tau * (44 * t + 70 * 0.04 * (1 - Math.exp(-t / 0.04))));
    add(at(t0) + j, (s * Math.exp(-t * 9) * 0.3 + random() * Math.exp(-t * 260) * 0.04) * gain * smooth(t / 0.002), 0, 0.03);
  }
};

const hat = (t0, gain = 1, open = false) => {
  let low = 0;
  for (let j = 0; j < rate * (open ? 0.3 : 0.07); j++) {
    const t = j / rate;
    const n = random();
    low += (n - low) * 0.2;
    add(at(t0) + j, (n - low) * Math.exp(-t * (open ? 16 : 80)) * 0.028 * gain, 0.3, 0.1);
  }
};

const clap = (t0, gain = 1) => {
  let low = 0;
  for (let j = 0; j < rate * 0.22; j++) {
    const t = j / rate;
    const n = random();
    low += (n - low) * 0.12;
    const env =
      Math.exp(-t * 26) +
      (t > 0.011 ? Math.exp(-(t - 0.011) * 60) * 0.6 : 0) +
      (t > 0.023 ? Math.exp(-(t - 0.023) * 60) * 0.4 : 0);
    add(at(t0) + j, (n - low) * env * 0.05 * gain, -0.12, 0.35);
  }
};

const bass = (t0, midi, dur = 0.4, gain = 1) => {
  const f = hz(midi);
  for (let j = 0; j < rate * dur; j++) {
    const t = j / rate;
    const env = smooth(t / 0.006) * smooth((dur - t) / 0.05) * Math.exp(-t * 3);
    const s = Math.sin(tau * f * t) + Math.sin(tau * f * 2 * t) * 0.25 + Math.sin(tau * f * 3 * t) * 0.07;
    add(at(t0) + j, s * env * 0.11 * gain, 0, 0.02);
  }
};

/** Filtered noise moving from dark to bright (rise) or back (fall). */
const sweep = (t0, dur, gain = 1, rise = true, panFrom = -0.5, panTo = 0.5) => {
  let low = 0;
  for (let j = 0; j < rate * dur; j++) {
    const t = j / rate;
    const x = t / dur;
    const open = rise ? x : 1 - x;
    low += (random() - low) * (0.01 + open * open * 0.35);
    const env = rise ? smooth(x / 0.92) * smooth((1 - x) / 0.08) : smooth(x / 0.08) * smooth((1 - x) / 0.9);
    add(at(t0) + j, low * env * 0.16 * gain, panFrom + (panTo - panFrom) * x, 0.4);
  }
};

const impact = (t0, gain = 1) => {
  for (let j = 0; j < rate * 1.6; j++) {
    const t = j / rate;
    const s = Math.sin(tau * (32 * t + 40 * 0.12 * (1 - Math.exp(-t / 0.12))));
    add(at(t0) + j, s * Math.exp(-t * 3) * 0.32 * gain * smooth(t / 0.003), 0, 0.25);
  }
  sweep(t0, 0.9, 0.8 * gain, false, 0, 0);
};

const splash = (t0, gain = 1) => {
  let a = 0,
    b = 0;
  for (let j = 0; j < rate * 1.1; j++) {
    const t = j / rate;
    const n = random();
    a += (n - a) * 0.5;
    b += (a - b) * 0.08;
    const env = smooth(t / 0.01) * Math.exp(-t * 4.5);
    add(at(t0) + j, (a - b) * env * 0.22 * gain, Math.sin(t * 9) * 0.4, 0.5);
  }
};

const blip = (t0, f0, gain = 1, pan = 0) => {
  for (let j = 0; j < rate * 0.09; j++) {
    const t = j / rate;
    const f = f0 * (1 + t * 9);
    add(at(t0) + j, Math.sin(tau * f * t) * Math.exp(-t * 45) * 0.05 * gain, pan, 0.5);
  }
};

const click = (t0, gain = 1) => {
  for (let j = 0; j < rate * 0.03; j++) {
    const t = j / rate;
    add(at(t0) + j, (random() * 0.6 + Math.sin(tau * 3200 * t)) * Math.exp(-t * 260) * 0.09 * gain, 0.05, 0.1);
  }
};

const subDrop = (t0, dur, gain = 1) => {
  for (let j = 0; j < rate * dur; j++) {
    const t = j / rate;
    const f = 70 * Math.exp(-t * 1.3) + 28;
    add(at(t0) + j, Math.sin(tau * f * t) * smooth(t / 0.02) * smooth((dur - t) / 0.4) * 0.22 * gain, 0, 0.1);
  }
};

/* --------------------------------------------------------------- harmony */

const A = [57, 61, 64, 68, 71]; // A maj9
const Fsm = [54, 57, 61, 64, 69]; // F#m7
const D = [50, 57, 62, 66, 69]; // D maj9
const E = [52, 56, 59, 64, 66]; // E add9
const progression = [A, Fsm, D, E];

/* ------------------------------------------------------------------ cues */

const S = script.scenes;
// Same as hash() in src/film/theme.ts and keyTimes() in src/tutorial/ui.tsx.
const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const groove = (from, to, gain = 1, open = false) => {
  for (let t = from; t < to - 0.01; t += 0.5) {
    const beat = Math.round((t - from) / 0.5);
    kick(t, 0.95 * gain);
    if (beat % 2 === 1) clap(t, 0.75 * gain);
    hat(t + 0.25, 0.9 * gain, open && beat % 4 === 3);
    if (beat % 2 === 0) hat(t + 0.125, 0.35 * gain);
    const chord = progression[Math.floor(t / 2) % 4];
    if (beat % 4 === 0) bass(t, chord[0] - 12, 0.42, gain);
    if (beat % 4 === 2) bass(t + 0.25, chord[0] - 12, 0.22, gain);
    if (beat % 4 === 3) bass(t, chord[0], 0.2, gain * 0.7);
  }
};

// Pad bed through the whole film, one chord every 4 s.
for (let t0 = 0, k = 0; t0 < seconds - 4; t0 += 4, k++) pad(t0, t0 + 4.1, progression[k % 4], 0.75, 0.3, k % 2 ? 0.15 : -0.15);

// Intro.
[[0.3, 76], [0.46, 73], [0.62, 69], [1.0, 71], [1.2, 76]].forEach(([t, m], i) => pluck(t, m, 0.6, i % 2 ? -0.3 : 0.3, 5));
[2.95, 3.11, 3.27].forEach((t, i) => blip(t, 700 + i * 200, 0.8, -0.3 + i * 0.3));

// Soft pulse during the steps (96 BPM feel on a 120 grid: kick every bar, hats on the offbeat).
for (let t = S.prep[0]; t < S.play[0] + 2.9; t += 0.5) {
  const beat = Math.round((t - S.prep[0]) / 0.5);
  if (beat % 4 === 0) kick(t, 0.45);
  hat(t + 0.25, 0.35);
  const chord = progression[Math.floor(t / 4) % 4];
  if (beat % 4 === 0) bass(t, chord[0] - 12, 0.5, 0.45);
}

// Each new step: a bell and a short rise into it.
["prep", "download", "allow", "account", "game", "play"].forEach((id, i) => {
  const at = S[id][0];
  sweep(at - 0.6, 0.6, 0.45, true);
  bell(at + 0.1, [81, 83, 85, 88, 85, 81][i], 0.45, i % 2 ? 0.2 : -0.2);
});

// Keystrokes and Return, exactly when the picture types them.
script.typing.forEach((entry, index) => {
  const chars = Array.from(entry.text);
  let c = S[entry.scene][0] + entry.at;
  let last = c;
  chars.forEach((_, i) => {
    click(c, 0.32 + hash(i * 3 + index) * 0.15);
    last = c;
    c += (1 / script.cps) * (0.55 + 0.9 * hash(i * 7 + index * 31));
  });
  click(last + 0.28, 0.75);
  blip(last + 0.28, 520, 0.35, 0);
});

// Pointer clicks.
script.clicks.forEach(({ scene, at }) => {
  click(S[scene][0] + at, 1.0);
  blip(S[scene][0] + at, 900, 0.5, 0.2);
});

// PLAY: the orange flood, modes, the drop.
const play = S.play[0];
sweep(play + 2.2, 0.75, 1.0, true, 0, 0);
impact(play + 2.95, 0.9);
groove(play + 3.0, play + 8.0, 0.9);
[play + 4.1, play + 4.2, play + 4.3, play + 4.4].forEach((t, i) => pluck(t, [69, 73, 76, 81][i], 0.6, -0.3 + i * 0.2, 6));
splash(play + 5.6, 0.5);
hat(play + 5.6, 1.2, true);

// Outro.
const out = S.outro[0];
impact(out, 0.6);
bell(out + 0.2, 69, 1.0, 0);
bell(out + 0.2, 76, 0.6, 0.2);
pad(out, seconds - 0.2, A, 1.0, 0.55);
pluck(out + 0.75, 81, 0.5, -0.3, 2.5);
pluck(out + 1.3, 85, 0.4, 0.3, 2.5);

/* ------------------------------------------------- reverb and master bus */

// Schroeder reverb on the send bus: four combs in parallel, two allpasses.
const reverb = (input, offset) => {
  const out = new Float64Array(length);
  const combs = [1557, 1617, 1491, 1422].map((d) => d + offset);
  for (const d of combs) {
    const buf = new Float64Array(d);
    let idx = 0,
      lp = 0;
    for (let i = 0; i < length; i++) {
      const y = buf[idx];
      lp = y * 0.6 + lp * 0.4;
      buf[idx] = input[i] + lp * 0.84;
      out[i] += y * 0.25;
      idx = (idx + 1) % d;
    }
  }
  for (const d of [225, 556]) {
    const buf = new Float64Array(d);
    let idx = 0;
    for (let i = 0; i < length; i++) {
      const b = buf[idx];
      const y = -out[i] * 0.5 + b;
      buf[idx] = out[i] + b * 0.5;
      out[i] = y;
      idx = (idx + 1) % d;
    }
  }
  return out;
};
const wetL = reverb(sendL, 0);
const wetR = reverb(sendR, 23);

const cutoff = () => 18000;
let yl = 0,
  yr = 0,
  peak = 0;
for (let i = 0; i < length; i++) {
  const t = i / rate;
  const a = 1 - Math.exp((-tau * cutoff()) / rate);
  const xl = L[i] + wetL[i] * 0.55;
  const xr = R[i] + wetR[i] * 0.55;
  yl += (xl - yl) * a;
  yr += (xr - yr) * a;
  const fade = smooth(t / 0.02) * smooth((seconds - t) / 1.4);
  // Gentle saturation keeps the hits from poking out.
  L[i] = Math.tanh(yl * 1.4) * fade;
  R[i] = Math.tanh(yr * 1.4) * fade;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}

const gain = 0.86 / peak;
const bytes = Buffer.alloc(44 + length * 4);
bytes.write("RIFF", 0);
bytes.writeUInt32LE(36 + length * 4, 4);
bytes.write("WAVEfmt ", 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(2, 22);
bytes.writeUInt32LE(rate, 24);
bytes.writeUInt32LE(rate * 4, 28);
bytes.writeUInt16LE(4, 32);
bytes.writeUInt16LE(16, 34);
bytes.write("data", 36);
bytes.writeUInt32LE(length * 4, 40);
for (let i = 0; i < length; i++) {
  bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * gain)) * 32767), 44 + i * 4);
  bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * gain)) * 32767), 46 + i * 4);
}
const destination = fileURLToPath(new URL("../public/tutorial/score.wav", import.meta.url));
writeFileSync(destination, bytes);
console.log(`Tutorial score: ${seconds}s, A major, stereo ${rate} Hz.`);
