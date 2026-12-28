import React, { CSSProperties } from "react";
import { AbsoluteFill } from "remotion";
import { useTime } from "../film/primitives";
import { color, ease, font, hash, lerp, prog } from "../film/theme";
import type { Caption } from "./copy";
import script from "./script.json";

export type SceneId = keyof typeof script.scenes;
export const SCENES = script.scenes as Record<SceneId, [number, number]>;
export const OVERLAP = script.overlap;
export const mono = "'SF Mono', Menlo, Monaco, monospace";

/* ------------------------------------------------------------------ */
/* Typing                                                              */
/* ------------------------------------------------------------------ */

/**
 * When each character of a typed string lands, relative to its scene. The
 * score script repeats this formula to put a key click on every character.
 */
export const keyTimes = (id: string) => {
  const index = script.typing.findIndex((x) => x.id === id);
  const entry = script.typing[index];
  const chars = Array.from(entry.text);
  const times: number[] = [];
  let c = entry.at;
  chars.forEach((_, i) => {
    times.push(c);
    c += (1 / script.cps) * (0.55 + 0.9 * hash(i * 7 + index * 31));
  });
  return { entry, chars, times, enter: times[times.length - 1] + 0.28 };
};

export const useTyped = (id: string) => {
  const t = useTime();
  const { entry, chars, times, enter } = keyTimes(id);
  const n = times.filter((x) => x <= t).length;
  return {
    text: chars.slice(0, n).join(""),
    at: entry.at,
    typing: n > 0 && n < chars.length,
    done: n === chars.length,
    last: times[times.length - 1],
    enter,
  };
};

export const Caret: React.FC<{ solid: boolean; h?: number; c?: string }> = ({
  solid,
  h = 28,
  c = color.seafoam,
}) => {
  const t = useTime();
  const on = solid || Math.floor(t * 1.9) % 2 === 0;
  return (
    <span
      style={{
        display: "inline-block",
        width: Math.round(h * 0.5),
        height: h,
        marginLeft: 2,
        verticalAlign: "middle",
        background: c,
        opacity: on ? 0.9 : 0,
        borderRadius: 2,
      }}
    />
  );
};

/* ------------------------------------------------------------------ */
/* Stage: every scene arrives from a blur and leaves into one          */
/* ------------------------------------------------------------------ */

export const Stage: React.FC<{ length: number; children: React.ReactNode }> = ({
  length,
  children,
}) => {
  const t = useTime();
  const a = prog(t, 0, 0.6, ease.out);
  const e = prog(t, length, OVERLAP, ease.in);
  const blur = (1 - a) * 16 + e * 18;
  return (
    <AbsoluteFill
      style={{
        opacity: Math.min(1, a * 1.4) * (1 - e),
        filter: blur > 0.2 ? `blur(${blur.toFixed(2)}px)` : undefined,
        transform: `scale(${lerp(1.03, 1, a) * lerp(1, 0.98, e)})`,
      }}
    >
      {children}
    </AbsoluteFill>
  );
};

