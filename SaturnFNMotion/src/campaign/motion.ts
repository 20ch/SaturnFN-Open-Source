import { Easing, interpolate, spring } from "remotion";

export const limit = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
} as const;
export const silk = Easing.bezier(0.16, 1, 0.3, 1);
export const travel = Easing.bezier(0.76, 0, 0.24, 1);
export const p = (frame: number, fps: number, start: number, end: number) =>
  interpolate(frame, [start * fps, end * fps], [0, 1], {
    ...limit,
    easing: silk,
  });
export const move = (frame: number, fps: number, start: number, end: number) =>
  interpolate(frame, [start * fps, end * fps], [0, 1], {
    ...limit,
    easing: travel,
  });
export const pop = (frame: number, fps: number, start: number) =>
  spring({
    frame: frame - start * fps,
    fps,
    config: { damping: 20, stiffness: 150, mass: 0.8 },
  });
export const between = (
  frame: number,
  fps: number,
  start: number,
  end: number,
  fade = 0.18,
) => p(frame, fps, start, start + fade) * (1 - p(frame, fps, end, end + fade));
export const mix = (a: number, b: number, value: number) => a + (b - a) * value;
