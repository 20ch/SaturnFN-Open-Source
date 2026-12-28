import React, {
  CSSProperties,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AbsoluteFill,
  continueRender,
  delayRender,
  Img,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { fontsReady } from "../design";
import { color, ease, font, FPS, H, hash, lerp, prog, W } from "./theme";

export const useTime = () => useCurrentFrame() / FPS;

/* ------------------------------------------------------------------ */
/* Measuring                                                           */
/* ------------------------------------------------------------------ */

type Measured = { text: string; style: CSSProperties };

/**
 * Layout widths of text runs, in composition pixels, measured once the local
 * fonts are ready. The Studio scales its canvas, so widths are divided by the
 * scale of a 1000 px reference box.
 */
export const useTextWidths = (items: Measured[]) => {
  const probe = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const [handle] = useState(() => delayRender("Measuring kinetic type"));
  const done = useRef(false);
  const key = JSON.stringify(
    items.map((i) => [
      i.text,
      i.style.fontFamily,
      i.style.fontSize,
      i.style.fontWeight,
      i.style.letterSpacing,
    ]),
  );
  // Every face this text uses is loaded before measuring, or the fallback's
  // widths would be kept and the words would overlap once Geist arrives.
  const faces = [
    ...new Set(
      items.map(
        (i) =>
          `${i.style.fontWeight ?? 400} ${typeof i.style.fontSize === "number" ? i.style.fontSize : 100}px ${String(i.style.fontFamily ?? "Geist").split(",")[0]}`,
      ),
    ),
  ].join("|");
  useLayoutEffect(() => {
    let live = true;
    // fontsReady first: a face joins document.fonts only once loaded, so
    // document.fonts.load alone can resolve on the fallback font.
    fontsReady
      .then(() =>
        Promise.all(faces.split("|").map((f) => document.fonts.load(f))),
      )
      .catch(() => undefined)
      .then(() => document.fonts.ready)
      .then(() => {
        const node = probe.current;
        if (!live || !node) return;
        const ref = node.firstElementChild as HTMLElement;
        const scale = ref.getBoundingClientRect().width / 1000 || 1;
        const spans = Array.from(node.children).slice(1) as HTMLElement[];
        setWidths(spans.map((s) => s.getBoundingClientRect().width / scale));
        if (!done.current) {
          done.current = true;
          continueRender(handle);
        }
      });
    return () => {
      live = false;
    };
  }, [key, faces, handle]);
  const element = (
    <div
      ref={probe}
      aria-hidden
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        visibility: "hidden",
        pointerEvents: "none",
        whiteSpace: "pre",
      }}
    >
      <div style={{ width: 1000, height: 1 }} />
      {items.map((item, i) => (
        <span
          key={i}
          style={{
            ...item.style,
            display: "inline-block",
            position: "absolute",
          }}
        >
          {item.text}
        </span>
      ))}
    </div>
  );
  return [widths, element] as const;
};

/* ------------------------------------------------------------------ */
/* Kinetic type                                                        */
/* ------------------------------------------------------------------ */

export type KWord = {
  text: string;
  /** Seconds, relative to the sequence. */
  at: number;
  color?: string;
  weight?: number;
  /** CSS gradient painted into the glyphs. */
  gradient?: string;
};

/**
 * One line of type that writes itself word by word: each word focuses in from
 * a blur while the line glides to stay centred, the way Apple builds a sentence.
 */
