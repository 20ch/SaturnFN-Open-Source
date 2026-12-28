import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import {
  AbyssField,
  Grain,
  KineticLine,
  RippleFilter,
  useTime,
  Vignette,
  WaveStroke,
} from "../primitives";
import { color, ease, font, prog, waveLine, wavePath } from "../theme";

const WATER = 612;
const LOGO = 150;

const Brand: React.FC = () => (
  <div
    style={{
      position: "absolute",
      left: 0,
      right: 0,
      top: WATER - 34 - LOGO,
      height: LOGO,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 34,
    }}
  >
    <Img
      src={staticFile("film/saturn-logo.png")}
      style={{
        width: LOGO,
        height: LOGO,
        borderRadius: 36,
        boxShadow: "0 0 0 1.5px rgba(127,214,194,0.18), 0 24px 60px rgba(0,0,0,0.45)",
      }}
    />
    <div
      style={{
        fontFamily: font.text,
        fontWeight: 650,
        fontSize: 138,
        letterSpacing: "-0.045em",
        color: color.foam,
        lineHeight: 1,
        marginTop: -8,
      }}
    >
      SaturnFN
    </div>
  </div>
);

/**
 * 27.65–31.5 s. The brand surfaces and settles on the waterline, its
 * reflection trembling underneath. Address, fine print, fade.
 */
export const End: React.FC = () => {
  const t = useTime();
  const rise = prog(t, 0.15, 1.25, ease.out);
  const line = prog(t, 0.0, 1.1, ease.inOut);
  const phase = t * 1.8;
  const out = prog(t, 3.4, 0.45, ease.in);
  const dy = (1 - rise) * 250;

  return (
    <AbsoluteFill style={{ background: color.abyss, overflow: "hidden" }}>
      <AbyssField glow={0.9} />
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 45% 30% at 50% ${WATER}px, rgba(127,214,194,${0.16 * rise}), rgba(127,214,194,0) 70%)`,
        }}
      />
      {/* Above the water. */}
      <AbsoluteFill style={{ clipPath: `path('${wavePath(WATER, phase, "above", 5)}')` }}>
        <AbsoluteFill style={{ transform: `translateY(${dy}px)` }}>
          <Brand />
        </AbsoluteFill>
      </AbsoluteFill>
      {/* Below: the part still under water, then the reflection. */}
      <RippleFilter id="end-ripple" scale={12} seed={11} />
      <AbsoluteFill
        style={{
          clipPath: `path('${wavePath(WATER, phase, "below", 5)}')`,
          filter: "url(#end-ripple)",
        }}
      >
        <AbsoluteFill style={{ transform: `translateY(${dy}px)`, opacity: 0.55, filter: "saturate(0.6)" }}>
          <Brand />
        </AbsoluteFill>
        <AbsoluteFill
          style={{
            transform: `translateY(${WATER * 2 - dy}px) scaleY(-1)`,
            transformOrigin: "50% 0",
            opacity: 0.22 * rise,
            WebkitMaskImage: `linear-gradient(180deg, rgba(0,0,0,0) ${WATER - 190}px, rgba(0,0,0,1) ${WATER}px)`,
          }}
        >
          <Brand />
        </AbsoluteFill>
        <AbsoluteFill
          style={{
            background: `linear-gradient(180deg, rgba(127,214,194,0.10) ${WATER}px, rgba(4,18,26,0.6) ${WATER + 300}px)`,
          }}
        />
      </AbsoluteFill>
      <AbsoluteFill style={{ clipPath: `inset(0 ${(1 - line) * 50}% 0 ${(1 - line) * 50}%)` }}>
        <WaveStroke d={waveLine(WATER, phase, 5)} width={2.2} />
      </AbsoluteFill>
      <KineticLine
        words={[
          { text: "Chapter 2,", at: 1.25 },
          { text: "Season 3.", at: 1.38 },
          { text: "On", at: 1.52, color: color.seafoam },
          { text: "your", at: 1.6, color: color.seafoam },
          { text: "Mac.", at: 1.68, color: color.seafoam },
        ]}
        size={38}
        y={WATER + 128}
        color={color.foam}
        weight={500}
        tracking={-0.01}
      />
      <KineticLine
        words={[{ text: "saturnfn.invalid", at: 1.85 }]}
        size={30}
        y={WATER + 196}
        color={color.silt}
        weight={500}
        tracking={0.02}
      />
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 42,
          textAlign: "center",
          fontFamily: font.text,
          fontSize: 17,
          letterSpacing: "0.01em",
          color: "rgba(147,173,176,0.62)",
          opacity: prog(t, 2.1, 0.8),
        }}
      >
        SaturnFN is an independent fan project. Not affiliated with or endorsed by Epic Games. Fortnite is a trademark of Epic Games, Inc.
      </div>
      <Vignette strength={0.6} />
      <Grain opacity={0.08} />
      <AbsoluteFill style={{ background: "#000", opacity: out }} />
    </AbsoluteFill>
  );
};
