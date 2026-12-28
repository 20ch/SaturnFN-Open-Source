import React from "react";
import { AbsoluteFill } from "remotion";
import {
  AbyssField,
  Bubbles,
  Grain,
  KineticLine,
  KWord,
  LightRays,
  RippleFilter,
  useTime,
  Vignette,
  WaveStroke,
} from "../primitives";
import { color, ease, prog, waveLine, wavePath } from "../theme";

const words: KWord[] = [
  { text: "The", at: 0.35 },
  { text: "summer", at: 0.55 },
  { text: "the", at: 0.95 },
  { text: "island", at: 1.12 },
  {
    text: "flooded.",
    at: 1.5,
    gradient: `linear-gradient(180deg, #ffffff 10%, ${color.seafoam} 120%)`,
  },
];

/**
 * 0–4.5 s. A sentence writes itself in the dark, then the water rises through
 * it: half the words drown, then the whole frame goes under.
 */
export const Flood: React.FC = () => {
  const t = useTime();
  // Water level: comes up to the sentence, holds on it, then swallows the frame.
  const level =
    1160 +
    (552 - 1160) * prog(t, 2.05, 1.05, ease.inOut) +
    (-140 - 552) * prog(t, 3.3, 1.1, ease.in);
  const phase = t * 2.2;
  const camera = 1 + t * 0.012;
  const under = prog(t, 3.5, 0.9, ease.inOut);

  const line = (submerged: boolean) => (
    <KineticLine
      words={
        submerged
          ? words.map((w) => ({
              ...w,
              gradient: undefined,
              color: color.seafoam,
            }))
          : words
      }
      size={106}
      y={530}
      color={submerged ? color.seafoam : color.foam}
      weight={600}
      exitAt={3.75}
      exitDuration={0.6}
      drift={6}
    />
  );

  return (
    <AbsoluteFill style={{ background: color.abyss, overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `scale(${camera})` }}>
        <AbyssField glow={0.8 + under * 0.5} />
        <AbsoluteFill
          style={{ clipPath: `path('${wavePath(level, phase, "above")}')` }}
        >
          {line(false)}
        </AbsoluteFill>
        {/* Below the surface: tinted water, refracted type, light from above. */}
        <AbsoluteFill
          style={{ clipPath: `path('${wavePath(level, phase, "below")}')` }}
        >
          <AbsoluteFill
            style={{
              background: `linear-gradient(180deg, rgba(127,214,194,0.24) 0px, rgba(20,92,104,0.55) 260px, rgba(4,30,40,0.9) 900px)`,
              backgroundPosition: `0 ${level}px`,
              backgroundRepeat: "no-repeat",
              backgroundSize: "100% 1400px",
            }}
          />
          <RippleFilter id="flood-ripple" scale={18} />
          <AbsoluteFill style={{ filter: "url(#flood-ripple)", opacity: 0.92 }}>
            {line(true)}
          </AbsoluteFill>
          <LightRays opacity={0.5 + under * 0.5} />
          <Bubbles opacity={prog(t, 2.6, 0.6)} count={40} />
        </AbsoluteFill>
        <WaveStroke
          d={waveLine(level, phase)}
          opacity={level > -60 && level < 1140 ? 1 : 0}
        />
      </AbsoluteFill>
      <Vignette strength={0.6} />
      <Grain opacity={0.08} />
    </AbsoluteFill>
  );
};
