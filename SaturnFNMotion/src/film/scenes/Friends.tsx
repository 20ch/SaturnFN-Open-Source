import React from "react";
import { AbsoluteFill, Easing, Img, staticFile } from "remotion";
import { Grain, KineticLine, useTime } from "../primitives";
import { color, ease, font, lerp, prog } from "../theme";

const springy = Easing.bezier(0.34, 1.35, 0.64, 1);

const FRIENDS = [
  {
    name: "Orion",
    line: "Battle Royale · 37 left",
    state: "In a match",
    tone: color.buoy,
    avatar: "film/avatar-orion.png",
  },
  {
    name: "Vega",
    line: "Lobby · 2 of 4",
    state: "In the lobby",
    tone: "#1f9e88",
    avatar: "film/avatar-vega.png",
  },
  {
    name: "Lyra",
    line: "SaturnFN launcher",
    state: "Online",
    tone: "#6f8f92",
    avatar: "film/avatar-lyra.png",
  },
];

const MODES = [
  { text: "Solo", at: 2.95 },
  { text: "Duo", at: 3.4 },
  { text: "Arena", at: 3.85 },
  { text: "LateGame", at: 4.3 },
];

/** Geometry of the front capsule, which the next scene opens through. */
export const MODE_PILL = { cx: 960, cy: 600, w: 600, h: 136 };

const FriendRow: React.FC<{ index: number }> = ({ index }) => {
  const t = useTime();
  const f = FRIENDS[index];
  const a = prog(t, 1.1 + index * 0.13, 0.8, springy);
  const o = prog(t, 1.1 + index * 0.13, 0.3);
  const e = prog(t, 2.36 + index * 0.05, 0.38, ease.in);
  if (o <= 0 || e >= 1) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - 360,
        top: 438 + index * 150 - 58,
        width: 720,
        height: 116,
        borderRadius: 34,
        background: "rgba(255,255,255,0.97)",
        boxShadow: "0 24px 50px rgba(140,48,0,0.22), inset 0 1px 0 #fff",
        display: "flex",
        alignItems: "center",
        padding: "0 30px 0 22px",
        gap: 22,
        opacity: o * (1 - e),
        transform: `perspective(1400px) translateY(${lerp(150, 0, a) - e * 50}px) rotateX(${lerp(-38, 0, Math.min(1, a))}deg) scale(${lerp(0.94, 1, a) * 1.14})`,
        filter:
          a < 0.98 || e > 0
            ? `blur(${((1 - Math.min(1, a)) * 10 + e * 12).toFixed(2)}px)`
            : undefined,
      }}
    >
      <div
        style={{ position: "relative", width: 76, height: 76, flex: "none" }}
      >
        <Img
          src={staticFile(f.avatar)}
          style={{ width: 76, height: 76, borderRadius: "50%" }}
        />
        <div
          style={{
            position: "absolute",
            right: -3,
            bottom: -3,
            width: 30,
            height: 30,
            borderRadius: "50%",
            background: f.tone,
            border: "5px solid #fff",
          }}
        />
      </div>
      <div style={{ flex: 1, fontFamily: font.text, letterSpacing: "-0.02em" }}>
        <div
          style={{
            fontSize: 36,
            fontWeight: 650,
            color: color.ink,
            lineHeight: 1.1,
          }}
        >
          {f.name}
        </div>
        <div
          style={{
            fontSize: 25,
            fontWeight: 500,
            color: "#5b6c6f",
            marginTop: 6,
          }}
        >
          {f.line}
        </div>
      </div>
      <div
        style={{
          fontFamily: font.text,
          fontSize: 23,
          fontWeight: 600,
          color: f.tone,
          padding: "10px 18px",
          borderRadius: 999,
          background: `color-mix(in srgb, ${f.tone} 13%, white)`,
          whiteSpace: "nowrap",
        }}
      >
        {f.state}
      </div>
    </div>
  );
};