/** Fades a block in from a blur, and out again if `out` is given. */
export const Reveal: React.FC<{
  at: number;
  out?: number;
  rise?: number;
  style?: CSSProperties;
  children: React.ReactNode;
}> = ({ at, out, rise = 26, style, children }) => {
  const t = useTime();
  const a = prog(t, at, 0.7, ease.out);
  const e = out === undefined ? 0 : prog(t, out, 0.4, ease.in);
  const o = Math.min(1, a * 1.5) * (1 - e);
  if (o <= 0.001) return null;
  const blur = (1 - a) * 10 + e * 10;
  return (
    <div
      style={{
        ...style,
        opacity: o,
        filter: blur > 0.2 ? `blur(${blur.toFixed(2)}px)` : undefined,
        transform: `${style?.transform ?? ""} translateY(${((1 - a) * rise - e * 12).toFixed(2)}px)`,
      }}
    >
      {children}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* The left column: step number, title, captions that hand over        */
/* ------------------------------------------------------------------ */

export const StepText: React.FC<{
  n: number;
  label: string;
  title: string;
  captions: Caption[];
  x?: number;
  y?: number;
  width?: number;
}> = ({ n, label, title, captions, x = 130, y = 250, width = 520 }) => {
  const t = useTime();
  const nn = String(n).padStart(2, "0");
  return (
    <div style={{ position: "absolute", left: x, top: y, width }}>
      <Reveal at={0.1}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            fontFamily: font.text,
            fontWeight: 600,
            fontSize: 22,
            letterSpacing: "0.2em",
            color: color.seafoam,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 54,
              height: 54,
              borderRadius: 27,
              border: `1.5px solid rgba(127,214,194,0.5)`,
              background: "rgba(127,214,194,0.08)",
              letterSpacing: "0.02em",
              fontSize: 22,
            }}
          >
            {nn}
          </span>
          {label} {nn} / 06
        </div>
      </Reveal>
      <Reveal at={0.22} style={{ marginTop: 30 }}>
        <div
          style={{
            fontFamily: font.text,
            fontWeight: 650,
            fontSize: 74,
            lineHeight: 1.02,
            letterSpacing: "-0.04em",
            color: color.foam,
          }}
        >
          {title}
        </div>
      </Reveal>
      <div style={{ position: "relative", marginTop: 40, height: 220 }}>
        {captions.map((c, i) => {
          const next = captions[i + 1]?.at ?? 999;
          const a = prog(t, c.at, 0.6, ease.out);
          const e = prog(t, next - 0.05, 0.35, ease.in);
          const o = Math.min(1, a * 1.4) * (1 - e);
          if (o <= 0.001) return null;
          const blur = (1 - a) * 8 + e * 8;
          return (
            <div
              key={i}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width,
                fontFamily: font.text,
                fontWeight: 450,
                fontSize: 31,
                lineHeight: 1.42,
                letterSpacing: "-0.012em",
                color: color.silt,
                opacity: o,
                filter: blur > 0.2 ? `blur(${blur.toFixed(2)}px)` : undefined,
                transform: `translateY(${((1 - a) * 18 - e * 10).toFixed(2)}px)`,
              }}
            >
              {highlightCode(c.text)}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** Words that are commands or things to click get a brighter ink. */
const CODE =
  /(uname -m|arm64|x86_64|Avail|saturnfn\.invalid|\.dmg|#invitation-codes|13\.40-CL-14190742-Mac|⌘ \+ (?:espace|space))/g;
const highlightCode = (text: string) =>
  text.split(CODE).map((part, i) =>
    i % 2 === 1 ? (
      <span
        key={i}
        style={{
          color: color.foam,
          fontFamily: part.match(/^[a-z#.0-9]/i) ? mono : undefined,
          fontSize: part.match(/^[a-z#.0-9]/i) ? "0.86em" : undefined,
        }}
      >
        {part}
      </span>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );

/* ------------------------------------------------------------------ */
/* Windows                                                             */
/* ------------------------------------------------------------------ */

export const Lights: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <div style={{ display: "flex", gap: size * 0.55 }}>
    {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
      <span
        key={c}
        style={{
          width: size,
          height: size,
          borderRadius: size,
          background: c,
          boxShadow: "inset 0 0 0 0.5px rgba(0,0,0,0.25)",
        }}
      />
    ))}
  </div>
);

export const MacWindow: React.FC<{
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  light?: boolean;
  bar?: React.ReactNode;
  style?: CSSProperties;
  children?: React.ReactNode;
}> = ({ x, y, w, h, title, light, bar, style, children }) => (
  <div
    style={{
      position: "absolute",
      left: x,
      top: y,
      width: w,
      height: h,
      borderRadius: 22,
      overflow: "hidden",
      background: light ? "rgba(238,242,241,0.96)" : "rgba(9,25,32,0.9)",
      border: light
        ? "1px solid rgba(255,255,255,0.6)"
        : "1px solid rgba(232,243,241,0.12)",
      boxShadow:
        "0 60px 120px -30px rgba(0,0,0,0.7), 0 24px 48px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.08)",
      backdropFilter: "blur(30px) saturate(1.3)",
      ...style,
    }}
  >
    <div
      style={{
        height: 58,
        display: "flex",
        alignItems: "center",
        padding: "0 22px",
        gap: 22,
        borderBottom: light
          ? "1px solid rgba(11,21,23,0.08)"
          : "1px solid rgba(232,243,241,0.07)",
        background: light ? "rgba(255,255,255,0.5)" : "rgba(255,255,255,0.025)",
        position: "relative",
      }}
    >
      <Lights />
      {bar}
      {title ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            textAlign: "center",
            fontFamily: font.text,
            fontSize: 19,
            fontWeight: 600,
            color: light ? "rgba(11,21,23,0.55)" : "rgba(232,243,241,0.5)",
            pointerEvents: "none",
          }}
        >
          {title}
        </div>
      ) : null}
    </div>
    <div
      style={{ position: "absolute", left: 0, right: 0, top: 58, bottom: 0 }}
    >
      {children}
    </div>
  </div>
);

/* ------------------------------------------------------------------ */
/* Terminal                                                            */
/* ------------------------------------------------------------------ */

export type TermOut = {
  text: string;
  dt: number;
  tone?: "dim" | "ok" | "plain";
  /** Characters [start, end) to circle a moment after the line prints. */
  mark?: [number, number];
};
export type TermCmd = { id: string; out?: TermOut[] };

const LINE = 38;

const PromptLine: React.FC<{
  text: string;
  caret?: "solid" | "blink";
  band?: number;
}> = ({ text, caret, band = 0 }) => (
  <div
    style={{
      position: "relative",
      height: LINE,
      display: "flex",
      alignItems: "center",
      whiteSpace: "pre",
    }}
  >
    {band > 0 ? (
      <div
        style={{
          position: "absolute",
          left: -14,
          right: -14,
          top: 2,
          bottom: 2,
          borderRadius: 8,
          background: `rgba(127,214,194,${0.09 * band})`,
          boxShadow: `inset 3px 0 0 rgba(127,214,194,${0.75 * band})`,
        }}
      />
    ) : null}
    <span
      style={{ position: "relative", color: color.seafoam, fontWeight: 600 }}
    >
      ~ %&nbsp;
    </span>
    <span style={{ position: "relative", color: color.foam }}>{text}</span>
    {caret ? <Caret solid={caret === "solid"} h={25} /> : null}
  </div>
);

const Mark: React.FC<{ k: number; children: React.ReactNode }> = ({
  k,
  children,
}) => (
  <span
    style={{
      borderRadius: 7,
      padding: "3px 0",
      color: k > 0.5 ? color.abyss : color.foam,
      background: `rgba(127,214,194,${0.95 * k})`,
      boxShadow: `0 0 0 ${(4 * k).toFixed(2)}px rgba(127,214,194,${0.95 * k}), 0 0 24px rgba(127,214,194,${0.5 * k})`,
      fontWeight: 600,
    }}
  >
    {children}
  </span>
);

/** One command after another: prompt, typing, Return, output, next prompt. */
export const TerminalBody: React.FC<{ cmds: TermCmd[]; first: number }> = ({
  cmds,
  first,
}) => {
  const t = useTime();
  const rows: React.ReactNode[] = [];
  let promptAt = first;
  let lastEnd = first;
  let anyVisible = false;
  cmds.forEach((c, k) => {
    const s = keyTimes(c.id);
    if (t < promptAt) return;
    anyVisible = true;
    const n = s.times.filter((x) => x <= t).length;
    const typed = s.chars.slice(0, n).join("");
    const entered = t >= s.enter;
    const typing = n > 0 && !entered;
    const band =
      prog(t, s.entry.at - 0.2, 0.3) * (1 - prog(t, s.enter + 0.2, 0.5));
    rows.push(
      <PromptLine
        key={`p${k}`}
        text={typed}
        caret={entered ? undefined : typing ? "solid" : "blink"}
        band={band}
      />,
    );
    const outs = c.out ?? [];
    outs.forEach((o, j) => {
      const at = s.enter + o.dt;
      if (t < at) return;
      const a = prog(t, at, 0.18, ease.out);
      rows.push(
        <div
          key={`o${k}-${j}`}
          style={{
            height: LINE,
            lineHeight: `${LINE}px`,
            whiteSpace: "pre",
            overflow: "hidden",
            textOverflow: "ellipsis",
            opacity: a,
            color:
              o.tone === "ok"
                ? color.seafoam
                : o.tone === "dim"
                  ? "rgba(147,173,176,0.75)"
                  : color.foam,
          }}
        >
          {o.mark ? (
            <>
              {o.text.slice(0, o.mark[0])}
              <Mark k={prog(t, at + 0.45, 0.5, ease.out)}>
                {o.text.slice(o.mark[0], o.mark[1])}
              </Mark>
              {o.text.slice(o.mark[1])}
            </>
          ) : (
            o.text
          )}
        </div>,
      );
    });
    const done = s.enter + Math.max(0, ...outs.map((o) => o.dt)) + 0.2;
    promptAt = done;
    lastEnd = done;
  });
  // A fresh prompt waits after the last command.
  if (
    anyVisible &&
    t >= lastEnd &&
    lastEnd > first &&
    cmds.every((c) => t >= keyTimes(c.id).enter)
  ) {
    rows.push(<PromptLine key="tail" text="" caret="blink" />);
  }
  return (
    <div
      style={{
        position: "absolute",
        left: 34,
        right: 34,
        top: 26,
        fontFamily: mono,
        fontSize: 22,
      }}
    >
      {rows}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Little things                                                       */
/* ------------------------------------------------------------------ */

export const Keycap: React.FC<{
  label: string;
  down: number;
  wide?: boolean;
}> = ({ label, down, wide }) => (
  <div
    style={{
      minWidth: wide ? 190 : 96,
      height: 96,
      padding: "0 26px",
      borderRadius: 20,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: font.text,
      fontWeight: 550,
      fontSize: wide ? 30 : 44,
      color: color.foam,
      background: `linear-gradient(180deg, rgba(232,243,241,${0.16 + down * 0.08}), rgba(232,243,241,0.05))`,
      border: "1px solid rgba(232,243,241,0.18)",
      boxShadow: `0 ${lerp(10, 2, down)}px ${lerp(22, 6, down)}px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.18)`,
      transform: `translateY(${down * 6}px)`,
    }}
  >
    {label}
  </div>
);

export const Ripple: React.FC<{
  x: number;
  y: number;
  at: number;
  c?: string;
}> = ({ x, y, at, c = "255,255,255" }) => {
  const t = useTime();
  const r = prog(t, at, 0.6, ease.out);
  if (r <= 0 || r >= 1) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: x - r * 110,
        top: y - r * 110,
        width: r * 220,
        height: r * 220,
        borderRadius: "50%",
        border: `${lerp(5, 1, r)}px solid rgba(${c},${0.7 * (1 - r)})`,
        pointerEvents: "none",
      }}
    />
  );
};

/** Press amount for a click at `at`: down fast, back up softly. */
export const pressAt = (t: number, at: number) =>
  prog(t, at - 0.06, 0.07, ease.out) * (1 - prog(t, at + 0.03, 0.22, ease.out));

/** A pointer path: glide between waypoints {t, x, y}, with a slight arc. */
export const pointer = (
  t: number,
  pts: { t: number; x: number; y: number }[],
) => {
  if (t <= pts[0].t) return { x: pts[0].x, y: pts[0].y };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (t <= b.t) {
      const k = ease.inOut(Math.min(1, (t - a.t) / Math.max(0.001, b.t - a.t)));
      const arc =
        Math.sin(k * Math.PI) *
        Math.min(60, Math.hypot(b.x - a.x, b.y - a.y) * 0.12);
      return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) - arc };
    }
  }
  const z = pts[pts.length - 1];
  return { x: z.x, y: z.y };
};