export const KineticLine: React.FC<{
  words: KWord[];
  size: number;
  y: number;
  x?: number;
  color: string;
  weight?: number;
  tracking?: number;
  appear?: number;
  exitAt?: number;
  exitDuration?: number;
  fontFamily?: string;
  shadow?: string;
  /** Extra slow drift to the left, px per second, so the line never sits still. */
  drift?: number;
}> = ({
  words,
  size,
  y,
  x = W / 2,
  color: ink,
  weight = 600,
  tracking = -0.035,
  appear = 0.62,
  exitAt,
  exitDuration = 0.5,
  fontFamily = font.text,
  shadow,
  drift = 0,
}) => {
  const t = useTime();
  const styles = words.map(
    (w): CSSProperties => ({
      fontFamily,
      fontSize: size,
      fontWeight: w.weight ?? weight,
      letterSpacing: `${tracking}em`,
      lineHeight: 1,
    }),
  );
  const [widths, probe] = useTextWidths(
    words.map((w, i) => ({ text: w.text, style: styles[i] })),
  );
  const gap = size * 0.25;
  const lefts: number[] = [];
  let cursor = 0;
  (widths ?? words.map(() => 0)).forEach((w, i) => {
    lefts.push(cursor);
    cursor += w + (i < words.length - 1 ? gap : 0);
  });
  // The visible width grows as words land; the line re-centres on it.
  const visible = (widths ?? []).reduce(
    (sum, w, i) =>
      sum +
      prog(t, words[i].at, appear * 1.15, ease.inOut) * (w + (i ? gap : 0)),
    0,
  );
  const offset = -visible / 2 - drift * t;
  return (
    <>
      {probe}
      <div
        style={{
          position: "absolute",
          left: x,
          top: y - size * 0.5,
          transform: `translateX(${offset}px)`,
          height: size,
        }}
      >
        {words.map((w, i) => {
          const a = prog(t, w.at, appear, ease.out);
          const e =
            exitAt === undefined
              ? 0
              : prog(t, exitAt + i * 0.035, exitDuration, ease.in);
          const opacity = Math.min(1, a * 1.5) * (1 - e);
          if (opacity <= 0.001) return null;
          const blur = (1 - a) * size * 0.14 + e * size * 0.16;
          const dy = (1 - a) * 0.3 * size - e * 0.18 * size;
          const glyphs: CSSProperties = w.gradient
            ? {
                backgroundImage: w.gradient,
                WebkitBackgroundClip: "text",
                backgroundClip: "text",
                color: "transparent",
              }
            : { color: w.color ?? ink };
          return (
            <span
              key={i}
              style={{
                ...styles[i],
                ...glyphs,
                position: "absolute",
                left: lefts[i],
                top: 0,
                whiteSpace: "pre",
                opacity,
                filter: blur > 0.2 ? `blur(${blur.toFixed(2)}px)` : undefined,
                transform: `translateY(${dy.toFixed(2)}px)`,
                textShadow: shadow,
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Rolling pill                                                        */
/* ------------------------------------------------------------------ */

/**
 * A capsule whose word rolls to the next one, the capsule resizing to fit.
 * `morph` grows it into a full-frame panel of `morphColor`.
 */
export const RollingPill: React.FC<{
  items: { text: string; at: number }[];
  y: number;
  x?: number;
  size: number;
  height: number;
  padX: number;
  textColor: string;
  background: string;
  border?: string;
  backdrop?: string;
  shadow?: string;
  weight?: number;
  exitAt?: number;
  morph?: number;
  morphColor?: string;
}> = ({
  items,
  y,
  x = W / 2,
  size,
  height,
  padX,
  textColor,
  background,
  border,
  backdrop,
  shadow,
  weight = 600,
  exitAt,
  morph = 0,
  morphColor,
}) => {
  const t = useTime();
  const style: CSSProperties = {
    fontFamily: font.text,
    fontSize: size,
    fontWeight: weight,
    letterSpacing: "-0.03em",
    lineHeight: 1,
  };
  const [widths, probe] = useTextWidths(
    items.map((i) => ({ text: i.text, style })),
  );
  let index = 0;
  items.forEach((item, i) => {
    if (t >= item.at) index = i;
  });
  const roll = prog(t, items[index].at, 0.55, ease.inOut);
  const ws = widths ?? items.map(() => 0);
  const textWidth = index === 0 ? ws[0] : lerp(ws[index - 1], ws[index], roll);
  const intro = prog(t, items[0].at - 0.15, 0.6, ease.out);
  const exit = exitAt === undefined ? 0 : prog(t, exitAt, 0.45, ease.in);
  if (intro <= 0) return probe;

  const pillW = textWidth + padX * 2;
  const w = lerp(pillW, W + 8, morph);
  const h = lerp(height, H + 8, morph);
  const cx = lerp(x, W / 2, morph);
  const cy = lerp(y, H / 2, morph);
  const radius = lerp(height / 2, 0, Math.min(1, morph * 1.25));
  const textFade = 1 - Math.min(1, morph * 3);

  const word = (i: number, k: number, incoming: boolean) => {
    const d = incoming ? 1 - k : k;
    return (
      <div
        key={`${i}-${incoming}`}
        style={{
          ...style,
          position: "absolute",
          left: 0,
          right: 0,
          top: (h - size) / 2,
          textAlign: "center",
          whiteSpace: "pre",
          color: textColor,
          opacity: (incoming ? k : 1 - k) * textFade,
          filter: d > 0.01 ? `blur(${(d * 12).toFixed(2)}px)` : undefined,
          transform: `translateY(${((incoming ? 1 : -1) * d * size * 0.95).toFixed(2)}px)`,
        }}
      >
        {items[i].text}
      </div>
    );
  };

  return (
    <>
      {probe}
      <div
        style={{
          position: "absolute",
          left: cx - w / 2,
          top: cy - h / 2,
          width: w,
          height: h,
          borderRadius: radius,
          overflow: "hidden",
          background,
          border: morph > 0.5 ? undefined : border,
          boxShadow: shadow,
          backdropFilter: backdrop,
          WebkitBackdropFilter: backdrop,
          opacity: intro * (1 - exit),
          filter:
            intro < 1 || exit > 0
              ? `blur(${((1 - intro) * 14 + exit * 16).toFixed(2)}px)`
              : undefined,
          transform: `scale(${lerp(0.86, 1, intro) * lerp(1, 1.06, exit)})`,
        }}
      >
        {morphColor && morph > 0 ? (
          <AbsoluteFill
            style={{
              background: morphColor,
              opacity: Math.min(1, morph * 1.6),
            }}
          />
        ) : null}
        {index > 0 && roll < 1 ? word(index - 1, roll, false) : null}
        {word(index, index === 0 ? Math.min(1, intro * 1.4) : roll, true)}
      </div>
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Surfaces, light and texture                                         */
/* ------------------------------------------------------------------ */

/**
 * Film grain, moved every frame so it reads as texture, not a pattern. Tiles
 * are <Img> elements so the renderer waits for them (a CSS background image
 * would not be awaited).
 */
export const Grain: React.FC<{
  opacity?: number;
  blend?: CSSProperties["mixBlendMode"];
}> = ({ opacity = 0.07, blend = "overlay" }) => {
  const frame = useCurrentFrame();
  const tile = 512;
  const dx = -Math.floor(hash(frame) * tile);
  const dy = -Math.floor(hash(frame + 91) * tile);
  return (
    <AbsoluteFill
      style={{
        opacity,
        mixBlendMode: blend,
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: dx,
          top: dy,
          width: tile * 5,
          display: "flex",
          flexWrap: "wrap",
        }}
      >
        {Array.from({ length: 5 * 4 }, (_, i) => (
          <Img
            key={i}
            src={staticFile("film/grain.png")}
            style={{ width: tile, height: tile, display: "block" }}
          />
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const Vignette: React.FC<{ strength?: number; tint?: string }> = ({
  strength = 0.55,
  tint = "4,18,26",
}) => (
  <AbsoluteFill
    style={{
      background: `radial-gradient(ellipse 75% 70% at 50% 50%, rgba(${tint},0) 55%, rgba(${tint},${strength}) 100%)`,
      pointerEvents: "none",
    }}
  />
);

/** Deep water: slow currents of seafoam and cold blue light over the abyss. */
export const AbyssField: React.FC<{ glow?: number; hue?: "sea" | "night" }> = ({
  glow = 1,
  hue = "sea",
}) => {
  const t = useTime();
  const a = (s: number, amp: number, o = 0) => Math.sin(t * s + o) * amp;
  const g1 = hue === "sea" ? "127,214,194" : "110,150,255";
  const g2 = hue === "sea" ? "18,96,108" : "40,60,140";
  return (
    <AbsoluteFill
      style={{
        background: [
          `radial-gradient(circle 760px at ${1380 + a(0.21, 140)}px ${300 + a(0.17, 90, 1)}px, rgba(${g1},${0.16 * glow}), rgba(${g1},0) 70%)`,
          `radial-gradient(circle 980px at ${460 + a(0.15, 160, 2)}px ${820 + a(0.19, 80)}px, rgba(${g2},${0.42 * glow}), rgba(${g2},0) 72%)`,
          `radial-gradient(circle 700px at ${980 + a(0.11, 220, 4)}px ${560 + a(0.23, 120, 3)}px, rgba(30,70,120,${0.22 * glow}), rgba(30,70,120,0) 70%)`,
          color.abyss,
        ].join(","),
      }}
    />
  );
};

/** Soft light shafts seen from under the surface. */
export const LightRays: React.FC<{ opacity?: number }> = ({ opacity = 1 }) => {
  const t = useTime();
  return (
    <AbsoluteFill
      style={{ overflow: "hidden", mixBlendMode: "screen", opacity }}
    >
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const x = 180 + i * 300 + Math.sin(t * 0.35 + i * 1.7) * 60;
        const w = 70 + hash(i + 3) * 140;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x,
              top: -300,
              width: w,
              height: 1700,
              transform: `rotate(${18 + Math.sin(t * 0.2 + i) * 3}deg)`,
              transformOrigin: "50% 0",
              background:
                "linear-gradient(180deg, rgba(190,255,240,0.20), rgba(190,255,240,0.05) 45%, rgba(190,255,240,0) 75%)",
              filter: "blur(22px)",
              opacity: 0.45 + 0.35 * Math.sin(t * 0.8 + i * 2.1),
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

/** Bubbles rising, used once the frame is under water. */
export const Bubbles: React.FC<{
  count?: number;
  opacity?: number;
  seed?: number;
}> = ({ count = 34, opacity = 1, seed = 0 }) => {
  const t = useTime();
  return (
    <AbsoluteFill style={{ opacity, pointerEvents: "none" }}>
      {Array.from({ length: count }, (_, i) => {
        const r = 2.5 + hash(i + seed) * 9;
        const speed = 140 + hash(i * 3 + seed) * 260;
        const start = hash(i * 7 + seed) * 1.6;
        const life = t - start;
        if (life < 0) return null;
        const yy = H + 40 - life * speed;
        if (yy < -40) return null;
        const xx = hash(i * 13 + seed) * W + Math.sin(life * 3 + i) * 12;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: xx,
              top: yy,
              width: r * 2,
              height: r * 2,
              borderRadius: "50%",
              border: "1.5px solid rgba(220,255,248,0.55)",
              background:
                "radial-gradient(circle at 35% 30%, rgba(255,255,255,0.7), rgba(255,255,255,0.05) 45%, rgba(255,255,255,0) 70%)",
              opacity: Math.min(1, life * 3),
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

/**
 * Directional motion blur. The wrapper never changes shape, so children are
 * not remounted when the blur switches off.
 */
export const DirBlur: React.FC<{
  x?: number;
  y?: number;
  children: React.ReactNode;
  style?: CSSProperties;
}> = ({ x = 0, y = 0, children, style }) => {
  const id = "db" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const on = x > 0.25 || y > 0.25;
  return (
    <AbsoluteFill style={{ ...style, filter: on ? `url(#${id})` : undefined }}>
      <svg width="0" height="0" style={{ position: "absolute" }}>
        <filter
          id={id}
          x="-10%"
          y="-10%"
          width="120%"
          height="120%"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation={`${x.toFixed(2)} ${y.toFixed(2)}`} />
        </filter>
      </svg>
      {children}
    </AbsoluteFill>
  );
};

/** Under-water refraction: a slowly swimming displacement. */
export const RippleFilter: React.FC<{
  id: string;
  scale?: number;
  seed?: number;
}> = ({ id, scale = 16, seed = 3 }) => {
  const t = useTime();
  return (
    <svg width="0" height="0" style={{ position: "absolute" }}>
      <filter id={id} x="-5%" y="-20%" width="110%" height="140%">
        <feTurbulence
          type="fractalNoise"
          baseFrequency={`${(0.0055 + Math.sin(t * 1.3) * 0.0008).toFixed(5)} ${(0.032 + Math.sin(t * 2.1) * 0.004).toFixed(5)}`}
          numOctaves={2}
          seed={seed}
          result="noise"
        />
        <feDisplacementMap
          in="SourceGraphic"
          in2="noise"
          scale={scale}
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </svg>
  );
};

/** A zoom blur made of a few scaled ghosts; only worth it for short punches. */
export const ZoomBlur: React.FC<{
  amount: number;
  originX?: number;
  originY?: number;
  children: React.ReactNode;
}> = ({ amount, originX = W / 2, originY = H / 2, children }) => {
  const ghosts = amount > 0.004 ? 4 : 0;
  return (
    <AbsoluteFill>
      <AbsoluteFill>{children}</AbsoluteFill>
      {Array.from({ length: ghosts }, (_, i) => (
        <AbsoluteFill
          key={i}
          style={{
            transform: `scale(${1 + amount * (i + 1)})`,
            transformOrigin: `${originX}px ${originY}px`,
            opacity: 0.32 / (i + 1),
          }}
        >
          {children}
        </AbsoluteFill>
      ))}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* Pointer                                                             */
/* ------------------------------------------------------------------ */

export const Cursor: React.FC<{
  x: number;
  y: number;
  scale?: number;
  opacity?: number;
}> = ({ x, y, scale = 1, opacity = 1 }) => (
  <svg
    width="58"
    height="80"
    viewBox="-4 -4 38 52"
    style={{
      position: "absolute",
      left: x - 6,
      top: y - 6,
      transform: `scale(${scale})`,
      transformOrigin: "6px 6px",
      opacity,
      filter: "drop-shadow(0 6px 10px rgba(0,0,0,0.28))",
      overflow: "visible",
    }}
  >
    <path
      d="M0 0 L0 36 L8.6 28 L14.2 41.5 L20.4 39 L14.8 25.8 L26.5 25.8 Z"
      fill="#fff"
      stroke="#0b1517"
      strokeWidth="2.2"
      strokeLinejoin="round"
    />
  </svg>
);

/* ------------------------------------------------------------------ */
/* Waterline                                                           */
/* ------------------------------------------------------------------ */

/** The seafoam line drawn on a wave, with a faint highlight under it. */
export const WaveStroke: React.FC<{
  d: string;
  opacity?: number;
  width?: number;
  glow?: boolean;
}> = ({ d, opacity = 1, width = 2.4, glow = true }) => (
  <svg
    width={W}
    height={H}
    style={{
      position: "absolute",
      left: 0,
      top: 0,
      overflow: "visible",
      opacity,
    }}
  >
    {glow ? (
      <path
        d={d}
        fill="none"
        stroke="rgba(190,255,240,0.55)"
        strokeWidth={width * 5}
        style={{ filter: "blur(9px)" }}
      />
    ) : null}
    <path
      d={d}
      fill="none"
      stroke={color.seafoam}
      strokeWidth={width}
      strokeOpacity={0.9}
    />
  </svg>
);

export { lerp };
