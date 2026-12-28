import { loadFont } from "@remotion/fonts";
import { Video } from "@remotion/media";
import React from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

// Building blocks of the vertical LateGame Arena ad: the short-form look of
// the OG-Fortnite servers' TikToks (word-by-word captions in the game's font,
// stacked 3D titles, a tilted app-icon card, emoji stickers that pop, zoom,
// flash and pixel cuts) dressed in SaturnFN's cyan.

export const FPS = 60;
export const W = 1080;
export const H = 1920;

const burbankFont = "ad/fonts/BurbankBigCondensed-Black.ttf";
const hasBurbank = typeof window !== "undefined" &&
  window.remotion_staticFiles?.some((file) => file.name === burbankFont);

export const fontReady = loadFont({
  family: "Burbank",
  url: staticFile(hasBurbank ? burbankFont : "fonts/SofiaSansCondensed.woff2"),
  weight: "900",
});

export const C = {
  cyan: "#3fd6ff",
  cyanDeep: "#1279ff",
  yellow: "#ffe14a",
  red: "#ff3b4e",
  ink: "#060b1a",
  navy: "#0a1533",
  white: "#ffffff",
};

export const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
export const outEase = Easing.bezier(0.16, 1, 0.3, 1);
export const inEase = Easing.bezier(0.7, 0, 0.84, 0);

export const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** Seconds → frames. */
export const fr = (s: number) => Math.round(s * FPS);

/** A springy 0 → 1 (with overshoot) that starts at `startFrame`. */
export const usePop = (startFrame: number, stiffness = 230, damping = 12) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - startFrame, fps, config: { stiffness, damping, mass: 0.6 } });
};

/* ------------------------------------------------------------------ text */

const stroke = (px: number, color = C.ink): React.CSSProperties => ({
  WebkitTextStroke: `${px}px ${color}`,
  paintOrder: "stroke fill",
});

/** The extruded look of the competitors' titles: a stack of hard shadows. */
const extrude = (depth: number, color: string) =>
  Array.from({ length: depth }, (_, i) => `0 ${(i + 1) * 2}px 0 ${color}`).join(", ") +
  `, 0 ${depth * 2 + 10}px 30px rgba(0,0,0,0.55)`;

export const Word: React.FC<{
  text: string;
  color?: string;
  size?: number;
  startFrame: number;
  style?: React.CSSProperties;
}> = ({ text, color = C.white, size = 112, startFrame, style }) => {
  const p = usePop(startFrame, 320, 14);
  return (
    <div
      style={{
        fontFamily: "Burbank",
        fontSize: size,
        lineHeight: 1,
        color,
        textTransform: "uppercase",
        letterSpacing: 1,
        whiteSpace: "nowrap",
        ...stroke(Math.round(size * 0.13)),
        textShadow: `0 ${size * 0.07}px 0 rgba(0,0,0,0.6), 0 ${size * 0.12}px ${size * 0.25}px rgba(0,0,0,0.45)`,
        transform: `scale(${interpolate(p, [0, 1], [0.55, 1])})`,
        opacity: interpolate(p, [0, 0.15], [0, 1], clamp),
        ...style,
      }}
    >
      {text}
    </div>
  );
};

export type Chunk = { text: string; from: number; to: number };

const BRAND = /^(LATEGAME|ARENA|SATURNFN|HYPE|CHAMPION|CHAMPIONS|SOLO|TRIO|MAC|OG|BOTS?|LIGUE)$/;
const NUMBER = /^(MAX|999|\d+|ZÉRO|NO)$/;

/** Colour of a caption word, the way the references highlight key words. */
export const wordColor = (word: string) => {
  const w = word.toUpperCase().replace(/[!?.,:;'’]+$/g, "").replace(/^['’]/, "");
  if (BRAND.test(w)) return C.cyan;
  if (NUMBER.test(w)) return C.yellow;
  return C.white;
};