/* ------------------------------------------------------------------ */
/* Progress rail along the bottom                                      */
/* ------------------------------------------------------------------ */

export const Rail: React.FC<{
  labels: string[];
  current: number;
  fill: number;
  opacity: number;
}> = ({ labels, current, fill, opacity }) => {
  const seg = 196;
  const gap = 16;
  const total = labels.length * seg + (labels.length - 1) * gap;
  if (opacity <= 0.001) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - total / 2,
        top: 986,
        width: total,
        display: "flex",
        gap,
        opacity,
      }}
    >
      {labels.map((l, i) => {
        const f = i < current ? 1 : i === current ? fill : 0;
        const on = i === current;
        return (
          <div key={l} style={{ width: seg }}>
            <div
              style={{
                fontFamily: font.text,
                fontSize: 17,
                fontWeight: on ? 650 : 500,
                letterSpacing: "0.02em",
                color: on
                  ? color.foam
                  : i < current
                    ? "rgba(232,243,241,0.55)"
                    : "rgba(147,173,176,0.5)",
                marginBottom: 10,
              }}
            >
              {l}
            </div>
            <div
              style={{
                height: 4,
                borderRadius: 2,
                background: "rgba(232,243,241,0.12)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${(f * 100).toFixed(2)}%`,
                  height: "100%",
                  borderRadius: 2,
                  background:
                    i < current ? "rgba(232,243,241,0.55)" : color.seafoam,
                  boxShadow: on ? "0 0 12px rgba(127,214,194,0.7)" : undefined,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
