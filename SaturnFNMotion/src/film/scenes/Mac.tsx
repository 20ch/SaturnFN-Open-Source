import React from "react";
import { AbsoluteFill, Easing, Img, staticFile } from "remotion";
import { Cursor, Grain, KineticLine, useTime } from "../primitives";
import { color, ease, font, lerp, prog } from "../theme";

// The real launcher, captured at 2× (2880 × 1800) with its demo account.
const SHOT = "film/launcher-home.jpg";
const SRC_W = 1440;
const SRC_H = 900;
// PLAY button in the capture, in 1440 × 900 points.
const PLAY = { x: 1100, y: 720, w: 283.5, h: 65.5, r: 10 };

const WIN_W = 1180;
const WIN_H = (WIN_W * SRC_H) / SRC_W;
const WIN_X = 960 - WIN_W / 2;
const WIN_Y = 622 - WIN_H / 2;
const K = WIN_W / SRC_W;
const BTN = {
  x: WIN_X + PLAY.x * K,
  y: WIN_Y + PLAY.y * K,
  w: PLAY.w * K,
  h: PLAY.h * K,
  r: PLAY.r * K,
};
const BTN_CX = BTN.x + BTN.w / 2;
const BTN_CY = BTN.y + BTN.h / 2;
export const MAC_ZOOM = 2.5;
const FOCUS = { x: 960, y: 560 };
const springy = Easing.bezier(0.34, 1.45, 0.64, 1);

const Chip: React.FC<{
  x: number;
  y: number;
  at: number;
  out: number;
  label: string;
  icon: React.ReactNode;
}> = ({ x, y, at, out, label, icon }) => {
  const t = useTime();
  const a = prog(t, at, 0.7, springy);
  const e = prog(t, out, 0.35, ease.in);
  const o = Math.min(1, prog(t, at, 0.3)) * (1 - e);
  if (o <= 0) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y + Math.sin(t * 1.4 + x) * 4,
        transform: `translate(-50%, -50%) scale(${lerp(0.7, 1, a) * 1.25})`,
        display: "flex",
        alignItems: "center",
        gap: 14,
        height: 72,
        padding: "0 30px 0 22px",
        borderRadius: 36,
        background: "rgba(255,255,255,0.86)",
        border: "1px solid rgba(11,21,23,0.06)",
        boxShadow: "0 22px 50px rgba(11,21,23,0.16), inset 0 1px 0 #fff",
        backdropFilter: "blur(16px) saturate(1.4)",
        fontFamily: font.text,
        fontWeight: 600,
        fontSize: 30,
        letterSpacing: "-0.02em",
        color: color.ink,
        opacity: o,
        filter:
          a < 1 || e > 0
            ? `blur(${((1 - Math.min(1, a)) * 8 + e * 10).toFixed(2)}px)`
            : undefined,
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      {label}
    </div>
  );
};

const ChipIcon: React.FC = () => (
  <svg width="34" height="34" viewBox="0 0 34 34">
    <rect
      x="7"
      y="7"
      width="20"
      height="20"
      rx="5"
      fill="none"
      stroke={color.lagoon}
      strokeWidth="2.4"
    />
    <rect x="12.5" y="12.5" width="9" height="9" rx="2" fill={color.seafoam} />
    {[11, 17, 23].map((p) => (
      <g key={p} stroke={color.lagoon} strokeWidth="2.2" strokeLinecap="round">
        <line x1={p} y1="2.5" x2={p} y2="6" />
        <line x1={p} y1="28" x2={p} y2="31.5" />
        <line x1="2.5" y1={p} x2="6" y2={p} />
        <line x1="28" y1={p} x2="31.5" y2={p} />
      </g>
    ))}
  </svg>
);

/**
 * 13.0–18.6 s. Daylight. "Now on your Mac." The real launcher rises like a
 * product shot, the camera pushes into PLAY, a click, and the orange button
 * floods the frame.
 */