/** One caption chunk at a time, near the top third, popping on each chunk. */
export const Captions: React.FC<{ chunks: Chunk[]; y?: number }> = ({ chunks, y = 560 }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const current = chunks.find((c) => t >= c.from && t < c.to);
  if (!current) return null;
  const words = current.text.split(" ");
  return (
    <AbsoluteFill style={{ alignItems: "center", pointerEvents: "none" }}>
      <div
        key={current.from}
        style={{ position: "absolute", top: y, width: W - 100, display: "flex", justifyContent: "center", gap: 26, flexWrap: "wrap" }}
      >
        {words.map((w, i) => (
          <Word key={i} text={w} color={wordColor(w)} startFrame={fr(current.from)} />
        ))}
      </div>
    </AbsoluteFill>
  );
};

/** Stacked title lines, each popping in at its own time (RETRAC'S / GAMESERVER / UPDATE! style). */
export const TitleStack: React.FC<{
  lines: { text: string; color?: string; at: number; size?: number }[];
  y: number;
  out: number;
  tilt?: number;
}> = ({ lines, y, out, tilt = -3 }) => {
  const frame = useCurrentFrame();
  const leave = interpolate(frame, [fr(out) - 7, fr(out)], [1, 0], { ...clamp, easing: inEase });
  if (frame >= fr(out)) return null;
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div
        style={{
          position: "absolute",
          top: y,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          transform: `rotate(${tilt}deg) scale(${interpolate(leave, [0, 1], [1.25, 1])})`,
          opacity: leave,
        }}
      >
        {lines.map((l, i) => (
          <TitleLine key={i} {...l} />
        ))}
      </div>
    </AbsoluteFill>
  );
};

const TitleLine: React.FC<{ text: string; color?: string; at: number; size?: number }> = ({ text, color = C.white, at, size = 210 }) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 260, 11);
  if (frame < fr(at)) return <div style={{ height: size * 0.9 }} />;
  return (
    <div
      style={{
        fontFamily: "Burbank",
        fontSize: size,
        lineHeight: 0.9,
        color,
        whiteSpace: "nowrap",
        textTransform: "uppercase",
        ...stroke(Math.round(size * 0.1), C.ink),
        textShadow: extrude(7, color === C.white ? "#1b2b52" : "#0a3f73"),
        transform: `scale(${interpolate(p, [0, 1], [0.2, 1])}) translateY(${interpolate(p, [0, 1], [60, 0])}px)`,
        opacity: interpolate(p, [0, 0.1], [0, 1], clamp),
      }}
    >
      {text}
    </div>
  );
};

/** SaturnFN's app icon as the tilted, glossy logo card the references use. */
export const LogoCard: React.FC<{ at: number; out: number; size?: number; x?: number; y?: number }> = ({
  at,
  out,
  size = 360,
  x = W / 2,
  y = 1180,
}) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 200, 10);
  if (frame < fr(at) || frame >= fr(out)) return null;
  const t = (frame - fr(at)) / FPS;
  const leave = interpolate(frame, [fr(out) - 8, fr(out)], [1, 0], clamp);
  const shine = interpolate((t * 0.9) % 1.6, [0, 1], [-1.2, 1.4], clamp);
  return (
    <div
      style={{
        position: "absolute",
        left: x - size / 2,
        top: y - size / 2,
        width: size,
        height: size,
        perspective: 900,
        opacity: leave,
      }}
    >
      <div
        style={{
          width: "100%",
          height: "100%",
          borderRadius: size * 0.22,
          overflow: "hidden",
          position: "relative",
          transform: `scale(${interpolate(p, [0, 1], [0.1, 1]) * interpolate(leave, [0, 1], [1.3, 1])}) rotateY(${-16 + Math.sin(t * 2.2) * 9}deg) rotateX(${10 + Math.cos(t * 1.7) * 5}deg) rotate(${-6 + Math.sin(t * 1.4) * 2}deg)`,
          boxShadow: `0 30px 60px rgba(0,0,0,0.55), 0 0 0 ${size * 0.025}px rgba(255,255,255,0.9), 0 0 ${size * 0.25}px ${C.cyan}88`,
        }}
      >
        <Img src={staticFile("film/saturn-logo.png")} style={{ width: "100%", height: "100%" }} />
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: `linear-gradient(115deg, transparent ${(shine * 100 - 20).toFixed(1)}%, rgba(255,255,255,0.5) ${(shine * 100).toFixed(1)}%, transparent ${(shine * 100 + 20).toFixed(1)}%)`,
          }}
        />
      </div>
    </div>
  );
};

