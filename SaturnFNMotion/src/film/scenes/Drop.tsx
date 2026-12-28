import React from "react";
import { AbsoluteFill, Sequence, staticFile } from "remotion";
import { Video } from "@remotion/media";
import { Grain, KineticLine, useTime, Vignette } from "../primitives";
import { color, ease, lerp, prog, sec } from "../theme";

// Recorded on this Mac during a LateGame Arena match, hosted by SaturnFN.
const CUTS = [
  { src: "film/clips/game-0962.mp4", from: 0, to: 1.4, trim: 0.35 },
  { src: "film/clips/game-0988.mp4", from: 1.4, to: 2.75, trim: 1.55 },
  { src: "film/clips/game-1579.mp4", from: 2.75, to: 4.5, trim: 0.85 },
];

const Shot: React.FC<{ src: string; trim: number; settle: boolean }> = ({
  src,
  trim,
  settle,
}) => {
  const t = useTime();
  // Each cut lands with a small push and a flash of exposure, on the beat.
  const land = prog(t, 0, 0.45, ease.out);
  const flash = 1 - prog(t, 0, 0.18, ease.out);
  const soften = settle ? prog(t, 0.15, 0.7, ease.inOut) : 0;
  return (
    <AbsoluteFill>
      <AbsoluteFill
        style={{
          transform: `scale(${lerp(1.2, 1.12, land) + t * 0.02})`,
          filter:
            soften > 0
              ? `blur(${(soften * 7).toFixed(2)}px) brightness(${1 - soften * 0.35})`
              : undefined,
        }}
      >
        <Video
          src={staticFile(src)}
          trimBefore={sec(trim)}
          muted
          objectFit="cover"
          style={{ width: "100%", height: "100%" }}
        />
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: "#ffffff",
          opacity: flash * 0.22,
          mixBlendMode: "screen",
        }}
      />
    </AbsoluteFill>
  );
};

/**
 * 23.15–27.65 s. Real gameplay, three hard cuts on the beat, then the line
 * the whole film was walking towards, and a zoom punch into the end card.
 */
export const Drop: React.FC = () => {
  const t = useTime();
  const punch = prog(t, 3.95, 0.55, ease.in);
  return (
    <AbsoluteFill style={{ background: color.abyss, overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          filter: punch > 0 ? `blur(${(punch * 16).toFixed(2)}px)` : undefined,
        }}
      >
        <AbsoluteFill style={{ transform: `scale(${1 + punch * 0.55})` }}>
          {CUTS.map((c, i) => (
            <Sequence
              key={c.src}
              from={sec(c.from)}
              durationInFrames={sec(c.to - c.from)}
              premountFor={40}
            >
              <Shot src={c.src} trim={c.trim} settle={i === CUTS.length - 1} />
            </Sequence>
          ))}
          <AbsoluteFill
            style={{
              background: `radial-gradient(ellipse 60% 45% at 50% 52%, rgba(4,18,26,${0.55 * prog(t, 2.85, 0.6)}), rgba(4,18,26,0) 100%)`,
            }}
          />
          <KineticLine
            words={[
              { text: "Drop", at: 2.95 },
              { text: "back", at: 3.12 },
              {
                text: "in.",
                at: 3.3,
                weight: 700,
                gradient: `linear-gradient(180deg, #ffffff 25%, ${color.seafoam} 140%)`,
              },
            ]}
            size={150}
            y={548}
            color="#ffffff"
            shadow="0 10px 50px rgba(0,0,0,0.35)"
          />
        </AbsoluteFill>
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: color.abyss,
          opacity: prog(t, 4.15, 0.35, ease.in),
        }}
      />
      <Vignette strength={0.55} />
      <Grain opacity={0.07} />
    </AbsoluteFill>
  );
};
