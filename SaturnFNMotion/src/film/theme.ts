import { Easing, interpolate } from "remotion";
// Side effect: registers the local Geist and Sofia Sans Condensed fonts.
import "../design";

export const FPS = 60;
export const W = 1920;
export const H = 1080;

// The launcher's own palette: Season 13 flooded the island, so the brand
// lives on a waterline. Abyss for depth, foam for light, seafoam for state,
// buoy orange for the one thing to press.
export const color = {
  abyss: "#04121a",
  deep: "#0a222b",
  lagoon: "#0f2f39",
  foam: "#e8f3f1",
  silt: "#93adb0",
  seafoam: "#7fd6c2",
  buoy: "#ff7a33",
  paper: "#eef2f1",
  ink: "#0b1517",
};

export const font = {
  text: "Geist, system-ui, sans-serif",
  display: "Sofia, 'Arial Narrow', sans-serif",
};

export const ease = {
  // Long, soft landings: most things arrive with this.
  out: Easing.bezier(0.16, 1, 0.3, 1),
  // Camera moves and morphs.
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  // Things leaving.
  in: Easing.bezier(0.7, 0, 0.84, 0),
  soft: Easing.bezier(0.33, 0, 0.2, 1),
};

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** 0 → 1 between `start` and `start + duration` seconds. */
export const prog = (
  t: number,
  start: number,
  duration: number,
  easing: (x: number) => number = ease.out,
) => interpolate(t, [start, start + duration], [0, 1], { ...clamp, easing });

export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const sec = (s: number) => Math.round(s * FPS);

/** Deterministic pseudo-random in [0, 1) for a given integer seed. */
export const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** A wave across the frame, used for every waterline. */
export const waveY = (x: number, level: number, phase: number, amp = 9) =>
  level +
  Math.sin(x / 150 + phase) * amp +
  Math.sin(x / 61 - phase * 1.7) * amp * 0.32;

/** SVG/CSS path for the region above (or below) a waterline. */
export const wavePath = (
  level: number,
  phase: number,
  side: "above" | "below",
  amp = 9,
  width = W,
  height = H,
) => {
  const steps = 64;
  let d = "";
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * (width + 40) - 20;
    const y = waveY(x, level, phase, amp);
    d += `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)} `;
  }
  const edge = side === "above" ? -400 : height + 400;
  return `${d}L${width + 20} ${edge} L-20 ${edge} Z`;
};

export const waveLine = (level: number, phase: number, amp = 9, width = W) => {
  const steps = 64;
  let d = "";
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * (width + 40) - 20;
    d += `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${waveY(x, level, phase, amp).toFixed(1)} `;
  }
  return d;
};
