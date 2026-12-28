import React, { useId } from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { clamp, palette } from "./design";

// All artwork is SVG geometry. No image, footage, canvas capture, or AI asset.
export const Background: React.FC<{ variant?: "space" | "ocean" }> = ({
  variant = "space",
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        background: palette.ink,
        overflow: "hidden",
        fontFamily: "Geist",
        color: palette.white,
      }}
    >
      <AbsoluteFill
        style={{
          background:
            variant === "ocean"
              ? "radial-gradient(ellipse at 82% 72%, #073d5b 0%, transparent 55%), radial-gradient(ellipse at 90% 0%, #19123a 0%, transparent 48%)"
              : "radial-gradient(ellipse at 52% 40%, #12244a 0%, transparent 49%), radial-gradient(ellipse at 83% 77%, #1a1340 0%, transparent 57%)",
        }}
      />
      <svg
        width="1920"
        height="1080"
        viewBox="0 0 1920 1080"
        style={{ position: "absolute" }}
      >
        {Array.from({ length: 62 }, (_, i) => {
          const x = ((i * 7919 + 141) % 1830) + 45;
          const y = ((i * 3571 + 323) % 940) + 70;
          return (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={i % 9 === 0 ? 1.8 : 0.85}
              fill="#d7e7ff"
              opacity={
                (0.15 + Math.sin((frame / fps) * 0.6 + i) * 0.1) *
                (i % 3 === 0 ? 1.7 : 1)
              }
            />
          );
        })}
        <ellipse
          cx="960"
          cy="510"
          rx="1010"
          ry="640"
          stroke="#82afff"
          strokeWidth="1"
          fill="none"
          opacity="0.08"
          transform={`rotate(${-25 + (frame / fps) * 0.7} 960 510)`}
        />
        <ellipse
          cx="960"
          cy="510"
          rx="1110"
          ry="680"
          stroke="#82afff"
          strokeWidth="1"
          fill="none"
          opacity="0.045"
          transform="rotate(-25 960 510)"
        />
      </svg>
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse, transparent 42%, #02050c99 100%)",
        }}
      />
    </AbsoluteFill>
  );
};