/** An emoji (or short text) sticker that slams in with overshoot and wobbles. */
export const Sticker: React.FC<{
  emoji: string;
  at: number;
  out: number;
  x: number;
  y: number;
  size?: number;
  rotate?: number;
}> = ({ emoji, at, out, x, y, size = 260, rotate = -8 }) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 300, 9);
  if (frame < fr(at) || frame >= fr(out)) return null;
  const t = (frame - fr(at)) / FPS;
  const leave = interpolate(frame, [fr(out) - 6, fr(out)], [1, 0], clamp);
  return (
    <div
      style={{
        position: "absolute",
        left: x - size / 2,
        top: y - size / 2,
        width: size,
        height: size,
        fontSize: size * 0.82,
        lineHeight: `${size}px`,
        textAlign: "center",
        fontFamily: "'Apple Color Emoji', sans-serif",
        filter: "drop-shadow(0 18px 24px rgba(0,0,0,0.5))",
        transform: `scale(${interpolate(p, [0, 1], [2.2, 1]) * leave}) rotate(${rotate + Math.sin(t * 6) * 4}deg)`,
        opacity: interpolate(p, [0, 0.08], [0, 1], clamp) * leave,
      }}
    >
      {emoji}
    </div>
  );
};

/** A rounded label badge (FULL LOADOUT, DEDICATED SERVERS…). */
export const Badge: React.FC<{
  text: string;
  at: number;
  out: number;
  y: number;
  color?: string;
  fill?: string;
  size?: number;
  rotate?: number;
}> = ({ text, at, out, y, color = C.ink, fill = C.cyan, size = 96, rotate = -4 }) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 280, 12);
  if (frame < fr(at) || frame >= fr(out)) return null;
  const leave = interpolate(frame, [fr(out) - 6, fr(out)], [1, 0], clamp);
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div
        style={{
          position: "absolute",
          top: y,
          padding: `${size * 0.16}px ${size * 0.42}px ${size * 0.1}px`,
          borderRadius: size * 0.3,
          background: fill,
          border: `${size * 0.07}px solid ${C.ink}`,
          boxShadow: `0 ${size * 0.12}px 0 ${C.ink}, 0 ${size * 0.3}px ${size * 0.5}px rgba(0,0,0,0.45)`,
          fontFamily: "Burbank",
          fontSize: size,
          lineHeight: 1,
          color,
          whiteSpace: "nowrap",
          textTransform: "uppercase",
          transform: `rotate(${rotate}deg) scale(${interpolate(p, [0, 1], [0.3, 1]) * leave})`,
          opacity: interpolate(p, [0, 0.1], [0, 1], clamp),
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};

/* --------------------------------------------------------------- footage */

export type Focus = { x: number; y: number; zoom: number };

/**
 * A 1920×1080 clip filling the vertical frame. `from`/`to` are where the
 * camera looks (centre of the source, in source pixels) and how close; the
 * move eases over the shot like a slow punch-in.
 */
export const Clip: React.FC<{
  src: string;
  trim: number;
  duration: number;
  from: Focus;
  to?: Focus;
  rate?: number;
  blurIn?: boolean;
  filter?: string;
}> = ({ src, trim, duration, from, to = from, rate = 1, blurIn = false, filter }) => {
  const frame = useCurrentFrame();
  const k = interpolate(frame, [0, fr(duration)], [0, 1], { ...clamp, easing: Easing.bezier(0.33, 0, 0.2, 1) });
  const zoom = from.zoom + (to.zoom - from.zoom) * k;
  const cx = from.x + (to.x - from.x) * k;
  const cy = from.y + (to.y - from.y) * k;
  // Height-fill scale: the source is 1080 high, the frame 1920.
  const s = (H / 1080) * zoom;
  const left = W / 2 - cx * s;
  const top = H / 2 - cy * s;
  const blur = blurIn ? interpolate(frame, [0, 24], [26, 0], { ...clamp, easing: outEase }) : 0;
  return (
    <AbsoluteFill style={{ overflow: "hidden", background: "#000" }}>
      <div
        style={{
          position: "absolute",
          left,
          top,
          width: 1920 * s,
          height: 1080 * s,
          // A punchier grade than the raw capture, like the references' footage.
          filter: [blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : "", filter ?? "saturate(1.18) contrast(1.06)"].join(" ").trim(),
        }}
      >
        <Video
          src={staticFile(src)}
          trimBefore={fr(trim)}
          playbackRate={rate}
          muted
          objectFit="fill"
          style={{ width: "100%", height: "100%" }}
        />
      </div>
    </AbsoluteFill>
  );
};

/** A still with the same framing model as Clip. */
export const Still: React.FC<{ src: string; duration: number; from: Focus; to?: Focus; size?: [number, number]; filter?: string }> = ({
  src,
  duration,
  from,
  to = from,
  size = [1920, 1080],
  filter,
}) => {
  const frame = useCurrentFrame();
  const k = interpolate(frame, [0, fr(duration)], [0, 1], { ...clamp, easing: Easing.bezier(0.33, 0, 0.2, 1) });
  const zoom = from.zoom + (to.zoom - from.zoom) * k;
  const cx = from.x + (to.x - from.x) * k;
  const cy = from.y + (to.y - from.y) * k;
  const s = (H / size[1]) * zoom;
  return (
    <AbsoluteFill style={{ overflow: "hidden", background: "#000" }}>
      <Img
        src={staticFile(src)}
        style={{ position: "absolute", left: W / 2 - cx * s, top: H / 2 - cy * s, width: size[0] * s, height: size[1] * s, filter }}
      />
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------ transitions */

/** Entry of a shot: zoom-blur punch, white flash or whip, over its first frames. */
export const Entry: React.FC<{ kind: "zoom" | "flash" | "whip" | "cut"; children: React.ReactNode }> = ({ kind, children }) => {
  const frame = useCurrentFrame();
  const k = interpolate(frame, [0, 9], [0, 1], { ...clamp, easing: outEase });
  let transform = "";
  let filter: string | undefined;
  if (kind === "zoom") {
    transform = `scale(${interpolate(k, [0, 1], [1.35, 1])})`;
    filter = k < 1 ? `blur(${((1 - k) * 18).toFixed(1)}px)` : undefined;
  } else if (kind === "whip") {
    transform = `translateX(${interpolate(k, [0, 1], [-260, 0])}px) scale(${interpolate(k, [0, 1], [1.12, 1])})`;
    filter = k < 1 ? `blur(${((1 - k) * 22).toFixed(1)}px)` : undefined;
  }
  const flash = kind === "flash" ? interpolate(frame, [0, 10], [0.9, 0], clamp) : kind === "zoom" ? interpolate(frame, [0, 6], [0.35, 0], clamp) : 0;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform, filter }}>{children}</AbsoluteFill>
      {flash > 0 && <AbsoluteFill style={{ background: "#fff", opacity: flash }} />}
    </AbsoluteFill>
  );
};

