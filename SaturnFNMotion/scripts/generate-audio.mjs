import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// A restrained keynote-style identity: warm Cadd9, soft ticks, airy transitions.
// Run `npm run audio` to regenerate the whole sound identity from this source.
const rate = 48000;
const seconds = 10;
const length = rate * seconds;
const left = new Float64Array(length);
const right = new Float64Array(length);
const tau = Math.PI * 2;
let seed = 313;
const noise = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed / 0x100000000) * 2 - 1;
};
const smooth = (x) =>
  Math.max(0, Math.min(1, x)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, x)));

for (let i = 0; i < length; i++) {
  const t = i / rate;
  const env = smooth(t / 1.1) * smooth((seconds - t) / 1.4);
  const duck = 0.91 + 0.09 * Math.sin(tau * t * 0.625);
  let l = 0;
  let r = 0;
  // Open major voicing with an added ninth, kept below the transition details.
  for (const [k, hz] of [
    130.8128, 196, 261.6256, 293.6648, 329.6276,
  ].entries()) {
    const weight = 0.023 / (1 + k * 0.32);
    l += Math.sin(tau * hz * t + Math.sin(t * 0.4 + k) * 0.4) * weight;
    r +=
      Math.sin(tau * hz * 1.0013 * t + Math.sin(t * 0.38 + k) * 0.4) * weight;
  }
  left[i] += l * env * duck;
  right[i] += r * env * duck;
}

const impact = (at, strength = 1) => {
  for (let j = 0; j < rate * 0.9; j++) {
    const t = j / rate;
    const index = Math.round(at * rate) + j;
    if (index >= length) break;
    const bass =
      Math.sin(tau * (48 * t + 38 * 0.055 * (1 - Math.exp(-t / 0.055)))) *
      Math.exp(-t * 7) *
      0.26;
    const tick = noise() * Math.exp(-t * 95) * 0.11;
    const s = (bass + tick) * strength * Math.min(1, t / 0.003);
    left[index] += s;
    right[index] += s;
  }
};

const sweep = (at, duration, strength) => {
  let low = 0;
  for (let j = 0; j < rate * duration; j++) {
    const t = j / rate;
    const x = t / duration;
    const index = Math.round(at * rate) + j;
    if (index >= length) break;
    const n = noise();
    low += (n - low) * (0.025 + x * 0.17);
    const envelope = Math.sin(Math.PI * x) ** 3;
    const s =
      (low * 0.65 + Math.sin(tau * (250 * t + 900 * t * t)) * 0.018) *
      envelope *
      strength;
    left[index] += s * (1 - x * 0.5);
    right[index] += s * (0.5 + x * 0.5);
  }
};

const chime = (at, hz, strength = 1) => {
  for (let j = 0; j < rate * 1.25; j++) {
    const t = j / rate;
    const index = Math.round(at * rate) + j;
    if (index >= length) break;
    const s =
      (Math.sin(tau * hz * t) + Math.sin(tau * hz * 2 * t) * 0.18) *
      Math.exp(-t * 5.2) *
      Math.min(1, t / 0.012) *
      0.043 *
      strength;
    left[index] += s;
    right[index] += s * 0.85;
    const echo = index + Math.round(0.235 * rate);
    if (echo < length) {
      right[echo] += s * 0.28;
      left[echo] += s * 0.13;
    }
  }
};

// Question entrances, then answer landings: 0 / 1.46 / 3.3 / 4.38 / 6.3 / 7.3.
chime(0.08, 523.2511, 0.32);
sweep(1.22, 0.45, 0.3);
impact(1.49, 0.25);
chime(1.62, 659.2551, 0.65);
chime(1.82, 783.9909, 0.35);
sweep(3.11, 0.33, 0.2);
chime(3.38, 587.3295, 0.3);
sweep(4.18, 0.43, 0.28);
impact(4.43, 0.23);
chime(4.61, 783.9909, 0.55);
chime(4.83, 1046.5023, 0.3);
sweep(6.1, 0.32, 0.18);
chime(6.39, 659.2551, 0.3);
sweep(7.11, 0.48, 0.32);
impact(7.4, 0.28);
chime(7.56, 523.2511, 0.65);
chime(7.73, 659.2551, 0.55);
chime(7.91, 783.9909, 0.45);
chime(8.22, 1046.5023, 0.3);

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
let peak = 0;
for (let i = 0; i < length; i++) {
  const fade = smooth((seconds - i / rate) / 0.35);
  const l = Math.tanh(left[i] * 1.8) * fade;
  const r = Math.tanh(right[i] * 1.8) * fade;
  peak = Math.max(peak, Math.abs(l), Math.abs(r));
  bytes.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
  bytes.writeInt16LE(Math.round(r * 32767), 46 + i * 4);
}
const destination = fileURLToPath(
  new URL("../public/saturn-soundtrack.wav", import.meta.url),
);
mkdirSync(fileURLToPath(new URL("../public/", import.meta.url)), {
  recursive: true,
});
writeFileSync(destination, bytes);
console.log(
  `Synthèse terminée : ${seconds}s, stéréo ${rate}Hz, crête ${Math.round(20 * Math.log10(peak) * 10) / 10} dBFS.`,
);