export const Saturn: React.FC<{
  size?: number;
  style?: React.CSSProperties;
  wire?: boolean;
}> = ({ size = 650, style, wire = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const id = useId().replace(/:/g, "");
  return (
    <div style={{ width: size, height: size, position: "absolute", ...style }}>
      <div
        style={{
          position: "absolute",
          inset: "15%",
          borderRadius: "50%",
          background:
            "radial-gradient(circle, #1788ff40 0%, #4d3bff16 45%, transparent 70%)",
          scale: 1.5,
        }}
      />
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 800 800"
        fill="none"
        style={{ overflow: "visible" }}
      >
        <defs>
          <radialGradient id={`${id}-body`} cx="72%" cy="24%" r="92%">
            <stop stopColor="#b9f6ff" />
            <stop offset=".25" stopColor="#23b9ff" />
            <stop offset=".62" stopColor="#176dde" />
            <stop offset=".85" stopColor="#4032c2" />
            <stop offset="1" stopColor="#111a42" />
          </radialGradient>
          <linearGradient
            id={`${id}-ring`}
            x1="100"
            y1="450"
            x2="650"
            y2="320"
            gradientUnits="userSpaceOnUse"
          >
            <stop stopColor="#359dff" />
            <stop offset=".36" stopColor="#91e6ff" />
            <stop offset=".62" stopColor="#8781ff" />
            <stop offset="1" stopColor="#5635ff" />
          </linearGradient>
          <linearGradient
            id={`${id}-rim`}
            x1="530"
            y1="250"
            x2="300"
            y2="570"
            gradientUnits="userSpaceOnUse"
          >
            <stop stopColor="#c5f5ff" stopOpacity=".9" />
            <stop offset=".6" stopColor="#4da8ff" stopOpacity=".1" />
            <stop offset="1" stopColor="#7a4dff" stopOpacity=".4" />
          </linearGradient>
          <clipPath id={`${id}-sphere`}>
            <circle cx="400" cy="400" r="173" />
          </clipPath>
        </defs>
        <g
          transform={`rotate(${-25 + Math.sin((frame / fps) * 0.45) * 3} 400 400)`}
        >
          <ellipse
            cx="400"
            cy="400"
            rx="335"
            ry="126"
            stroke="#5289ff"
            strokeWidth=".8"
            opacity=".26"
          />
          <ellipse
            cx="400"
            cy="400"
            rx="303"
            ry="105"
            stroke={`url(#${id}-ring)`}
            strokeWidth="23"
            opacity=".75"
          />
          <ellipse
            cx="400"
            cy="400"
            rx="325"
            ry="117"
            stroke="#8bbaff"
            strokeWidth="1"
            opacity=".45"
          />
        </g>
        <circle
          cx="400"
          cy="400"
          r="173"
          fill={wire ? "#091b34" : `url(#${id}-body)`}
        />
        <g clipPath={`url(#${id}-sphere)`}>
          {Array.from({ length: 17 }, (_, i) => (
            <ellipse
              key={i}
              cx="400"
              cy={241 + i * 20}
              rx={
                172 *
                Math.sqrt(Math.max(0, 1 - ((241 + i * 20 - 400) / 173) ** 2))
              }
              ry={12 + i * 1.4}
              stroke={wire ? "#72dfff" : "#a9e7ff"}
              strokeWidth={wire ? 0.8 : 0.5}
              opacity={wire ? 0.4 : 0.13}
              fill="none"
              transform={`rotate(-16 400 400)`}
            />
          ))}
          {wire &&
            Array.from({ length: 11 }, (_, i) => (
              <ellipse
                key={i}
                cx="400"
                cy="400"
                rx={16 + i * 15.6}
                ry="173"
                stroke="#6ddcff"
                strokeWidth=".7"
                opacity=".3"
                transform={`rotate(-16 400 400)`}
              />
            ))}
        </g>
        <circle
          cx="400"
          cy="400"
          r="173"
          stroke={`url(#${id}-rim)`}
          strokeWidth="1.5"
        />
        <g
          transform={`rotate(${-25 + Math.sin((frame / fps) * 0.45) * 3} 400 400)`}
        >
          <path
            d="M97 400 A303 105 0 0 0 703 400"
            stroke={`url(#${id}-ring)`}
            strokeWidth="23"
          />
          <path
            d="M97 400 A303 105 0 0 0 703 400"
            stroke="#c7edff"
            strokeWidth="1.2"
            transform="translate(0 12)"
            opacity=".64"
          />
          <ellipse
            cx="400"
            cy="400"
            rx="348"
            ry="133"
            stroke="#7ce6ff"
            strokeWidth="1.2"
            strokeDasharray="2 1750"
            strokeDashoffset={-frame * 3.8}
            opacity=".9"
          />
        </g>
      </svg>
    </div>
  );
};

export const Ocean: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const id = useId().replace(/:/g, "");
  return (
    <svg
      width="1920"
      height="1080"
      viewBox="0 0 1920 1080"
      style={{ position: "absolute", inset: 0 }}
      fill="none"
    >
      <defs>
        <linearGradient id={`${id}-fade`} x2="0" y2="1">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".3" stopColor="white" stopOpacity=".9" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id={`${id}-mask`}>
          <rect
            x="0"
            y="400"
            width="1920"
            height="800"
            fill={`url(#${id}-fade)`}
          />
        </mask>
        <linearGradient id={`${id}-color`}>
          <stop stopColor="#3278ff" stopOpacity=".2" />
          <stop offset=".55" stopColor="#55d4ff" />
          <stop offset="1" stopColor="#61c3ff" stopOpacity=".4" />
        </linearGradient>
      </defs>
      <g mask={`url(#${id}-mask)`}>
        {Array.from({ length: 43 }, (_, row) => {
          const y = 510 + (row / 42) ** 1.7 * 680;
          const amp = 20 + row * 2.1;
          const points = Array.from({ length: 81 }, (_, col) => {
            const x = col * 27 - 120;
            const wave =
              Math.sin(x / 350 + row * 0.08 + (frame / fps) * 0.5) * amp +
              Math.sin(x / 190 - (frame / fps) * 0.4) * amp * 0.25;
            return `${col === 0 ? "M" : "L"}${x.toFixed(1)},${(y + wave).toFixed(1)}`;
          }).join(" ");
          return (
            <path
              key={row}
              d={points}
              stroke={`url(#${id}-color)`}
              strokeWidth={row % 6 === 0 ? 1.8 : 0.75}
              opacity={row % 6 === 0 ? 0.7 : 0.28}
            />
          );
        })}
      </g>
    </svg>
  );
};

export const Mark: React.FC<{ size?: number }> = ({ size = 36 }) => (
  <svg width={size} height={size} viewBox="0 0 40 40" fill="none">
    <circle cx="20" cy="20" r="9" fill="#91e7ff" />
    <ellipse
      cx="20"
      cy="20"
      rx="18"
      ry="7"
      stroke="#a29aff"
      strokeWidth="2.5"
      transform="rotate(-25 20 20)"
    />
  </svg>
);

export const Frame: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{ pointerEvents: "none", fontFamily: "Geist", color: "#eaf2ff" }}
    >
      <div
        style={{
          position: "absolute",
          left: 96,
          right: 96,
          top: 62,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: 0.7,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Mark size={32} />
          <span style={{ fontSize: 23, fontWeight: 650, letterSpacing: -1 }}>
            SATURNFN
          </span>
        </div>
        <div style={{ fontSize: 19, letterSpacing: 3 }}>FORTNITE SUR MAC</div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 96,
          right: 96,
          bottom: 64,
          height: 1,
          background: "#d7e6ff20",
        }}
      >
        <div
          style={{
            height: 1,
            background: "#7de8ff",
            width: `${interpolate(frame, [0, durationInFrames - 1], [0, 100], clamp)}%`,
          }}
        />
      </div>
      <div
        style={{
          position: "absolute",
          left: 96,
          bottom: 27,
          color: "#8e9bb3",
          fontSize: 15,
          letterSpacing: 2,
        }}
      >
        CHAPITRE 2 — SAISON 3
      </div>
      <div
        style={{
          position: "absolute",
          right: 96,
          bottom: 27,
          color: "#8e9bb3",
          fontSize: 15,
          letterSpacing: 2,
        }}
      >
        APPLE SILICON + INTEL
      </div>
    </AbsoluteFill>
  );
};