const ModeStack: React.FC = () => {
  const t = useTime();
  return (
    <>
      {MODES.map((m, i) => {
        const app = prog(t, m.at - 0.05, 0.5, ease.out);
        if (app <= 0) return null;
        // How far back this capsule has been pushed by the ones after it.
        const depth = MODES.slice(i + 1).reduce(
          (d, n) => d + prog(t, n.at - 0.05, 0.5, ease.inOut),
          0,
        );
        const opacity = Math.min(1, app * 1.6) * Math.max(0, 1 - depth * 0.3);
        if (opacity <= 0) return null;
        return (
          <div
            key={m.text}
            style={{
              position: "absolute",
              left: MODE_PILL.cx - MODE_PILL.w / 2,
              top: MODE_PILL.cy - MODE_PILL.h / 2,
              width: MODE_PILL.w,
              height: MODE_PILL.h,
              borderRadius: MODE_PILL.h / 2,
              background:
                depth > 0.02
                  ? `rgba(255,255,255,${0.97 - depth * 0.25})`
                  : "#ffffff",
              boxShadow: "0 26px 60px rgba(140,48,0,0.24), inset 0 1px 0 #fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: font.text,
              fontSize: 64,
              fontWeight: 700,
              letterSpacing: "-0.035em",
              color: color.ink,
              opacity,
              zIndex: i,
              transform: `translateY(${(1 - app) * 110 - depth * 62}px) scale(${lerp(0.9, 1, app) * (1 - depth * 0.075)})`,
              filter:
                app < 1 || depth > 0.02
                  ? `blur(${((1 - app) * 10 + depth * 2.2).toFixed(2)}px)`
                  : undefined,
            }}
          >
            <span
              style={{
                opacity: depth > 0.02 ? Math.max(0, 1 - depth * 0.9) : 1,
              }}
            >
              {m.text}
            </span>
          </div>
        );
      })}
    </>
  );
};

/**
 * 18.6–23.75 s. The orange of the PLAY button becomes the stage: friends
 * stack in, then the modes, Solo to LateGame, the last capsule opening onto
 * the game.
 */
export const Friends: React.FC = () => {
  const t = useTime();
  const up = prog(t, 0.95, 0.55, ease.inOut);
  return (
    // Isolated, so the stacked capsules' z-index stays inside this scene.
    <AbsoluteFill style={{ overflow: "hidden", isolation: "isolate" }}>
      <AbsoluteFill
        style={{
          background: [
            `radial-gradient(circle 720px at ${560 + Math.sin(t * 0.6) * 120}px ${260 + Math.cos(t * 0.5) * 60}px, rgba(255,236,214,0.42), rgba(255,236,214,0) 70%)`,
            `radial-gradient(circle 900px at ${1500 + Math.cos(t * 0.45) * 140}px ${900 + Math.sin(t * 0.7) * 70}px, rgba(214,72,8,0.42), rgba(214,72,8,0) 70%)`,
            `linear-gradient(160deg, #ff8a45, ${color.buoy} 50%, #f2661f)`,
          ].join(","),
        }}
      />
      <AbsoluteFill
        style={{
          transform: `translateY(${lerp(0, -312, up)}px) scale(${lerp(1, 0.78, up)})`,
          transformOrigin: "960px 540px",
        }}
      >
        <KineticLine
          words={[
            { text: "Bring", at: 0.12 },
            { text: "your", at: 0.28 },
            { text: "friends.", at: 0.44, weight: 700 },
          ]}
          size={112}
          y={540}
          color="#ffffff"
          exitAt={2.42}
          exitDuration={0.4}
          shadow="0 8px 40px rgba(150,50,0,0.25)"
        />
      </AbsoluteFill>
      <KineticLine
        words={[
          { text: "Pick", at: 2.68 },
          { text: "your", at: 2.82 },
          { text: "mode.", at: 2.96, weight: 700 },
        ]}
        size={88}
        y={228}
        color="#ffffff"
        shadow="0 8px 40px rgba(150,50,0,0.25)"
        exitAt={4.5}
        exitDuration={0.35}
      />
      {FRIENDS.map((_, i) => (
        <FriendRow key={i} index={i} />
      ))}
      <ModeStack />
      <Grain opacity={0.06} blend="soft-light" />
    </AbsoluteFill>
  );
};
