import { mkdirSync, writeFileSync } from "node:fs";

// Audio for the vertical LateGame Arena ad (src/ad): a 140 BPM phonk-style
// bed (808, kick, clap, hats, pitched cowbell lead) and the one-shot effects
// the edit drops on its cuts. Everything is synthesized here: no samples.
const rate = 48000;
const tau = Math.PI * 2;
const out = new URL("../public/ad/", import.meta.url);
mkdirSync(new URL("sfx/", out), { recursive: true });

let seed = 2024;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed / 0x100000000) * 2 - 1;
};
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

const buffer = (seconds) => ({ L: new Float64Array(Math.round(seconds * rate)), R: new Float64Array(Math.round(seconds * rate)) });
const put = (buf, i, v, pan = 0) => {
  if (i < 0 || i >= buf.L.length) return;
  buf.L[i] += v * Math.sqrt((1 - pan) / 2) * Math.SQRT2;
  buf.R[i] += v * Math.sqrt((1 + pan) / 2) * Math.SQRT2;
};

// One-pole filters, enough for drums and noise.
const lowpass = (k) => {
  let y = 0;
  return (x) => (y += (x - y) * k);
};
const highpass = (k) => {
  let y = 0, px = 0;
  return (x) => {
    y = k * (y + x - px);
    px = x;
    return y;
  };
};
const bandpass = (f, q = 4) => {
  // Biquad band-pass (constant peak gain).
  const w = (tau * f) / rate, a = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = a / (1 + a), b2 = -a / (1 + a), a1 = (-2 * c) / (1 + a), a2 = (1 - a) / (1 + a);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
};

/* ------------------------------------------------------------ instruments */

const kick = (buf, t0, gain = 1) => {
  let phase = 0;
  for (let j = 0; j < rate * 0.45; j++) {
    const t = j / rate;
    const f = 45 + 120 * Math.exp(-t * 32);
    phase += (tau * f) / rate;
    const body = Math.sin(phase) * Math.exp(-t * 7.5);
    const click = random() * Math.exp(-t * 400) * 0.35;
    put(buf, Math.round(t0 * rate) + j, Math.tanh((body + click) * 1.6) * 0.55 * gain);
  }
};

const bass808 = (buf, t0, midi, dur, gain = 1, glideFrom = null) => {
  let phase = 0;
  const target = hz(midi);
  for (let j = 0; j < rate * (dur + 0.25); j++) {
    const t = j / rate;
    const f = glideFrom === null ? target : target + (hz(glideFrom) - target) * Math.exp(-t * 14);
    phase += (tau * f) / rate;
    const env = Math.min(1, t / 0.004) * (t < dur ? Math.exp(-t * 0.9) : Math.exp(-dur * 0.9) * Math.exp(-(t - dur) * 30));
    const s = Math.tanh(Math.sin(phase) * 2.4) * 0.8 + Math.sin(phase * 2) * 0.12;
    put(buf, Math.round(t0 * rate) + j, s * env * 0.42 * gain);
  }
};

const clap = (buf, t0, gain = 1) => {
  const bp = bandpass(1400, 1.2), hp = highpass(0.92);
  for (let j = 0; j < rate * 0.35; j++) {
    const t = j / rate;
    // Three quick smacks then the tail, like a hand clap.
    const smack = [0, 0.011, 0.023].reduce((s, d) => s + (t >= d ? Math.exp(-(t - d) * 160) : 0), 0);
    const env = smack * 0.6 + Math.exp(-t * 14) * 0.7;
    const tone = Math.sin(tau * 190 * t) * Math.exp(-t * 30) * 0.3;
    const s = bp(hp(random())) * 2.6 * env + tone;
    put(buf, Math.round(t0 * rate) + j, s * 0.42 * gain, 0);
  }
};

const hat = (buf, t0, gain = 1, open = false, pan = 0.15) => {
  const hp = highpass(0.6), bp = bandpass(9000, 0.8);
  const decay = open ? 9 : 55;
  for (let j = 0; j < rate * (open ? 0.4 : 0.08); j++) {
    const t = j / rate;
    const s = bp(hp(random())) * Math.exp(-t * decay);
    put(buf, Math.round(t0 * rate) + j, s * 1.1 * gain, pan);
  }
};

