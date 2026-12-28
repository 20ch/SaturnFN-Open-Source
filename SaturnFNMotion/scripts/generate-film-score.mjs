import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Original score for the 31.5 s film, synthesized here: no samples, no loops.
// 120 BPM in A major. Every hit lands on a visual event of src/film/Film.tsx.
const rate = 48000;
const seconds = 31.5;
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

// 0–4.5 The summer the island flooded.
pad(0, 4.6, A, 0.8, 0.15);
[
  [0.35, 76],
  [0.55, 73],
  [0.95, 69],
  [1.12, 71],
  [1.5, 76],
].forEach(([t, m], i) => pluck(t, m, 0.75, i % 2 ? -0.3 : 0.3, 5));
pluck(1.5, 81, 0.45, 0.1, 3);
sweep(2.0, 1.4, 0.7, true, -0.2, 0.2);
subDrop(3.35, 1.2, 0.8);
for (let i = 0; i < 16; i++) blip(2.7 + i * 0.1 + Math.abs(random()) * 0.05, 500 + Math.abs(random()) * 900, 0.5, random() * 0.8);

// 4.5–8.05 Season 13 surfaces.
splash(4.5, 1.1);
pad(4.5, 6.4, Fsm, 1, 0.45, -0.1);
pad(6.4, 8.1, D, 1, 0.5, 0.1);
"SEASON 13".split("").forEach((_, i) => pluck(5.45 + i * 0.05, [69, 71, 73, 76, 78, 81, 83, 85, 88][i], 0.35, -0.4 + i * 0.1, 9));
impact(6.25, 0.55);
for (let b = 0; b < 3; b++) kick(6.55 + b * 0.5, 0.45);
sweep(7.35, 0.7, 0.9, true);
sweep(7.98, 0.6, 0.9, false, 0.4, -0.4);

// 8.05–13 Everything you loved: the groove comes in.
const groove = (from, to, gain = 1, open = false) => {
  for (let t = from; t < to - 0.01; t += 0.5) {
    const beat = Math.round((t - from) / 0.5);
    kick(t, 0.95 * gain);
    if (beat % 2 === 1) clap(t, 0.75 * gain);
    hat(t + 0.25, 0.9 * gain, open && beat % 4 === 3);
    if (beat % 2 === 0) hat(t + 0.125, 0.35 * gain);
    const chord = progression[Math.floor((t - 8) / 2) % 4];
    if (beat % 4 === 0) bass(t, chord[0] - 12, 0.42, gain);
    if (beat % 4 === 2) bass(t + 0.25, chord[0] - 12, 0.22, gain);
    if (beat % 4 === 3) bass(t, chord[0], 0.2, gain * 0.7);
  }
};
groove(8.5, 12.0, 0.9);
pad(8.05, 10.05, A, 0.8, 0.35);
pad(10.05, 12.05, Fsm, 0.8, 0.35);
[9.25, 9.95, 10.6, 11.25].forEach((t, i) => {
  pluck(t, [76, 78, 81, 83][i], 0.7, i % 2 ? 0.35 : -0.35, 6);
  click(t, 0.6);
});
sweep(11.9, 1.05, 1.0, true);
bell(12.95, 81, 0.6, 0);

// 13–18.6 Now on your Mac.
pad(13.0, 15.6, D, 0.9, 0.6);
pad(15.6, 18.0, E, 0.9, 0.6);
[13.15, 13.32, 13.47, 13.66].forEach((t, i) => pluck(t, [69, 71, 73, 78][i], 0.65, 0, 6));
for (let t = 14.0; t < 16.0; t += 0.5) hat(t + 0.25, 0.45);
sweep(14.25, 0.9, 0.5, false, 0.2, -0.2);
blip(15.3, 900, 1, -0.5);
blip(15.48, 1200, 1, 0.5);
sweep(16.2, 1.4, 0.8, true);
click(17.6, 1.3);
bass(17.6, 45, 0.25, 0.6);
sweep(17.85, 0.7, 1.0, true, 0, 0);
impact(18.6, 0.9);

// 18.6–23.75 Bring your friends. Pick your mode.
groove(18.6, 23.0, 1, true);
pad(18.6, 20.6, A, 0.7, 0.4);
pad(20.6, 23.1, D, 0.7, 0.45);
[19.7, 19.83, 19.96].forEach((t, i) => blip(t, 700 + i * 220, 0.9, -0.3 + i * 0.3));
[21.5, 21.95, 22.4, 22.85].forEach((t, i) => {
  pluck(t, [69, 73, 76, 81][i], 0.8, 0, 6);
  click(t, 0.5);
});
sweep(22.6, 0.6, 0.8, true);
impact(23.15, 1);

// 23.15–27.65 Drop back in.
groove(23.15, 26.0, 1.1, true);
[23.15, 24.55, 25.9].forEach((t) => {
  splash(t, 0.35);
  hat(t, 1.2, true);
});
pad(23.15, 26.0, E, 0.7, 0.6);
subDrop(26.05, 1.3, 1.0);
pad(26.05, 27.6, A, 1.1, 0.7);
pluck(26.1, 81, 0.8, -0.2, 3);
pluck(26.27, 85, 0.6, 0.2, 3);
pluck(26.45, 88, 0.6, 0, 3);
sweep(27.05, 0.62, 1.1, true, 0, 0);

// 27.65–31.5 SaturnFN.
impact(27.65, 0.8);
bell(27.8, 69, 1.0, 0);
bell(27.8, 76, 0.6, 0.2);
pad(27.65, 31.0, A, 1.1, 0.55);
pluck(28.95, 81, 0.5, -0.3, 2.5);
pluck(29.5, 85, 0.4, 0.3, 2.5);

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

// Under water (3.3–4.5 s) the whole mix is muffled; surfacing opens it again.
const cutoff = (t) => {
  if (t < 3.2) return 18000;
  if (t < 4.45) return 18000 * Math.pow(500 / 18000, smooth((t - 3.2) / 1.1));
  if (t < 4.7) return 500 * Math.pow(18000 / 500, smooth((t - 4.45) / 0.25));
  return 18000;
};
let yl = 0,
  yr = 0,
  peak = 0;
for (let i = 0; i < length; i++) {
  const t = i / rate;
  const a = 1 - Math.exp((-tau * cutoff(t)) / rate);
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
const destination = fileURLToPath(new URL("../public/film/score.wav", import.meta.url));
writeFileSync(destination, bytes);
console.log(`Film score: ${seconds}s, 120 BPM, A major, stereo ${rate} Hz.`);
