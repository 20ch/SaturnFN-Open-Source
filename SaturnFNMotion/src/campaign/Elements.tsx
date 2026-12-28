import React, { useId } from "react";
import {
  AbsoluteFill,
  Interactive,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { between, mix, p, pop } from "./motion";
import "../design";

export const Paper: React.FC = () => (
  <AbsoluteFill style={{ background: "#f5f5f7" }} />
);

export const Fluid: React.FC<{ phase?: number }> = ({ phase = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps + phase;
  const id = useId().replace(/:/g, "");
  return (
    <AbsoluteFill style={{ background: "#070a15", overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          width: 1800,
          height: 970,
          left: -460 + Math.sin(t * 0.55) * 210,
          top: -500 + Math.cos(t * 0.43) * 130,
          background:
            "radial-gradient(ellipse, #0655ff 0%, #125dea 30%, transparent 69%)",
          filter: "blur(65px)",
          rotate: `${-24 + Math.sin(t * 0.4) * 30}deg`,
        }}
      />
      <div
        style={{
          position: "absolute",
          width: 1650,
          height: 1000,
          right: -480 + Math.sin(t * 0.37) * 200,
          bottom: -490 + Math.sin(t * 0.52) * 200,
          background:
            "radial-gradient(ellipse, #00bded 0%, #157fe0 28%, transparent 66%)",
          filter: "blur(60px)",
          rotate: `${24 + t * 8}deg`,
        }}
      />
      <div
        style={{
          position: "absolute",
          width: 1700,
          height: 670,
          left: 420 + Math.cos(t * 0.43) * 200,
          top: 130 + Math.sin(t * 0.6) * 210,
          background:
            "radial-gradient(ellipse, #5741e7 0%, #2e26a0 28%, transparent 70%)",
          filter: "blur(85px)",
          rotate: `${-42 + Math.sin(t * 0.6) * 18}deg`,
        }}
      />
      <svg
        width="1920"
        height="1080"
        style={{ position: "absolute", opacity: 0.035, mixBlendMode: "screen" }}
      >
        <filter id={`${id}-grain`}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".72"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <rect
          width="1920"
          height="1080"
          filter={`url(#${id}-grain)`}
          opacity=".65"
        />
      </svg>
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse, transparent 35%, #03071577 100%)",
        }}
      />
    </AbsoluteFill>
  );
};

