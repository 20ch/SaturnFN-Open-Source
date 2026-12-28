import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Original 120 BPM electronic score. Everything, including percussion and UI
// sounds, is synthesized here; no loops, samples, or external audio services.
const rate = 48000;
const seconds = 20;
const length = rate * seconds;
const l = new Float64Array(length);
const r = new Float64Array(length);
const tau = Math.PI * 2;
let seed = 2020;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed / 0x100000000) * 2 - 1;
};
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const smooth = (x) => {
  const y = Math.max(0, Math.min(1, x));
  return y * y * (3 - 2 * y);
};
const add = (index, value, pan = 0) => {
  if (index < 0 || index >= length) return;
  l[index] += value * Math.sqrt((1 - pan) / 2);
  r[index] += value * Math.sqrt((1 + pan) / 2);
};

const chords = [
  [48, 55, 58, 62, 67],
  [44, 51, 55, 58, 63],
  [51, 58, 62, 65, 67],
  [46, 53, 60, 62, 65],
];
for (let bar = 0; bar < 5; bar++) {
  const chord = chords[bar % 4];
  const start = bar * 4;
  for (let j = 0; j < rate * 4.8; j++) {
    const t = j / rate;
    const env = smooth(t / 0.35) * smooth((4.8 - t) / 0.9) * 0.014;
    const index = Math.round(start * rate) + j;
    if (index >= length) break;
    for (let k = 0; k < chord.length; k++) {
      const freq = hz(chord[k]);
      add(
        index,
        ((Math.sin(tau * freq * t + Math.sin(t * 0.6 + k) * 0.15) +
          Math.sin(tau * freq * 1.0017 * t) * 0.3) *
          env) /
          (1 + k * 0.2),
        (k - 2) * 0.22,
      );
    }
  }
}

const kick = (at, gain = 1) => {
  for (let j = 0; j < rate * 0.42; j++) {
    const t = j / rate;
    const s = Math.sin(
      tau * (47 * t + 64 * 0.035 * (1 - Math.exp(-t / 0.035))),
    );
    add(
      Math.round(at * rate) + j,
      (s * Math.exp(-t * 12) * 0.24 + random() * Math.exp(-t * 220) * 0.035) *
        gain *
        smooth(t / 0.002),
    );
  }
};
const hat = (at, gain = 1, open = false) => {
  let low = 0;
  for (let j = 0; j < rate * (open ? 0.22 : 0.075); j++) {
    const t = j / rate;
    const n = random();
    low += (n - low) * 0.17;
    add(
      Math.round(at * rate) + j,
      (n - low) *
        Math.exp(-t * (open ? 23 : 75)) *
        0.031 *
        gain *
        smooth(t / 0.001),
      0.34,
    );
  }
};
const clap = (at, gain = 1) => {
  let low = 0;
  for (let j = 0; j < rate * 0.17; j++) {
    const t = j / rate;
    const n = random();
    low += (n - low) * 0.1;
    const env =
      Math.exp(-t * 30) +
      (t > 0.012 ? Math.exp(-(t - 0.012) * 65) * 0.6 : 0) +
      (t > 0.025 ? Math.exp(-(t - 0.025) * 65) * 0.4 : 0);
    add(
      Math.round(at * rate) + j,
      (n - low) * env * 0.046 * gain * smooth(t / 0.001),
      -0.16,
    );
  }
};
const bass = (at, midi, gain = 1, duration = 0.33) => {
  const freq = hz(midi);
  for (let j = 0; j < rate * duration; j++) {
    const t = j / rate;
    const env =
      smooth(t / 0.008) * smooth((duration - t) / 0.06) * Math.exp(-t * 4);
    const s =
      Math.sin(tau * freq * t) +
      Math.sin(tau * freq * 2 * t) * 0.22 +
      Math.sin(tau * freq * 3 * t) * 0.08;
    add(Math.round(at * rate) + j, s * env * 0.085 * gain);
  }
};
const pluck = (at, midi, gain = 1, pan = 0) => {
  const freq = hz(midi);
  for (let j = 0; j < rate * 1.15; j++) {
    const t = j / rate;
    const env = smooth(t / 0.004) * Math.exp(-t * 8);
    const s =
      (Math.sin(
        tau * freq * t +
          Math.sin(tau * freq * 2 * t) * 0.42 * Math.exp(-t * 12),
      ) +
        Math.sin(tau * freq * 1.001 * t) * 0.25) *
      env *
      0.038 *
      gain;
    const index = Math.round(at * rate) + j;
    add(index, s, pan);
    add(index + Math.round(rate * 0.375), s * 0.27, -pan);
    add(index + Math.round(rate * 0.75), s * 0.11, pan);
  }
};