// The 808 cowbell: two detuned squares (≈540 / 800 Hz at C5) through a band-pass,
// pitched along the melody the way phonk leads are.
const cowbell = (buf, t0, midi, gain = 1, pan = 0) => {
  const ratio = hz(midi) / hz(72);
  const f1 = 540 * ratio, f2 = 800 * ratio;
  const bp = bandpass(f2 * 1.1, 1.6);
  for (let j = 0; j < rate * 0.5; j++) {
    const t = j / rate;
    const sq = Math.sign(Math.sin(tau * f1 * t)) + Math.sign(Math.sin(tau * f2 * t));
    const env = Math.min(1, t / 0.002) * (Math.exp(-t * 28) * 0.6 + Math.exp(-t * 6) * 0.4);
    put(buf, Math.round(t0 * rate) + j, bp(sq) * env * 0.5 * gain, pan);
  }
};

const pad = (buf, t0, dur, notes, gain = 1) => {
  const lp = lowpass(0.04);
  for (let j = 0; j < rate * (dur + 0.6); j++) {
    const t = j / rate;
    const env = Math.min(1, t / 0.25) * Math.min(1, Math.max(0, (dur + 0.6 - t) / 0.6));
    let s = 0;
    notes.forEach((m, k) => {
      const f = hz(m);
      s += (((t * f * 1.004) % 1) * 2 - 1) * 0.5 + (((t * f * 0.996) % 1) * 2 - 1) * 0.5;
      s += Math.sin(tau * f * t + k);
    });
    put(buf, Math.round(t0 * rate) + j, lp(s / notes.length) * env * 0.11 * gain, Math.sin(t * 1.3) * 0.3);
  }
};

/* ------------------------------------------------------------------- bed */

const bpm = 140;
const beat = 60 / bpm;
const bars = 15;
const bed = buffer(bars * 4 * beat + 2);

// F minor: F, Db, Eb, C — two bars each, then repeat.
const roots = [29, 29, 25, 25, 27, 27, 24, 24];
const chords = [
  [53, 56, 60],
  [49, 53, 56],
  [51, 55, 58],
  [48, 52, 55],
];
// Sixteenth-note cowbell motif per bar (null = rest), F minor pentatonic shapes.
const motif = [
  [77, null, 80, null, 84, null, 80, 77, null, 75, null, 77, 80, null, 75, null],
  [77, null, 80, null, 84, 85, 84, 80, null, 77, null, 75, 72, null, 75, null],
];

for (let bar = 0; bar < bars; bar++) {
  const b0 = bar * 4 * beat;
  const root = roots[bar % roots.length];
  const isLast = bar === bars - 1;
  // Kick pattern: 1, the "and" of 2, 3½ — a bouncing trap feel.
  for (const k of [0, 1.5, 2.75]) kick(bed, b0 + k * beat, k === 0 ? 1 : 0.85);
  // Clap on 2 and 4.
  clap(bed, b0 + beat, 1);
  clap(bed, b0 + 3 * beat, 1);
  // Hats: eighths, with a 1/32 roll at the end of every second bar.
  for (let e = 0; e < 8; e++) hat(bed, b0 + e * beat * 0.5, e % 2 ? 0.55 : 0.8);
  if (bar % 2 === 1) for (let r = 0; r < 8; r++) hat(bed, b0 + 3.5 * beat + (r * beat) / 16, 0.35 + r * 0.06, false, -0.2);
  if (bar % 4 === 3) hat(bed, b0 + 3.5 * beat, 0.5, true);
  // 808 follows the kick, gliding into each new chord.
  bass808(bed, b0, root, beat * 1.4, 1, bar % 2 === 0 && bar > 0 ? roots[(bar - 1) % roots.length] + 12 : null);
  bass808(bed, b0 + 1.5 * beat, root, beat * 1.1, 0.85);
  bass808(bed, b0 + 2.75 * beat, root + (bar % 2 ? 3 : 0), beat * 1.2, 0.85);
  // Cowbell lead.
  motif[bar % 2].forEach((m, s) => {
    if (m !== null) cowbell(bed, b0 + (s * beat) / 4, m - (bar % 8 >= 4 ? 2 : 0), s % 4 === 0 ? 1 : 0.7, s % 2 ? 0.25 : -0.25);
  });
  if (bar % 2 === 0) pad(bed, b0, 8 * beat, chords[(bar / 2) % chords.length], isLast ? 1.2 : 1);
}

/* ---------------------------------------------------------------- effects */

const whoosh = (seconds, up = true) => {
  const buf = buffer(seconds + 0.1);
  let lp = 0;
  for (let j = 0; j < rate * seconds; j++) {
    const t = j / rate, k = t / seconds;
    const f = up ? 300 + 5000 * k * k : 5000 - 4700 * Math.sqrt(k);
    const coef = Math.min(0.9, (tau * f) / rate);
    lp += (random() - lp) * coef;
    const env = Math.sin(Math.PI * Math.min(1, k)) ** 1.5;
    put(buf, j, lp * env * 1.1, (k - 0.5) * 1.2);
  }
  return buf;
};