type TypeProps = {
  children: string;
  name: string;
  start?: number;
  end?: number;
  top?: number;
  size?: number;
  color?: string;
  accent?: string;
  style?: React.CSSProperties;
  direction?: "up" | "right";
};
export const Kinetic: React.FC<TypeProps> = ({
  children,
  name,
  start = 0,
  end,
  top = 420,
  size = 160,
  color = "#1d1d1f",
  accent,
  style,
  direction = "up",
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const exit = end === undefined ? 0 : moveExit(frame / fps, end);
  return (
    <Interactive.Div
      name={name}
      style={{
        position: "absolute",
        top,
        left: 100,
        right: 100,
        display: "flex",
        justifyContent: "center",
        gap: ".22em",
        fontFamily: "Geist",
        fontSize: size,
        fontWeight: 650,
        lineHeight: 1.08,
        letterSpacing: size * -0.052,
        color,
        opacity: 1 - exit,
        translate: `${exit * -130}px ${exit * -25}px`,
        ...style,
      }}
    >
      {children.split(" ").map((word, i) => {
        const s = pop(frame, fps, start + i * 0.045);
        return (
          <span
            key={i}
            style={{
              display: "inline-block",
              whiteSpace: "nowrap",
              paddingBottom: ".07em",
              color: word === accent ? "#306dff" : undefined,
              opacity: p(
                frame,
                fps,
                start + i * 0.045,
                start + i * 0.045 + 0.15,
              ),
              translate:
                direction === "up"
                  ? `0px ${(1 - s) * 145}px`
                  : `${(1 - s) * 240}px 0px`,
              rotate: `${(1 - s) * (i % 2 === 0 ? 4 : -4)}deg`,
              scale: mix(0.88, 1, s),
            }}
          >
            {word}
          </span>
        );
      })}
    </Interactive.Div>
  );
};
const moveExit = (t: number, start: number) =>
  Math.min(1, Math.max(0, (t - start) / 0.22)) ** 2;

export const SmallCopy: React.FC<{
  children: string;
  name: string;
  top: number;
  start: number;
  end?: number;
  color?: string;
  style?: React.CSSProperties;
}> = ({ children, name, top, start, end = 50, color = "#9397a3", style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <Interactive.Div
      name={name}
      style={{
        position: "absolute",
        left: 100,
        right: 100,
        top,
        fontFamily: "Geist",
        fontSize: 38,
        fontWeight: 450,
        letterSpacing: -1,
        textAlign: "center",
        color,
        opacity: between(frame, fps, start, end, 0.25),
        translate: `0px ${28 * (1 - p(frame, fps, start, start + 0.6))}px`,
        ...style,
      }}
    >
      {children}
    </Interactive.Div>
  );
};

export const Arrow = ({ size = 32 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
    <path
      d="M6 16h19M17 8l8 8-8 8"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
export const SearchIcon = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
    <circle cx="13" cy="13" r="8" stroke="currentColor" strokeWidth="2.8" />
    <path
      d="m19 19 8 8"
      stroke="currentColor"
      strokeWidth="2.8"
      strokeLinecap="round"
    />
  </svg>
);
export const Check = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
    <path
      d="m7 17 6 6L26 9"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SaturnMark: React.FC<{ size?: number; white?: boolean }> = ({
  size = 100,
  white = false,
}) => {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 140 140"
      fill="none"
      style={{ overflow: "visible" }}
    >
      <defs>
        <radialGradient id={`${id}-planet`} cx="74%" cy="22%" r="100%">
          <stop stopColor="#b3f5ff" />
          <stop offset=".4" stopColor="#43b5ff" />
          <stop offset="1" stopColor="#5843dc" />
        </radialGradient>
        <linearGradient id={`${id}-ring`}>
          <stop stopColor={white ? "#fff" : "#8bdfff"} />
          <stop offset="1" stopColor={white ? "#c5dfff" : "#6d56f5"} />
        </linearGradient>
      </defs>
      <ellipse
        cx="70"
        cy="70"
        rx="59"
        ry="21"
        stroke={`url(#${id}-ring)`}
        strokeWidth="7"
        transform="rotate(-26 70 70)"
      />
      <circle
        cx="70"
        cy="70"
        r="33"
        fill={white ? "#eff8ff" : `url(#${id}-planet)`}
      />
      <path
        d="M11 70A59 21 0 0 0 129 70"
        stroke={`url(#${id}-ring)`}
        strokeWidth="7"
        transform="rotate(-26 70 70)"
      />
    </svg>
  );
};

export const Pointer: React.FC<{ x: number; y: number; pressed?: number }> = ({
  x,
  y,
  pressed = 0,
}) => (
  <div
    style={{
      position: "absolute",
      left: x,
      top: y,
      width: 55,
      height: 64,
      scale: 1 - pressed * 0.18,
      transformOrigin: "8px 5px",
      filter: "drop-shadow(0px 3px 5px #0005)",
      pointerEvents: "none",
    }}
  >
    <svg width="55" height="64" viewBox="0 0 55 64" fill="none">
      <path
        d="m5 4 4 48 12-14 10 21 9-5-10-20 18-2Z"
        fill="white"
        stroke="#182032"
        strokeWidth="2.3"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);

export const WaterArt: React.FC<{ tone?: number }> = ({ tone = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const id = useId().replace(/:/g, "");
  return (
    <svg
      width="100%"
      height="100%"
      viewBox="0 0 1000 800"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
    >
      <defs>
        <linearGradient id={`${id}-sea`} x2=".9" y2="1">
          <stop stopColor={tone % 2 ? "#7769ef" : "#1f9dec"} />
          <stop offset=".52" stopColor={tone % 2 ? "#3433af" : "#1758bd"} />
          <stop offset="1" stopColor="#071e55" />
        </linearGradient>
        <linearGradient id={`${id}-wave`} x2="1" y2=".8">
          <stop stopColor="#8df3ff" stopOpacity=".74" />
          <stop offset=".55" stopColor="#9cbeff" stopOpacity=".25" />
          <stop offset="1" stopColor="#d2f5ff" stopOpacity=".04" />
        </linearGradient>
      </defs>
      <rect width="1000" height="800" fill={`url(#${id}-sea)`} />
      <ellipse
        cx="800"
        cy="40"
        rx="480"
        ry="370"
        fill="#b7f8ff"
        opacity=".12"
      />
      {Array.from({ length: 17 }, (_, i) => (
        <path
          key={i}
          d={`M-160 ${190 + i * 49} C180 ${-90 + i * 44 + Math.sin((frame / fps) * 0.65 + i * 0.18) * 32} 590 ${570 + i * 28} 1220 ${160 + i * 39}`}
          stroke={`url(#${id}-wave)`}
          strokeWidth={i % 5 === 0 ? 8 : 2}
          opacity={i % 5 === 0 ? 0.65 : 0.42}
        />
      ))}
      <path
        d="M-150 780C150 340 350 570 520 330S900 170 1170 410V900H-150Z"
        fill="#b0f0ff"
        opacity=".08"
      />
    </svg>
  );
};

const GallerySymbol = ({ label }: { label: string }) => {
  const id = useId().replace(/:/g, "");
  if (label === "The comeback")
    return (
      <div
        style={{
          height: 310,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <SaturnMark size={245} white />
      </div>
    );
  const count = label === "Solo" ? 1 : label === "Duo" ? 2 : 4;
  return (
    <svg width="100%" height="310" viewBox="0 0 400 380" fill="none">
      <defs>
        <radialGradient id={`${id}-orb`} cx="70%" cy="20%" r="100%">
          <stop stopColor="#e4fcff" />
          <stop offset=".42" stopColor="#a2e3ff" />
          <stop offset="1" stopColor="#5080db" />
        </radialGradient>
      </defs>
      {label === "Arena" ? (
        <g>
          <path d="m200 30 108 132-108 177L92 162Z" fill={`url(#${id}-orb)`} />
          <path d="m200 30 108 132H200Z" fill="#e6faff" opacity=".75" />
          <path d="M200 162H92l108 177Z" fill="#375cb2" opacity=".5" />
        </g>
      ) : (
        Array.from({ length: count }, (_, i) => {
          const x =
            count === 1
              ? 200
              : count === 2
                ? 135 + i * 130
                : 128 + (i % 2) * 144;
          const y =
            count === 1
              ? 190
              : count === 2
                ? 160 + i * 63
                : 114 + Math.floor(i / 2) * 144;
          const radius = count === 1 ? 103 : count === 2 ? 78 : 62;
          return (
            <g key={i}>
              <ellipse
                cx={x}
                cy={y + radius * 0.9}
                rx={radius}
                ry={radius * 0.32}
                fill="#10235a"
                opacity=".25"
              />
              <circle
                cx={x}
                cy={y}
                r={radius}
                fill={`url(#${id}-orb)`}
                stroke="#d5f7ff"
                strokeOpacity=".35"
                strokeWidth="2"
              />
            </g>
          );
        })
      )}
    </svg>
  );
};

export const SeasonTile: React.FC<{
  label?: string;
  index?: number;
  style?: React.CSSProperties;
}> = ({ label = "Season 3", index = 0, style }) => (
  <div
    style={{
      position: "absolute",
      width: 470,
      height: 600,
      borderRadius: 32,
      overflow: "hidden",
      background: "#14459b",
      border: "1px solid #ffffff55",
      boxShadow: "0 40px 100px #0005",
      fontFamily: "Geist",
      color: "white",
      ...style,
    }}
  >
    <AbsoluteFill>
      <WaterArt tone={index} />
    </AbsoluteFill>
    <div
      style={{
        position: "absolute",
        top: 32,
        left: 34,
        fontSize: 25,
        fontWeight: 750,
        letterSpacing: -1,
      }}
    >
      FORTNITE
    </div>
    <div style={{ position: "absolute", top: 35, right: 28 }}>
      <SaturnMark size={42} white />
    </div>
    <div
      style={{
        position: "absolute",
        left: 15,
        right: 15,
        top: 84,
        fontSize: 330,
        fontWeight: 650,
        letterSpacing: -28,
        textAlign: "center",
        lineHeight: 1,
        color: "#e5f8ff",
      }}
    >
      {label === "Season 3" ? "03" : <GallerySymbol label={label} />}
    </div>
    <div
      style={{
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        height: 142,
        padding: "26px 30px",
        boxSizing: "border-box",
        background: "linear-gradient(135deg, #effaff24, #cadbff09)",
        borderTop: "1px solid #ffffff33",
        backdropFilter: "blur(16px)",
      }}
    >
      <div
        style={{
          fontSize: 19,
          letterSpacing: 3,
          color: "#c0ddff",
          marginBottom: 8,
        }}
      >
        CHAPTER 2
      </div>
      <div style={{ fontSize: 42, fontWeight: 600, letterSpacing: -1.5 }}>
        {label}
      </div>
    </div>
  </div>
);

export const Avatar: React.FC<{ color: string; size?: number }> = ({
  color,
  size = 76,
}) => (
  <svg width={size} height={size} viewBox="0 0 90 90" fill="none">
    <circle cx="45" cy="45" r="44" fill={color} />
    <circle cx="45" cy="34" r="13" fill="white" fillOpacity=".93" />
    <path d="M20 72a25 25 0 0 1 50 0" fill="white" fillOpacity=".93" />
    <circle cx="45" cy="45" r="43.5" stroke="white" strokeOpacity=".35" />
  </svg>
);