// Syncopated, light percussion and a short bass, with space for the typography.
for (let beat = 0; beat < 40; beat++) {
  const at = beat * 0.5;
  const restrained = at < 1.5 || (at >= 8 && at < 9.5) ? 0.5 : 1;
  if (at < 18.1) {
    if (beat % 2 === 0) kick(at, 0.85 * restrained);
    else clap(at, 0.66 * restrained);
    hat(at + 0.25, (beat % 2 ? 0.65 : 0.9) * restrained, beat % 8 === 7);
    if (beat % 4 === 3) hat(at + 0.125, 0.35 * restrained);
    const root = [36, 32, 39, 34][Math.floor(beat / 8) % 4];
    if ([0, 2, 3, 6].includes(beat % 8))
      bass(
        at + (beat % 8 === 3 ? 0.25 : 0),
        root + (beat % 8 === 6 ? 12 : 0),
        restrained,
      );
  }
  if (beat % 2 === 0 && at < 18) {
    const notes = chords[Math.floor(beat / 8) % 4];
    pluck(
      at + 0.25,
      notes[(beat / 2) % notes.length] + 24,
      0.48,
      beat % 4 ? -0.35 : 0.35,
    );
  }
}

const sweep = (at, duration, gain) => {
  let low = 0;
  for (let j = 0; j < rate * duration; j++) {
    const t = j / rate,
      x = t / duration;
    const n = random();
    low += (n - low) * (0.02 + x * 0.22);
    const env = Math.sin(Math.PI * x) ** 2;
    add(
      Math.round(at * rate) + j,
      (low * 0.15 + Math.sin(tau * (180 * t + 800 * t * t)) * 0.009) *
        env *
        gain,
      x * 1.1 - 0.55,
    );
  }
};
for (const [at, duration, gain] of [
  [1.4, 0.45, 0.75],
  [3.35, 0.65, 1.3],
  [6.22, 0.8, 0.95],
  [7.44, 0.55, 0.75],
  [10.2, 0.7, 1],
  [10.88, 0.6, 0.65],
  [12.03, 0.55, 0.65],
  [14.22, 0.64, 0.8],
  [15.5, 0.5, 1.25],
  [17.12, 0.55, 0.75],
])
  sweep(at, duration, gain);

// Search typing, Play, the selected mode, party-ready and final brand chord.
for (let i = 0; i < 11; i++) hat(1.97 + i * 0.045, 0.19);
pluck(3.08, 79, 0.65, 0.12);
pluck(10.66, 79, 0.6, 0.12);
pluck(14.17, 75, 0.65, -0.1);
pluck(15.12, 79, 0.55, 0.1);
pluck(15.3, 82, 0.45, -0.1);
kick(15.63, 0.55);
pluck(17.45, 72, 0.85, -0.3);
pluck(17.53, 79, 0.6, 0.3);
pluck(17.66, 82, 0.55, -0.1);
pluck(18.05, 84, 0.45, 0.25);

let peak = 0;
for (let i = 0; i < length; i++) {
  const t = i / rate;
  const fade = smooth(t / 0.025) * smooth((seconds - t) / 0.85);
  l[i] *= fade;
  r[i] *= fade;
  peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
}
const gain = 0.8 / peak;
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
  bytes.writeInt16LE(Math.round(l[i] * gain * 32767), 44 + i * 4);
  bytes.writeInt16LE(Math.round(r[i] * gain * 32767), 46 + i * 4);
}
const destination = fileURLToPath(
  new URL("../public/saturn-campaign.wav", import.meta.url),
);
writeFileSync(destination, bytes);
console.log(
  `Campaign score: ${seconds}s, 120 BPM, stereo ${rate}Hz, -1.94 dBFS peak.`,
);