/** Neo's white pixel-block wipe, centred on a cut at `at` seconds. */
export const PixelWipe: React.FC<{ at: number; seed?: number; color?: string }> = ({ at, seed = 1, color = "#ffffff" }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS - at;
  if (t < -0.2 || t > 0.24) return null;
  const cell = 90;
  const cols = Math.ceil(W / cell);
  const rows = Math.ceil(H / cell);
  const cells: React.ReactNode[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const h = hash(seed * 1000 + r * cols + c);
      // Cells arrive from one corner, hold across the cut, then leave.
      const diag = (c / cols + r / rows) / 2;
      const on = -0.18 + diag * 0.12 + h * 0.06;
      const off = 0.04 + diag * 0.12 + hash(h * 77) * 0.08;
      if (t < on || t > off) continue;
      cells.push(<div key={`${r}-${c}`} style={{ position: "absolute", left: c * cell, top: r * cell, width: cell + 1, height: cell + 1, background: color }} />);
    }
  return <AbsoluteFill>{cells}</AbsoluteFill>;
};

/** Small camera shake for impacts (returns a transform). */
export const shake = (frame: number, startFrame: number, strength = 18, frames = 14) => {
  const k = frame - startFrame;
  if (k < 0 || k > frames) return "";
  const f = 1 - k / frames;
  return `translate(${(hash(k * 3.1 + startFrame) - 0.5) * strength * f}px, ${(hash(k * 7.7 + startFrame) - 0.5) * strength * f}px)`;
};