export const Mac: React.FC = () => {
  const t = useTime();
  const lift = prog(t, 1.3, 1.1, ease.out);
  const textUp = prog(t, 1.25, 0.95, ease.inOut);
  const tilt = lerp(38, 7, lift) * (1 - prog(t, 2.4, 1.0, ease.inOut));
  const push = prog(t, 3.2, 1.4, ease.inOut);
  const s = lerp(1, MAC_ZOOM, push);
  const px = lerp(BTN_CX, FOCUS.x, push);
  const py = lerp(BTN_CY, FOCUS.y, push);
  const tx = px - BTN_CX * s;
  const ty = py - BTN_CY * s;

  // Cursor glides in after the push, clicks, and the button gives a little.
  const glide = prog(t, 3.55, 0.95, ease.inOut);
  const cx = lerp(1660, FOCUS.x + 26, glide);
  const cy = lerp(1010, FOCUS.y + 16, glide) - Math.sin(glide * Math.PI) * 60;
  const press =
    prog(t, 4.6, 0.09, ease.out) * (1 - prog(t, 4.69, 0.22, ease.out));
  const ripple = prog(t, 4.62, 0.6, ease.out);
  const flood = prog(t, 4.86, 0.68, ease.inOut);

  // The flooding panel starts exactly on the button as it sits on screen.
  const bw = BTN.w * MAC_ZOOM;
  const bh = BTN.h * MAC_ZOOM;
  const fw = lerp(bw, 1928, flood);
  const fh = lerp(bh, 1088, flood);
  const fx = lerp(FOCUS.x, 960, flood) - fw / 2;
  const fy = lerp(FOCUS.y, 540, flood) - fh / 2;

  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 70% 55% at 50% 108%, rgba(127,214,194,0.38), rgba(127,214,194,0) 70%), radial-gradient(ellipse 60% 50% at 50% -10%, #ffffff, rgba(255,255,255,0) 70%), ${color.paper}`,
        }}
      />
      <AbsoluteFill
        style={{
          transform: `translateY(${lerp(0, -392, textUp)}px) scale(${lerp(1, 0.6, textUp)})`,
          transformOrigin: "960px 540px",
        }}
      >
        <KineticLine
          words={[
            { text: "Now", at: 0.15 },
            { text: "on", at: 0.32 },
            { text: "your", at: 0.47 },
            {
              text: "Mac.",
              at: 0.66,
              weight: 700,
              gradient: `linear-gradient(180deg, ${color.lagoon} 0%, #1f8f80 100%)`,
            },
          ]}
          size={138}
          y={540}
          color={color.ink}
          exitAt={3.05}
          exitDuration={0.4}
        />
      </AbsoluteFill>

      {/* Stage: the window, its reflection, the push into PLAY. */}
      <AbsoluteFill
        style={{
          transformOrigin: "0 0",
          transform: `translate(${tx}px, ${ty}px) scale(${s})`,
        }}
      >
        <AbsoluteFill
          style={{
            perspective: 2600,
            perspectiveOrigin: `960px ${WIN_Y + WIN_H}px`,
          }}
        >
          <div
            style={{
              position: "absolute",
              left: WIN_X,
              top: WIN_Y,
              width: WIN_W,
              height: WIN_H,
              transform: `translateY(${lerp(820, 0, lift)}px) rotateX(${tilt}deg) scale(${lerp(0.9, 1, lift)})`,
              transformOrigin: "50% 100%",
              opacity: Math.min(1, lift * 2.5),
            }}
          >
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: 18,
                overflow: "hidden",
                boxShadow:
                  "0 0 0 1px rgba(11,21,23,0.14), 0 50px 90px -20px rgba(6,22,29,0.45), 0 18px 36px rgba(6,22,29,0.18)",
                background: color.abyss,
              }}
            >
              <Img
                src={staticFile(SHOT)}
                style={{ width: "100%", height: "100%" }}
              />
              {/* Inner highlight along the top edge, like real glass. */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: 18,
                  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.22)",
                }}
              />
            </div>
            {/* Floor reflection. */}
            <div
              style={{
                position: "absolute",
                left: 0,
                top: WIN_H + 14,
                width: WIN_W,
                height: WIN_H * 0.32,
                overflow: "hidden",
                borderRadius: 18,
                opacity: 0.16 * (1 - push),
                WebkitMaskImage:
                  "linear-gradient(180deg, rgba(0,0,0,0.9), rgba(0,0,0,0) 85%)",
                maskImage:
                  "linear-gradient(180deg, rgba(0,0,0,0.9), rgba(0,0,0,0) 85%)",
              }}
            >
              <Img
                src={staticFile(SHOT)}
                style={{
                  width: WIN_W,
                  height: WIN_H,
                  transform: "scaleY(-1)",
                  transformOrigin: "50% 0",
                  marginTop: 0,
                  position: "absolute",
                  top: WIN_H,
                  left: 0,
                  filter: "blur(3px)",
                }}
              />
            </div>
          </div>
        </AbsoluteFill>
        {/* The real button, lifted out of the capture so it can be pressed. */}
        {push > 0.5 ? (
          <div
            style={{
              position: "absolute",
              left: BTN.x,
              top: BTN.y,
              width: BTN.w,
              height: BTN.h,
              borderRadius: BTN.r,
              overflow: "hidden",
              transform: `scale(${1 - press * 0.045})`,
              boxShadow: `0 ${lerp(10, 3, press)}px ${lerp(24, 8, press)}px rgba(255,122,51,${0.35 + press * 0.2})`,
            }}
          >
            <Img
              src={staticFile(SHOT)}
              style={{
                position: "absolute",
                width: WIN_W,
                height: WIN_H,
                left: -PLAY.x * K,
                top: -PLAY.y * K,
                maxWidth: "none",
                filter: `brightness(${1 + press * 0.12})`,
              }}
            />
          </div>
        ) : null}
      </AbsoluteFill>

      <Chip
        x={330}
        y={470}
        at={2.3}
        out={3.05}
        label="Apple silicon"
        icon={<ChipIcon />}
      />
      <Chip
        x={1610}
        y={640}
        at={2.48}
        out={3.1}
        label="Intel"
        icon={<ChipIcon />}
      />

      {ripple > 0 && ripple < 1 ? (
        <div
          style={{
            position: "absolute",
            left: FOCUS.x + 26 - ripple * 150,
            top: FOCUS.y + 16 - ripple * 150,
            width: ripple * 300,
            height: ripple * 300,
            borderRadius: "50%",
            border: `${lerp(6, 1, ripple)}px solid rgba(255,255,255,${0.75 * (1 - ripple)})`,
          }}
        />
      ) : null}
      {glide > 0 && flood < 0.2 ? (
        <Cursor
          x={cx}
          y={cy}
          scale={1 - press * 0.16}
          opacity={Math.min(1, glide * 4) * (1 - flood * 5)}
        />
      ) : null}

      {flood > 0 ? (
        <div
          style={{
            position: "absolute",
            left: fx,
            top: fy,
            width: fw,
            height: fh,
            borderRadius: lerp(BTN.r * MAC_ZOOM, 0, flood),
            background: `linear-gradient(160deg, #ff8a45, ${color.buoy} 50%, #f2661f)`,
          }}
        />
      ) : null}
      <Grain opacity={0.05} blend="soft-light" />
    </AbsoluteFill>
  );
};
