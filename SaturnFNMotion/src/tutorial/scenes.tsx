import React from "react";
import { AbsoluteFill, Easing, Img, Sequence, staticFile } from "remotion";
import { Video } from "@remotion/media";
import { Cursor, Grain, KineticLine, useTime, Vignette, WaveStroke } from "../film/primitives";
import { color, ease, font, lerp, prog, sec, waveLine, wavePath } from "../film/theme";
import type { Copy } from "./copy";
import {
  Caret,
  Keycap,
  MacWindow,
  mono,
  pointer,
  pressAt,
  Reveal,
  Ripple,
  SCENES,
  StepText,
  TerminalBody,
  useTyped,
} from "./ui";

const springy = Easing.bezier(0.34, 1.45, 0.64, 1);
const LOGO = "film/saturn-logo.png";

type P = { c: Copy };

/* ================================================================== */
/* Intro: what you need                                               */
/* ================================================================== */

const Check: React.FC<{ size?: number }> = ({ size = 30 }) => (
  <svg width={size} height={size} viewBox="0 0 30 30">
    <circle cx="15" cy="15" r="14" fill="rgba(127,214,194,0.16)" stroke={color.seafoam} strokeWidth="1.5" />
    <path d="M9 15.5 L13.2 19.5 L21 11" fill="none" stroke={color.seafoam} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Intro: React.FC<P> = ({ c }) => {
  const t = useTime();
  const lift = prog(t, 2.45, 0.9, ease.inOut);
  const level = lerp(1180, 860, prog(t, 0.1, 2.2, ease.out));
  return (
    <AbsoluteFill>
      <svg width={1920} height={1080} style={{ position: "absolute" }}>
        <defs>
          <linearGradient id="introSea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgba(127,214,194,0.16)" />
            <stop offset="1" stopColor="rgba(127,214,194,0)" />
          </linearGradient>
        </defs>
        <path d={wavePath(level, t * 1.1, "below")} fill="url(#introSea)" />
      </svg>
      <WaveStroke d={waveLine(level, t * 1.1)} opacity={0.7} />
      <AbsoluteFill
        style={{
          transform: `translateY(${lerp(0, -170, lift)}px) scale(${lerp(1, 0.78, lift)})`,
          transformOrigin: "960px 470px",
        }}
      >
        <KineticLine
          words={c.intro.a.map((w, i) => ({ text: w, at: 0.3 + i * 0.16 }))}
          size={128}
          y={400}
          color={color.foam}
          weight={650}
        />
        <KineticLine
          words={c.intro.b.map((w, i) => ({
            text: w,
            at: 1.0 + i * 0.2,
            gradient: i === c.intro.b.length - 1 ? `linear-gradient(180deg, #bff3e6 0%, ${color.seafoam} 100%)` : undefined,
          }))}
          size={128}
          y={545}
          color={color.foam}
          weight={650}
        />
      </AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 560,
          display: "flex",
          justifyContent: "center",
          gap: 22,
        }}
      >
        {c.intro.needs.map((n, i) => {
          const a = prog(t, 2.95 + i * 0.16, 0.75, springy);
          const o = Math.min(1, prog(t, 2.95 + i * 0.16, 0.3));
          return (
            <div
              key={n}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                height: 76,
                padding: "0 32px 0 22px",
                borderRadius: 38,
                background: "rgba(232,243,241,0.07)",
                border: "1px solid rgba(232,243,241,0.14)",
                boxShadow: "0 20px 50px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.1)",
                backdropFilter: "blur(18px)",
                fontFamily: font.text,
                fontWeight: 550,
                fontSize: 29,
                letterSpacing: "-0.02em",
                color: color.foam,
                opacity: o,
                transform: `translateY(${(1 - a) * 40}px) scale(${lerp(0.85, 1, a)})`,
                filter: o < 1 ? `blur(${((1 - o) * 8).toFixed(2)}px)` : undefined,
              }}
            >
              <Check />
              {n}
            </div>
          );
        })}
      </div>
      <Reveal
        at={3.75}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 690,
          textAlign: "center",
          fontFamily: font.text,
          fontSize: 32,
          fontWeight: 500,
          color: color.silt,
          letterSpacing: "-0.01em",
        }}
      >
        {c.intro.once}
      </Reveal>
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 01 Terminal: Rosetta and free space                                */
/* ================================================================== */

const TermIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 64 64">
    <rect x="3" y="3" width="58" height="58" rx="14" fill="#1c2226" stroke="rgba(255,255,255,0.25)" strokeWidth="1.5" />
    <path d="M17 22 L27 31 L17 40" fill="none" stroke="#e8f3f1" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    <line x1="31" y1="41" x2="45" y2="41" stroke="#e8f3f1" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

const Magnifier: React.FC = () => (
  <svg width="34" height="34" viewBox="0 0 34 34">
    <circle cx="14" cy="14" r="10" fill="none" stroke="rgba(232,243,241,0.7)" strokeWidth="3" />
    <line x1="21.5" y1="21.5" x2="30" y2="30" stroke="rgba(232,243,241,0.7)" strokeWidth="3.4" strokeLinecap="round" />
  </svg>
);

const TERM = { x: 680, y: 190, w: 1140, h: 600 };