const impact = () => {
  const buf = buffer(1.6);
  let phase = 0;
  const lp = lowpass(0.08);
  for (let j = 0; j < rate * 1.5; j++) {
    const t = j / rate;
    phase += (tau * (38 + 70 * Math.exp(-t * 18))) / rate;
    const boom = Math.sin(phase) * Math.exp(-t * 3.2);
    const crack = lp(random()) * Math.exp(-t * 9) * 1.4 + random() * Math.exp(-t * 60) * 0.5;
    put(buf, j, Math.tanh((boom * 1.2 + crack) * 1.4) * 0.6);
  }
  return buf;
};

const pop = (pitch = 1) => {
  const buf = buffer(0.2);
  let phase = 0;
  for (let j = 0; j < rate * 0.15; j++) {
    const t = j / rate;
    phase += (tau * (700 + 900 * Math.min(1, t / 0.03)) * pitch) / rate;
    put(buf, j, Math.sin(phase) * Math.exp(-t * 38) * 0.5);
  }
  return buf;
};

const ding = () => {
  const buf = buffer(1.4);
  [[1, 1], [2.01, 0.4], [3.98, 0.18], [5.4, 0.08]].forEach(([m, g]) => {
    for (let j = 0; j < rate * 1.3; j++) {
      const t = j / rate;
      put(buf, j, Math.sin(tau * 1318 * m * t) * g * Math.exp(-t * (3 + m * 1.5)) * Math.min(1, t / 0.002) * 0.32, 0.1);
    }
  });
  return buf;
};

const riser = (seconds) => {
  const buf = buffer(seconds + 0.05);
  const hp = highpass(0.95);
  for (let j = 0; j < rate * seconds; j++) {
    const t = j / rate, k = t / seconds;
    const f = 180 * 2 ** (k * 3.2);
    const saw = ((t * f) % 1) * 2 - 1 + (((t * f * 1.01) % 1) * 2 - 1);
    put(buf, j, (saw * 0.12 + hp(random()) * 0.5) * k ** 2.2 * 0.7);
  }
  return buf;
};

const glitch = () => {
  const buf = buffer(0.32);
  for (let j = 0; j < rate * 0.3; j++) {
    const t = j / rate;
    const step = Math.floor(t * 60) % 3;
    const s = step === 0 ? Math.sign(Math.sin(tau * 220 * t)) : step === 1 ? random() : Math.sign(Math.sin(tau * 1760 * t));
    put(buf, j, s * 0.18 * Math.exp(-t * 6));
  }
  return buf;
};

/* --------------------------------------------------------------- writing */

const write = (name, buf, normalize = 0) => {
  const n = buf.L.length;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(buf.L[i]), Math.abs(buf.R[i]));
  const g = normalize > 0 && peak > 0 ? normalize / peak : peak > 0.98 ? 0.98 / peak : 1;
  const data = Buffer.alloc(44 + n * 4);
  data.write("RIFF", 0); data.writeUInt32LE(36 + n * 4, 4); data.write("WAVE", 8); data.write("fmt ", 12);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(2, 22); data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 4, 28); data.writeUInt16LE(4, 32); data.writeUInt16LE(16, 34); data.write("data", 36);
  data.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    // Soft clip so the bed is loud without hard digital distortion.
    data.writeInt16LE(Math.round(Math.tanh(buf.L[i] * g) * 32767 * 0.97), 44 + i * 4);
    data.writeInt16LE(Math.round(Math.tanh(buf.R[i] * g) * 32767 * 0.97), 46 + i * 4);
  }
  writeFileSync(new URL(name, out), data);
  console.log(name, (n / rate).toFixed(2), "s");
};

write("music.wav", bed, 1.15);
write("sfx/whoosh-up.wav", whoosh(0.35, true), 0.8);
write("sfx/whoosh-down.wav", whoosh(0.45, false), 0.8);
write("sfx/impact.wav", impact(), 0.95);
write("sfx/pop.wav", pop(1), 0.7);
write("sfx/pop-high.wav", pop(1.35), 0.7);
write("sfx/ding.wav", ding(), 0.6);
write("sfx/riser.wav", riser(1.2), 0.7);
write("sfx/glitch.wav", glitch(), 0.5);
console.log(`bpm ${bpm}, beat ${beat.toFixed(4)} s`);