export const Prep: React.FC<P> = ({ c }) => {
  const t = useTime();
  const spot = useTyped("spotlight");
  const sIn = prog(t, 0.6, 0.45, ease.out);
  const sOut = prog(t, spot.enter + 0.05, 0.35, ease.in);
  const keys = prog(t, 0.15, 0.5, springy);
  const keysOut = prog(t, 0.95, 0.35, ease.in);
  const down = pressAt(t, 0.55);
  const win = prog(t, spot.enter + 0.15, 0.75, ease.out);
  const SPOT_CY = 430;
  const SPOT_CX = TERM.x + TERM.w / 2;
  return (
    <AbsoluteFill>
      <StepText n={1} label={c.step} title={c.prep.title} captions={c.prep.captions} />

      {keysOut < 1 ? (
        <div
          style={{
            position: "absolute",
            left: SPOT_CX,
            top: 250,
            display: "flex",
            alignItems: "center",
            gap: 22,
            transform: `translateX(-50%) scale(${lerp(0.8, 1, keys)})`,
            opacity: Math.min(1, keys * 2) * (1 - keysOut),
            fontFamily: font.text,
            fontSize: 40,
            color: color.silt,
          }}
        >
          <Keycap label={c.prep.keys[0]} down={down} />
          +
          <Keycap label={c.prep.keys[1]} down={down} wide />
        </div>
      ) : null}

      {sIn > 0 && sOut < 1 ? (
        <div
          style={{
            position: "absolute",
            left: SPOT_CX - 400,
            top: SPOT_CY - 44,
            width: 800,
            borderRadius: 26,
            overflow: "hidden",
            background: "rgba(20,40,47,0.82)",
            border: "1px solid rgba(232,243,241,0.16)",
            boxShadow: "0 40px 90px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.12)",
            backdropFilter: "blur(30px) saturate(1.4)",
            opacity: Math.min(1, sIn * 1.5) * (1 - sOut),
            transform: `scale(${lerp(0.94, 1, sIn) * lerp(1, 0.9, sOut)})`,
            filter: sOut > 0 ? `blur(${(sOut * 10).toFixed(2)}px)` : undefined,
          }}
        >
          <div style={{ height: 88, display: "flex", alignItems: "center", gap: 18, padding: "0 28px" }}>
            <Magnifier />
            <span style={{ fontFamily: font.text, fontSize: 40, fontWeight: 450, color: spot.text ? color.foam : "rgba(147,173,176,0.6)", letterSpacing: "-0.02em" }}>
              {spot.text || c.prep.spotlightHint}
            </span>
            {spot.text ? <Caret solid={spot.typing} h={40} c={color.foam} /> : null}
          </div>
          {spot.text.length >= 3 ? (
            <div style={{ borderTop: "1px solid rgba(232,243,241,0.1)", padding: 12 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  height: 70,
                  padding: "0 16px",
                  borderRadius: 14,
                  background: "rgba(127,214,194,0.22)",
                  fontFamily: font.text,
                  fontSize: 30,
                  fontWeight: 600,
                  color: color.foam,
                }}
              >
                <TermIcon size={46} />
                Terminal
                <span style={{ fontWeight: 400, color: color.silt, fontSize: 24 }}>— {c.prep.result}</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {win > 0 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            opacity: Math.min(1, win * 1.6),
            transform: `scale(${lerp(0.7, 1, win)})`,
            transformOrigin: `${SPOT_CX}px ${SPOT_CY}px`,
          }}
        >
          <MacWindow {...TERM} title="Terminal — zsh">
            <TerminalBody
              first={spot.enter + 0.6}
              cmds={[
                { id: "uname", out: [{ text: "arm64", dt: 0.16, tone: "plain", mark: [0, 5] }] },
                {
                  id: "rosetta",
                  out: [
                    {
                      text: "By using the agreetolicense option, you are agreeing that you have run this tool with the license only option and have read and agreed to the terms.",
                      dt: 0.25,
                      tone: "dim",
                    },
                    { text: "Install of Rosetta 2 finished successfully", dt: 1.25, tone: "ok" },
                  ],
                },
                {
                  id: "df",
                  out: [
                    { text: "Filesystem        Size    Used   Avail Capacity iused ifree %iused  Mounted on", dt: 0.14, tone: "dim" },
                    { text: "/dev/disk3s1s1   460Gi   210Gi   238Gi    47%    1.2M  2.5G    0%   /", dt: 0.2, mark: [33, 38] },
                  ],
                },
              ]}
            />
          </MacWindow>
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 02 Download: website, then drag into Applications                  */
/* ================================================================== */

const Lock: React.FC = () => (
  <svg width="18" height="22" viewBox="0 0 18 22">
    <rect x="1.5" y="9" width="15" height="11.5" rx="3" fill="rgba(232,243,241,0.55)" />
    <path d="M4.5 9 V6.5 a4.5 4.5 0 0 1 9 0 V9" fill="none" stroke="rgba(232,243,241,0.55)" strokeWidth="2.2" />
  </svg>
);

const DownArrow: React.FC<{ c?: string; size?: number }> = ({ c = color.abyss, size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 26 26">
    <path d="M13 3 V18 M6 11.5 L13 18.5 L20 11.5 M5 23 H21" fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Folder: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size * 0.82} viewBox="0 0 120 98">
    <defs>
      <linearGradient id="fold" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#7cc8f4" />
        <stop offset="1" stopColor="#3d9ae0" />
      </linearGradient>
    </defs>
    <path d="M6 14 a8 8 0 0 1 8 -8 h30 l10 10 h52 a8 8 0 0 1 8 8 v8 H6 Z" fill="#5aaee8" />
    <rect x="4" y="24" width="112" height="70" rx="9" fill="url(#fold)" />
    <g stroke="rgba(15,60,100,0.55)" strokeWidth="4.5" strokeLinecap="round" fill="none">
      <path d="M48 76 L60 44 L72 76" />
      <path d="M52 66 H68" />
    </g>
  </svg>
);

const BROWSER = { x: 680, y: 190, w: 1140, h: 640 };
const DMG = { x: 800, y: 250, w: 920, h: 500 };
const ICON_A = { x: DMG.x + 250, y: DMG.y + 58 + 190 };
const ICON_B = { x: DMG.x + DMG.w - 250, y: DMG.y + 58 + 190 };
const BUTTON = { x: BROWSER.x + BROWSER.w / 2, y: BROWSER.y + 58 + 445 };

export const Download: React.FC<P> = ({ c }) => {
  const t = useTime();
  const url = useTyped("url");
  const page = prog(t, url.enter + 0.1, 0.6, ease.out);
  const bOut = prog(t, 3.6, 0.45, ease.in);
  const dIn = prog(t, 3.85, 0.7, ease.out);
  const click1 = pressAt(t, 2.7);
  const dl = prog(t, 2.85, 0.75, ease.inOut);
  const grab = pressAt(t, 4.6);
  const dragging = t >= 4.6 && t < 6.0;
  const drop = prog(t, 6.0, 0.3, ease.in);
  const cur = pointer(t, [
    { t: 1.8, x: 1760, y: 960 },
    { t: 2.55, x: BUTTON.x + 18, y: BUTTON.y + 12 },
    { t: 3.7, x: BUTTON.x + 18, y: BUTTON.y + 12 },
    { t: 4.45, x: ICON_A.x + 14, y: ICON_A.y + 10 },
    { t: 4.75, x: ICON_A.x + 14, y: ICON_A.y + 10 },
    { t: 5.85, x: ICON_B.x + 14, y: ICON_B.y + 10 },
    { t: 7.0, x: ICON_B.x + 60, y: ICON_B.y + 120 },
  ]);
  const near = prog(t, 5.5, 0.3) * (1 - prog(t, 6.15, 0.3));
  const done = prog(t, 6.15, 0.6, springy);
  const showCursor = t > 1.8 && t < 7.4 && !(t > 3.55 && t < 3.95);
  return (
    <AbsoluteFill>
      <StepText n={2} label={c.step} title={c.download.title} captions={c.download.captions} />

      {bOut < 1 ? (
        <div style={{ position: "absolute", inset: 0, opacity: 1 - bOut, filter: bOut > 0 ? `blur(${(bOut * 12).toFixed(2)}px)` : undefined, transform: `scale(${lerp(1, 0.95, bOut)})`, transformOrigin: "1250px 520px" }}>
          <MacWindow
            {...BROWSER}
            bar={
              <div
                style={{
                  flex: 1,
                  margin: "0 120px 0 60px",
                  height: 38,
                  borderRadius: 12,
                  background: "rgba(232,243,241,0.07)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 10,
                  fontFamily: font.text,
                  fontSize: 21,
                  color: color.foam,
                }}
              >
                <Lock />
                {url.text}
                {!url.done || t < url.enter ? <Caret solid={url.typing} h={22} c={color.foam} /> : null}
              </div>
            }
          >
            <div
              style={{
                position: "absolute",
                inset: 0,
                background: `radial-gradient(ellipse 80% 70% at 50% 100%, rgba(127,214,194,0.18), rgba(127,214,194,0) 70%), ${color.abyss}`,
                opacity: page,
              }}
            >
              <div style={{ position: "absolute", left: 0, right: 0, top: 90, display: "flex", flexDirection: "column", alignItems: "center", gap: 26, transform: `translateY(${(1 - page) * 20}px)` }}>
                <Img src={staticFile(LOGO)} style={{ width: 120, height: 120, borderRadius: 30, boxShadow: "0 20px 50px rgba(0,0,0,0.5)" }} />
                <div style={{ fontFamily: font.text, fontWeight: 700, fontSize: 66, letterSpacing: "-0.045em", color: color.foam }}>SaturnFN</div>
                <div style={{ fontFamily: font.text, fontSize: 27, color: color.silt, marginTop: -10 }}>{c.download.tagline}</div>
              </div>
              <div
                style={{
                  position: "absolute",
                  left: BUTTON.x - BROWSER.x,
                  top: BUTTON.y - BROWSER.y - 58,
                  transform: `translate(-50%, -50%) scale(${1 - click1 * 0.05})`,
                  height: 72,
                  padding: "0 40px",
                  borderRadius: 36,
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  background: color.foam,
                  color: color.abyss,
                  fontFamily: font.text,
                  fontWeight: 650,
                  fontSize: 28,
                  boxShadow: "0 16px 40px rgba(127,214,194,0.3)",
                  whiteSpace: "nowrap",
                }}
              >
                <DownArrow />
                {c.download.button}
              </div>
              {dl > 0 ? (
                <div
                  style={{
                    position: "absolute",
                    right: 28,
                    bottom: 28,
                    display: "flex",
                    alignItems: "center",
                    gap: 16,
                    height: 70,
                    padding: "0 24px 0 18px",
                    borderRadius: 18,
                    background: "rgba(232,243,241,0.08)",
                    border: "1px solid rgba(232,243,241,0.14)",
                    fontFamily: mono,
                    fontSize: 19,
                    color: color.foam,
                    opacity: Math.min(1, dl * 5),
                    transform: `translateY(${(1 - Math.min(1, dl * 4)) * 16}px)`,
                  }}
                >
                  <svg width="40" height="40" viewBox="0 0 40 40">
                    <circle cx="20" cy="20" r="16" fill="none" stroke="rgba(232,243,241,0.15)" strokeWidth="4" />
                    <circle cx="20" cy="20" r="16" fill="none" stroke={color.seafoam} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(dl * 100.5).toFixed(1)} 200`} transform="rotate(-90 20 20)" />
                    {dl >= 1 ? <path d="M13 20.5 L18 25 L27 15.5" fill="none" stroke={color.seafoam} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /> : null}
                  </svg>
                  SaturnFN-1.3.0-arena.35-arm64.dmg
                </div>
              ) : null}
            </div>
          </MacWindow>
        </div>
      ) : null}

      {dIn > 0 ? (
        <div style={{ position: "absolute", inset: 0, opacity: Math.min(1, dIn * 1.5), transform: `translateY(${(1 - dIn) * 60}px) scale(${lerp(0.94, 1, dIn)})`, transformOrigin: "1260px 500px" }}>
          <MacWindow {...DMG} title="SaturnFN">
            <div style={{ position: "absolute", inset: 0, background: "radial-gradient(ellipse 70% 80% at 50% 40%, rgba(127,214,194,0.12), rgba(127,214,194,0) 70%)" }} />
            <svg width={DMG.w} height={DMG.h - 58} style={{ position: "absolute", left: 0, top: 0 }}>
              <path d={`M${ICON_A.x - DMG.x + 110} 190 L${ICON_B.x - DMG.x - 110} 190`} stroke="rgba(232,243,241,0.3)" strokeWidth="3" strokeDasharray="2 12" strokeLinecap="round" />
              <path d={`M${ICON_B.x - DMG.x - 128} 176 L${ICON_B.x - DMG.x - 112} 190 L${ICON_B.x - DMG.x - 128} 204`} stroke="rgba(232,243,241,0.4)" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {[
              { p: ICON_A, label: "SaturnFN", node: <Img src={staticFile(LOGO)} style={{ width: 150, height: 150, borderRadius: 34, opacity: dragging || drop > 0 ? 0.35 : 1 }} /> },
              { p: ICON_B, label: "Applications", node: <div style={{ transform: `scale(${1 + near * 0.1 + Math.sin(done * Math.PI) * 0.06})` }}><Folder size={160} /></div> },
            ].map(({ p, label, node }) => (
              <div key={label} style={{ position: "absolute", left: p.x - DMG.x - 110, top: 190 - 100, width: 220, display: "flex", flexDirection: "column", alignItems: "center", gap: 16 }}>
                <div style={{ height: 150, display: "flex", alignItems: "center" }}>{node}</div>
                <div style={{ fontFamily: font.text, fontSize: 23, fontWeight: 500, color: color.foam }}>{label}</div>
              </div>
            ))}
            {done > 0 ? (
              <div style={{ position: "absolute", left: ICON_B.x - DMG.x, top: 360, transform: `translateX(-50%) scale(${lerp(0.6, 1, done)})`, opacity: Math.min(1, done * 2), display: "flex", alignItems: "center", gap: 10, height: 48, padding: "0 20px 0 12px", borderRadius: 24, background: "rgba(127,214,194,0.16)", fontFamily: font.text, fontSize: 22, fontWeight: 600, color: color.seafoam }}>
                <Check size={26} />
                {c.download.copied}
              </div>
            ) : null}
          </MacWindow>
          {dragging || (drop > 0 && drop < 1) ? (
            <Img
              src={staticFile(LOGO)}
              style={{
                position: "absolute",
                left: cur.x - 14 - 75,
                top: cur.y - 10 - 75 - 34,
                width: 150,
                height: 150,
                borderRadius: 34,
                opacity: 0.85 * (1 - drop),
                transform: `scale(${(1.06 - grab * 0.04) * lerp(1, 0.3, drop)})`,
                boxShadow: "0 30px 60px rgba(0,0,0,0.5)",
              }}
            />
          ) : null}
        </div>
      ) : null}

      <Ripple x={BUTTON.x} y={BUTTON.y} at={2.7} />
      {showCursor ? <Cursor x={cur.x} y={cur.y} scale={1 - Math.max(click1, grab) * 0.15} opacity={Math.min(1, (t - 1.8) * 4)} /> : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 03 Allow: quarantine off, open the launcher                         */
/* ================================================================== */

export const Allow: React.FC<P> = ({ c }) => {
  const t = useTime();
  const win = prog(t, 0.15, 0.7, ease.out);
  const open = useTyped("open");
  const app = prog(t, open.enter + 0.35, 0.95, ease.out);
  return (
    <AbsoluteFill>
      <StepText n={3} label={c.step} title={c.allow.title} captions={c.allow.captions} />
      <div style={{ position: "absolute", inset: 0, opacity: win * (1 - app * 0.45), transform: `translateY(${(1 - win) * 40}px)`, filter: app > 0 ? `blur(${(app * 3).toFixed(2)}px)` : undefined }}>
        <MacWindow x={680} y={210} w={1140} h={380} title="Terminal — zsh">
          <TerminalBody first={0.35} cmds={[{ id: "xattr" }, { id: "open" }]} />
        </MacWindow>
      </div>
      {app > 0 ? (
        <div
          style={{
            position: "absolute",
            left: 930,
            top: 330,
            width: 880,
            height: 550,
            borderRadius: 16,
            overflow: "hidden",
            opacity: Math.min(1, app * 1.8),
            transform: `translateY(${(1 - app) * 160}px) scale(${lerp(0.86, 1, app)})`,
            boxShadow: "0 0 0 1px rgba(232,243,241,0.14), 0 60px 120px -20px rgba(0,0,0,0.75)",
          }}
        >
          <Img src={staticFile("film/launcher-home.jpg")} style={{ width: "100%", height: "100%" }} />
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 04 Account: invitation code, sign-up                                */
/* ================================================================== */

const ChatIcon: React.FC = () => (
  <svg width="54" height="54" viewBox="0 0 54 54">
    <rect width="54" height="54" rx="15" fill="#5865F2" />
    <path d="M14 18 h26 a4 4 0 0 1 4 4 v12 a4 4 0 0 1 -4 4 h-14 l-7 6 v-6 h-5 a4 4 0 0 1 -4 -4 v-12 a4 4 0 0 1 4 -4 z" fill="#fff" />
  </svg>
);

const FORM = { x: 880, y: 170, w: 800, h: 700 };

export const Account: React.FC<P> = ({ c }) => {
  const t = useTime();
  const card = prog(t, 0.35, 0.7, springy);
  const cardOut = prog(t, 2.15, 0.4, ease.in);
  const dm = prog(t, 1.15, 0.6, springy);
  const form = prog(t, 2.25, 0.7, ease.out);
  const fields = prog(t, 2.75, 0.6, ease.out);
  const code = useTyped("code");
  const name = useTyped("name");
  const pass = useTyped("password");
  const choice = { x: FORM.x + FORM.w / 2, y: FORM.y + 58 + 330 };
  const submit = { x: FORM.x + FORM.w / 2, y: FORM.y + 58 + 540 };
  const cur = pointer(t, [
    { t: 1.9, x: 1780, y: 980 },
    { t: 2.45, x: choice.x + 16, y: choice.y + 10 },
    { t: 2.9, x: choice.x + 16, y: choice.y + 10 },
    { t: 3.4, x: 1760, y: 880 },
    { t: 5.2, x: 1760, y: 880 },
    { t: 5.7, x: submit.x + 16, y: submit.y + 10 },
  ]);
  const ok = prog(t, 6.0, 0.6, springy);
  const field = (label: string, value: string, active: boolean, typing: boolean, i: number) => (
    <div key={label} style={{ opacity: Math.min(1, fields * 1.5), transform: `translateY(${(1 - fields) * (20 + i * 14)}px)` }}>
      <div style={{ fontFamily: font.text, fontSize: 20, fontWeight: 600, color: color.silt, marginBottom: 10 }}>{label}</div>
      <div
        style={{
          height: 64,
          borderRadius: 14,
          display: "flex",
          alignItems: "center",
          padding: "0 20px",
          background: "rgba(232,243,241,0.06)",
          border: `1.5px solid ${active ? "rgba(127,214,194,0.8)" : "rgba(232,243,241,0.12)"}`,
          boxShadow: active ? "0 0 0 5px rgba(127,214,194,0.14)" : undefined,
          fontFamily: font.text,
          fontSize: 27,
          fontWeight: 500,
          letterSpacing: value.startsWith("•") ? "0.12em" : "-0.01em",
          color: color.foam,
        }}
      >
        {value}
        {active ? <Caret solid={typing} h={30} c={color.seafoam} /> : null}
      </div>
    </div>
  );
  const focus = t < code.enter ? 0 : t < name.enter ? 1 : t < pass.enter ? 2 : -1;
  return (
    <AbsoluteFill>
      <StepText n={4} label={c.step} title={c.account.title} captions={c.account.captions} />

      {card > 0 && cardOut < 1 ? (
        <div
          style={{
            position: "absolute",
            left: 900,
            top: 280,
            width: 740,
            opacity: Math.min(1, card * 2) * (1 - cardOut),
            transform: `translateY(${(1 - card) * 40}px) scale(${lerp(0.92, 1, card) * lerp(1, 0.94, cardOut)})`,
            filter: cardOut > 0 ? `blur(${(cardOut * 12).toFixed(2)}px)` : undefined,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 20, padding: "26px 30px", borderRadius: 26, background: "rgba(232,243,241,0.07)", border: "1px solid rgba(232,243,241,0.14)", boxShadow: "0 40px 90px rgba(0,0,0,0.45)" }}>
            <ChatIcon />
            <div>
              <div style={{ fontFamily: mono, fontSize: 30, color: color.foam }}>discord.invalid/invite/example</div>
              <div style={{ fontFamily: font.text, fontSize: 24, color: color.silt, marginTop: 6 }}>#invitation-codes</div>
            </div>
          </div>
          {dm > 0 ? (
            <div style={{ marginTop: 22, marginLeft: 70, padding: "24px 30px", borderRadius: "26px 26px 26px 8px", background: "rgba(88,101,242,0.22)", border: "1px solid rgba(140,150,255,0.3)", opacity: Math.min(1, dm * 2), transform: `translateY(${(1 - dm) * 30}px) scale(${lerp(0.9, 1, dm)})`, transformOrigin: "0 0" }}>
              <div style={{ fontFamily: font.text, fontSize: 22, color: color.silt }}>{c.account.dm}</div>
              <div style={{ fontFamily: mono, fontSize: 40, letterSpacing: "0.12em", color: color.foam, marginTop: 10 }}>••••-••••</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {form > 0 ? (
        <div style={{ position: "absolute", inset: 0, opacity: Math.min(1, form * 1.5), transform: `translateY(${(1 - form) * 60}px)` }}>
          <MacWindow {...FORM} title="SaturnFN">
            <div style={{ position: "absolute", inset: 0, background: `radial-gradient(ellipse 80% 60% at 50% 0%, rgba(127,214,194,0.12), rgba(127,214,194,0) 70%)` }} />
            <div style={{ position: "absolute", left: 0, right: 0, top: 46, display: "flex", flexDirection: "column", alignItems: "center", gap: 18 }}>
              <Img src={staticFile(LOGO)} style={{ width: 84, height: 84, borderRadius: 22 }} />
              <div style={{ fontFamily: font.text, fontWeight: 650, fontSize: 38, letterSpacing: "-0.03em", color: color.foam }}>{c.account.form}</div>
            </div>
            {t < 2.75 ? (
              <div style={{ position: "absolute", left: choice.x - FORM.x, top: choice.y - FORM.y - 58, transform: `translate(-50%, -50%) scale(${1 - pressAt(t, 2.55) * 0.05})`, height: 74, padding: "0 44px", borderRadius: 18, display: "flex", alignItems: "center", background: "rgba(127,214,194,0.18)", border: "1.5px solid rgba(127,214,194,0.6)", fontFamily: font.text, fontWeight: 600, fontSize: 28, color: color.foam, whiteSpace: "nowrap" }}>
                {c.account.form}
              </div>
            ) : (
              <div style={{ position: "absolute", left: 90, right: 90, top: 200, display: "flex", flexDirection: "column", gap: 22 }}>
                {field(c.account.fields[0], code.text, focus === 0, code.typing, 0)}
                {field(c.account.fields[1], name.text, focus === 1, name.typing, 1)}
                {field(c.account.fields[2], pass.text, focus === 2, pass.typing, 2)}
              </div>
            )}
            {fields > 0 ? (
              <div
                style={{
                  position: "absolute",
                  left: submit.x - FORM.x,
                  top: submit.y - FORM.y - 58,
                  transform: `translate(-50%, -50%) scale(${1 - pressAt(t, 5.8) * 0.05})`,
                  height: 72,
                  minWidth: 380,
                  padding: "0 40px",
                  borderRadius: 18,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 12,
                  background: ok > 0 ? `rgba(127,214,194,${lerp(1, 0.2, Math.min(1, ok))})` : color.seafoam,
                  color: ok > 0.5 ? color.seafoam : color.abyss,
                  fontFamily: font.text,
                  fontWeight: 650,
                  fontSize: 27,
                  opacity: Math.min(1, fields * 1.5),
                  whiteSpace: "nowrap",
                }}
              >
                {ok > 0.5 ? <Check size={30} /> : null}
                {ok > 0.5 ? c.account.welcome : c.account.submit}
              </div>
            ) : null}
          </MacWindow>
        </div>
      ) : null}
      <Ripple x={choice.x} y={choice.y} at={2.55} />
      <Ripple x={submit.x} y={submit.y} at={5.8} c="127,214,194" />
      {t > 1.9 && t < 6.9 ? <Cursor x={cur.x} y={cur.y} scale={1 - Math.max(pressAt(t, 2.55), pressAt(t, 5.8)) * 0.15} opacity={Math.min(1, (t - 1.9) * 4) * (1 - prog(t, 6.5, 0.3))} /> : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 05 The game: download 13.40 or import it                            */
/* ================================================================== */

const LIB = { x: 680, y: 170, w: 1140, h: 712 };

export const Game: React.FC<P> = ({ c }) => {
  const t = useTime();
  const win = prog(t, 0.15, 0.7, ease.out);
  const cards = prog(t, 0.55, 0.7, ease.out);
  const pick = pressAt(t, 1.6);
  const bar = prog(t, 1.85, 2.2, ease.inOut);
  const real = prog(t, 4.25, 0.6, ease.inOut);
  const ring = prog(t, 4.8, 0.6, ease.out);
  const CARD_W = 500;
  const cardA = { x: LIB.x + 50 + CARD_W / 2, y: LIB.y + 58 + 300 + 110 };
  const cur = pointer(t, [
    { t: 0.9, x: 1780, y: 990 },
    { t: 1.5, x: cardA.x + 40, y: cardA.y + 30 },
    { t: 2.2, x: cardA.x + 40, y: cardA.y + 30 },
    { t: 3.0, x: 1790, y: 1000 },
  ]);
  const k = LIB.w / 1920;
  return (
    <AbsoluteFill>
      <StepText n={5} label={c.step} title={c.game.title} captions={c.game.captions} />
      <div style={{ position: "absolute", inset: 0, opacity: win, transform: `translateY(${(1 - win) * 40}px)` }}>
        <MacWindow {...LIB} style={{ opacity: 1 - real }}>
          <div style={{ position: "absolute", left: 40, right: 40, top: 30, height: 230, borderRadius: 22, overflow: "hidden" }}>
            <Img src={staticFile("film/wall/season-keyart.jpg")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(90deg, rgba(4,18,26,0.85), rgba(4,18,26,0.1) 70%)" }} />
            <div style={{ position: "absolute", left: 40, top: 70, fontFamily: font.display, fontWeight: 800, fontSize: 84, color: "#fff", letterSpacing: "-0.01em", lineHeight: 1 }}>FORTNITE</div>
            <div style={{ position: "absolute", left: 42, top: 160, fontFamily: font.text, fontSize: 24, color: "rgba(255,255,255,0.8)" }}>Chapter 2 · Season 3 · 13.40</div>
          </div>
          {[
            { title: c.game.download, sub: c.game.downloadSub, tag: c.game.easiest },
            { title: c.game.have, sub: c.game.haveSub },
          ].map((card, i) => {
            const a = Math.min(1, cards * 1.5 - i * 0.25);
            const active = i === 0 && t >= 1.6;
            return (
              <div
                key={card.title}
                style={{
                  position: "absolute",
                  left: 50 + i * (CARD_W + 40),
                  top: 300,
                  width: CARD_W,
                  height: 220,
                  borderRadius: 22,
                  padding: "28px 30px",
                  boxSizing: "border-box",
                  background: active ? "rgba(127,214,194,0.1)" : "rgba(232,243,241,0.05)",
                  border: `1.5px solid ${active ? "rgba(127,214,194,0.7)" : "rgba(232,243,241,0.12)"}`,
                  opacity: Math.max(0, a) * (i === 1 && t > 1.6 ? lerp(1, 0.45, prog(t, 1.6, 0.4)) : 1),
                  transform: `translateY(${(1 - Math.max(0, a)) * 30}px) scale(${i === 0 ? 1 - pick * 0.03 : 1})`,
                }}
              >
                {card.tag ? (
                  <div style={{ display: "inline-flex", height: 34, alignItems: "center", padding: "0 14px", borderRadius: 17, background: "rgba(127,214,194,0.18)", fontFamily: font.text, fontSize: 18, fontWeight: 650, color: color.seafoam, marginBottom: 16 }}>
                    {card.tag}
                  </div>
                ) : (
                  <div style={{ height: 50 }} />
                )}
                <div style={{ fontFamily: font.text, fontWeight: 650, fontSize: 34, letterSpacing: "-0.03em", color: color.foam }}>{card.title}</div>
                {i === 0 && t >= 1.85 ? (
                  <div style={{ marginTop: 20 }}>
                    <div style={{ height: 10, borderRadius: 5, background: "rgba(232,243,241,0.12)", overflow: "hidden" }}>
                      <div style={{ width: `${bar * 100}%`, height: "100%", borderRadius: 5, background: color.seafoam, boxShadow: "0 0 14px rgba(127,214,194,0.7)" }} />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, fontFamily: font.text, fontSize: 21, color: color.silt }}>
                      <span style={{ fontVariantNumeric: "tabular-nums", color: color.foam }}>
                        {bar >= 1 ? <span style={{ color: color.seafoam }}>✓ </span> : null}
                        {Math.round(52 * bar)} / 52 {c.game.downloadSub.includes("Go") ? "Go" : "GB"}
                      </span>
                      <span>⏩ {c.game.fast}</span>
                    </div>
                  </div>
                ) : (
                  <div style={{ marginTop: 12, fontFamily: font.text, fontSize: 22, color: color.silt, lineHeight: 1.35 }}>{card.sub}</div>
                )}
              </div>
            );
          })}
        </MacWindow>
        {real > 0 ? (
          <div style={{ position: "absolute", left: LIB.x, top: LIB.y, width: LIB.w, height: LIB.w * (1200 / 1920), borderRadius: 18, overflow: "hidden", opacity: real, boxShadow: "0 0 0 1px rgba(232,243,241,0.14), 0 60px 120px -30px rgba(0,0,0,0.7)" }}>
            <Img src={staticFile("film/wall/launcher-library.jpg")} style={{ width: "100%", height: "100%" }} />
          </div>
        ) : null}
        {ring > 0 ? (
          <div
            style={{
              position: "absolute",
              left: LIB.x + 270 * k - 6,
              top: LIB.y + 612 * k - 6,
              width: 1492 * k + 12,
              height: 74 * k + 12,
              borderRadius: 14,
              border: `2.5px solid rgba(127,214,194,${ring})`,
              boxShadow: `0 0 ${30 * ring}px rgba(127,214,194,${0.5 * ring})`,
              transform: `scale(${lerp(1.06, 1, ring)})`,
            }}
          />
        ) : null}
      </div>
      <Ripple x={cardA.x + 24} y={cardA.y + 20} at={1.6} c="127,214,194" />
      {t > 0.9 && t < 3.1 ? <Cursor x={cur.x} y={cur.y} scale={1 - pick * 0.15} opacity={Math.min(1, (t - 0.9) * 4) * (1 - prog(t, 2.7, 0.3))} /> : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* 06 Play: push into PLAY, flood, modes, gameplay                     */
/* ================================================================== */

const SRC_W = 1440;
const SRC_H = 900;
const PLAY_BTN = { x: 1100, y: 720, w: 283.5, h: 65.5, r: 10 };
const WIN_W = 1180;
const WIN_H = (WIN_W * SRC_H) / SRC_W;
const WIN_X = 960 - WIN_W / 2;
const WIN_Y = 600 - WIN_H / 2;
const KK = WIN_W / SRC_W;
const BTN = { x: WIN_X + PLAY_BTN.x * KK, y: WIN_Y + PLAY_BTN.y * KK, w: PLAY_BTN.w * KK, h: PLAY_BTN.h * KK, r: PLAY_BTN.r * KK };
const BCX = BTN.x + BTN.w / 2;
const BCY = BTN.y + BTN.h / 2;
const ZOOM = 2.3;
const FOCUS = { x: 960, y: 560 };

export const Play: React.FC<P> = ({ c }) => {
  const t = useTime();
  const lift = prog(t, 0.25, 0.9, ease.out);
  const push = prog(t, 1.15, 1.2, ease.inOut);
  const s = lerp(1, ZOOM, push);
  const px = lerp(BCX, FOCUS.x, push);
  const py = lerp(BCY, FOCUS.y, push);
  const press = pressAt(t, 2.7);
  const flood = prog(t, 2.95, 0.6, ease.inOut);
  const reveal = prog(t, 3.55, 0.7, ease.out);
  const cut = 5.6;
  const cur = pointer(t, [
    { t: 1.6, x: 1700, y: 1000 },
    { t: 2.55, x: FOCUS.x + 26, y: FOCUS.y + 16 },
  ]);
  const fw = lerp(BTN.w * ZOOM, 1928, flood);
  const fh = lerp(BTN.h * ZOOM, 1088, flood);
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {flood < 1 ? (
        <>
          <AbsoluteFill style={{ transform: `translateY(${lerp(0, -40, push)}px)` }}>
            <KineticLine words={c.play.line.map((w, i) => ({ text: w, at: 0.15 + i * 0.15, color: i === c.play.line.length - 1 ? color.buoy : undefined }))} size={96} y={150} color={color.foam} weight={650} exitAt={1.3} exitDuration={0.4} />
          </AbsoluteFill>
          <AbsoluteFill style={{ transformOrigin: "0 0", transform: `translate(${px - BCX * s}px, ${py - BCY * s}px) scale(${s})` }}>
            <div
              style={{
                position: "absolute",
                left: WIN_X,
                top: WIN_Y,
                width: WIN_W,
                height: WIN_H,
                borderRadius: 18,
                overflow: "hidden",
                opacity: Math.min(1, lift * 2),
                transform: `translateY(${(1 - lift) * 300}px) scale(${lerp(0.92, 1, lift)})`,
                boxShadow: "0 0 0 1px rgba(232,243,241,0.14), 0 60px 120px -20px rgba(0,0,0,0.7)",
              }}
            >
              <Img src={staticFile("film/launcher-home.jpg")} style={{ width: "100%", height: "100%" }} />
            </div>
            {push > 0.5 ? (
              <div style={{ position: "absolute", left: BTN.x, top: BTN.y, width: BTN.w, height: BTN.h, borderRadius: BTN.r, overflow: "hidden", transform: `scale(${1 - press * 0.045})`, boxShadow: `0 ${lerp(10, 3, press)}px ${lerp(24, 8, press)}px rgba(255,122,51,${0.35 + press * 0.2})` }}>
                <Img src={staticFile("film/launcher-home.jpg")} style={{ position: "absolute", width: WIN_W, height: WIN_H, left: -PLAY_BTN.x * KK, top: -PLAY_BTN.y * KK, maxWidth: "none", filter: `brightness(${1 + press * 0.12})` }} />
              </div>
            ) : null}
          </AbsoluteFill>
          <Ripple x={FOCUS.x + 26} y={FOCUS.y + 16} at={2.72} />
          {t > 1.6 ? <Cursor x={cur.x} y={cur.y} scale={1 - press * 0.16} opacity={Math.min(1, (t - 1.6) * 4) * (1 - flood * 5)} /> : null}
        </>
      ) : null}

      {/* The game under the orange: modes, then a real match. */}
      {reveal > 0 && t < cut ? (
        <AbsoluteFill style={{ transform: `scale(${lerp(1.12, 1.02, reveal) + (t - 3.55) * 0.012})` }}>
          <Img src={staticFile("film/wall/game-modes.jpg")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          <AbsoluteFill style={{ background: "linear-gradient(0deg, rgba(4,18,26,0.85), rgba(4,18,26,0) 45%)" }} />
        </AbsoluteFill>
      ) : null}
      {reveal > 0 && t < cut ? (
        <>
          <Reveal at={3.85} style={{ position: "absolute", left: 120, top: 800, fontFamily: font.text, fontWeight: 650, fontSize: 70, letterSpacing: "-0.04em", color: "#fff" }}>
            {c.play.modes}
          </Reveal>
          <div style={{ position: "absolute", left: 120, top: 905, display: "flex", gap: 14 }}>
            {c.play.modeNames.map((m, i) => {
              const a = prog(t, 4.1 + i * 0.1, 0.6, springy);
              return (
                <div key={m} style={{ height: 58, padding: "0 28px", borderRadius: 29, display: "flex", alignItems: "center", background: i === 3 ? color.foam : "rgba(255,255,255,0.14)", color: i === 3 ? color.abyss : "#fff", border: "1px solid rgba(255,255,255,0.25)", backdropFilter: "blur(16px)", fontFamily: font.text, fontWeight: 600, fontSize: 26, opacity: Math.min(1, a * 2), transform: `translateY(${(1 - a) * 24}px)` }}>
                  {m}
                </div>
              );
            })}
          </div>
        </>
      ) : null}
      <Sequence from={sec(cut)} layout="none">
        <AbsoluteFill style={{ transform: `scale(${1.08 + (t - cut) * 0.015})` }}>
          <Video src={staticFile("film/clips/game-0988.mp4")} trimBefore={sec(0.9)} muted objectFit="cover" style={{ width: "100%", height: "100%" }} />
        </AbsoluteFill>
        <AbsoluteFill style={{ background: "radial-gradient(ellipse 70% 60% at 50% 50%, rgba(4,18,26,0) 50%, rgba(4,18,26,0.6) 100%)" }} />
        <AbsoluteFill style={{ background: "#fff", opacity: 0.35 * (1 - prog(t, cut, 0.35, ease.out)), mixBlendMode: "screen" }} />
        <KineticLine words={[{ text: c.play.drop, at: 0.3 }]} size={84} y={930} color="#fff" weight={650} shadow="0 6px 40px rgba(0,0,0,0.5)" />
      </Sequence>

      {flood > 0 ? (
        <div
          style={{
            position: "absolute",
            left: lerp(FOCUS.x, 960, flood) - fw / 2,
            top: lerp(FOCUS.y, 540, flood) - fh / 2,
            width: fw,
            height: fh,
            borderRadius: lerp(BTN.r * ZOOM, 0, flood),
            background: `linear-gradient(160deg, #ff8a45, ${color.buoy} 50%, #f2661f)`,
            opacity: 1 - reveal,
          }}
        />
      ) : null}
      {flood > 0 ? <Grain opacity={0.05} blend="soft-light" /> : null}
    </AbsoluteFill>
  );
};

/* ================================================================== */
/* Outro                                                               */
/* ================================================================== */

export const Outro: React.FC<P> = ({ c }) => {
  const t = useTime();
  const level = lerp(1150, 700, prog(t, 0, 1.4, ease.out));
  const logo = prog(t, 0.2, 0.9, springy);
  return (
    <AbsoluteFill>
      <svg width={1920} height={1080} style={{ position: "absolute" }}>
        <defs>
          <linearGradient id="outroSea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgba(127,214,194,0.18)" />
            <stop offset="1" stopColor="rgba(127,214,194,0)" />
          </linearGradient>
        </defs>
        <path d={wavePath(level, t * 1.1, "below")} fill="url(#outroSea)" />
      </svg>
      <WaveStroke d={waveLine(level, t * 1.1)} opacity={0.7} />
      <div style={{ position: "absolute", left: 0, right: 0, top: 220, display: "flex", justifyContent: "center", alignItems: "center", gap: 30, opacity: Math.min(1, logo * 2), transform: `translateY(${(1 - logo) * 40}px)` }}>
        <Img src={staticFile(LOGO)} style={{ width: 130, height: 130, borderRadius: 32, boxShadow: "0 0 0 1.5px rgba(127,214,194,0.18), 0 24px 60px rgba(0,0,0,0.45)" }} />
        <div style={{ fontFamily: font.text, fontWeight: 700, fontSize: 96, letterSpacing: "-0.05em", color: color.foam }}>SaturnFN</div>
      </div>
      <KineticLine words={c.outro.line.map((w, i) => ({ text: w, at: 0.7 + i * 0.13, color: i === c.outro.line.length - 1 ? color.seafoam : undefined }))} size={92} y={500} color={color.foam} weight={650} />
      <Reveal at={1.5} style={{ position: "absolute", left: 0, right: 0, top: 600, textAlign: "center", fontFamily: font.text, fontSize: 32, color: color.silt }}>
        {c.outro.help}
      </Reveal>
      <Reveal at={1.9} style={{ position: "absolute", left: 0, right: 0, top: 790, textAlign: "center", fontFamily: mono, fontSize: 26, color: color.foam }}>
        saturnfn.invalid
      </Reveal>
      <Reveal at={2.2} style={{ position: "absolute", left: 0, right: 0, top: 1010, textAlign: "center", fontFamily: font.text, fontSize: 17, color: "rgba(147,173,176,0.6)" }}>
        {c.outro.fine}
      </Reveal>
      <Vignette strength={0.3} />
    </AbsoluteFill>
  );
};

export const SCENE_COMPONENTS = { intro: Intro, prep: Prep, download: Download, allow: Allow, account: Account, game: Game, play: Play, outro: Outro };
export { SCENES };
