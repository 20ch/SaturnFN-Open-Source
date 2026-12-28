import { Audio, Video } from "@remotion/media";
import React from "react";
import { AbsoluteFill, Img, interpolate, Sequence, staticFile, useCurrentFrame } from "remotion";
import timing from "./vo-timing.json";
import {
  Badge,
  C,
  Captions,
  type Chunk,
  Clip,
  clamp,
  Entry,
  type Focus,
  fr,
  FPS,
  hash,
  LogoCard,
  PixelWipe,
  shake,
  Still,
  Sticker,
  TitleStack,
  usePop,
  W,
} from "./kit";

// "LateGame Arena is out on SaturnFN": a 9:16 short in the format the OG
// Fortnite servers post (Project Neo, Retrac). Voice-over drives the cut:
// every shot, title and sticker is placed on a fraction of its sentence, so
// the English and French versions share one edit.

export type Lang = "en" | "fr";
type Seg = { file: string; dur: number; words: { w: string; s: number; e: number }[] };

const LEAD = 0.34;
const GAP = 0.08;
const TAIL = 1.9;

export const layout = (lang: Lang) => {
  const segs = (timing as Record<Lang, Seg[]>)[lang];
  const starts: number[] = [];
  let t = LEAD;
  segs.forEach((s, i) => {
    if (i === 1) t += 0.04;
    if (i === 2) t += 0.14; // the beat drop after "No bus. No looting."
    starts.push(t);
    t += s.dur + GAP;
  });
  const total = starts[7] + segs[7].dur + TAIL;
  return { segs, starts, total };
};

export const adSeconds = (lang: Lang) => layout(lang).total;

/** Caption chunks: one word at a time, short words riding with the next. */
const chunksOf = (segs: Seg[], starts: number[]): Chunk[] => {
  const chunks: Chunk[] = [];
  segs.forEach((seg, i) => {
    // French puts a space before "!": glue lone punctuation to its word.
    const merged: Seg["words"] = [];
    for (const w of seg.words) {
      const last = merged[merged.length - 1];
      if (/^[!?:;]+$/.test(w.w) && last) merged[merged.length - 1] = { ...last, w: last.w + w.w, e: w.e };
      else merged.push({ ...w });
    }
    let k = 0;
    const isNumber = (w: string) => /^\d+[.,!?]*$/.test(w);
    while (k < merged.length) {
      const a = merged[k];
      const b = merged[k + 1];
      const c = merged[k + 2];
      const short = a.w.replace(/[^\p{L}\p{N}]/gu, "").length <= 3 && !/[.,!?]$/.test(a.w) && !isNumber(a.w);
      if (b && isNumber(b.w)) {
        // "Chapter 2", "Season 3": a number rides with the word before it.
        chunks.push({ text: `${a.w} ${b.w}`, from: starts[i] + a.s, to: starts[i] + b.e });
        k += 2;
      } else if (b && c && short && isNumber(c.w) && `${a.w}${b.w}${c.w}`.length <= 14) {
        chunks.push({ text: `${a.w} ${b.w} ${c.w}`, from: starts[i] + a.s, to: starts[i] + c.e });
        k += 3;
      } else if (b && short && !(c && isNumber(c.w)) && (a.w + b.w).length <= 12) {
        chunks.push({ text: `${a.w} ${b.w}`, from: starts[i] + a.s, to: starts[i] + b.e });
        k += 2;
      } else {
        chunks.push({ text: a.w, from: starts[i] + a.s, to: starts[i] + a.e });
        k += 1;
      }
    }
  });
  // Each chunk stays until the next one appears (no flicker between words).
  return chunks.map((c, i) => ({ ...c, to: i + 1 < chunks.length ? Math.min(chunks[i + 1].from, c.to + 0.5) : c.to + 0.3 }));
};

/* ------------------------------------------------------------------ copy */

const COPY = {
  en: {
    title: ["LATEGAME", "ARENA"],
    noBus: "NO BUS",
    noLoot: "NO LOOT",
    circles: "FINAL CIRCLES",
    loadout: "FULL LOADOUT",
    mats: "MAX MATS",
    hype: "+ HYPE",
    leagues: ["OPEN LEAGUE", "CONTENDER", "CHAMPION"],
    division: "DIVISION",
    servers: "DEDICATED SERVERS",
    noBots: "NO BOTS",
    real: "100% REAL PLAYERS",
    chapter: ["CHAPTER 2", "SEASON 3"],
    mac: "ON YOUR MAC",
    out: "OUT NOW",
    bio: "LINK IN BIO",
    fine: "Independent fan project. Not affiliated with Epic Games.",
  },
  fr: {
    title: ["LATEGAME", "ARENA"],
    noBus: "PAS DE BUS",
    noLoot: "PAS DE LOOT",
    circles: "DERNIÈRES ZONES",
    loadout: "STUFF COMPLET",
    mats: "MATS AU MAX",
    hype: "+ HYPE",
    leagues: ["LIGUE OUVERTE", "PRÉTENDANTS", "CHAMPIONS"],
    division: "DIVISION",
    servers: "SERVEURS DÉDIÉS",
    noBots: "ZÉRO BOT",
    real: "100 % VRAIS JOUEURS",
    chapter: ["CHAPITRE 2", "SAISON 3"],
    mac: "SUR TON MAC",
    out: "DISPO MAINTENANT",
    bio: "LIEN EN BIO",
    fine: "Projet de fan indépendant, non affilié à Epic Games.",
  },
};
type Copy = (typeof COPY)["en"];

/* --------------------------------------------------------------- footage */

// Captured on this Mac in a real LateGame Arena match (Tools/Match probes
// drove the camera, emotes and building), plus two clips of the film's real
// building fights. All 1920×1080, 60 fps, title bar removed.
const F = (x: number, y: number, zoom = 1): Focus => ({ x, y, zoom });

type Shot = {
  seg: number;
  at: number; // fraction of the sentence where the cut lands
  entry: "zoom" | "flash" | "whip" | "cut";
  render: (d: number) => React.ReactNode;
};

const clip = (src: string, trim: number, from: Focus, to?: Focus, rate = 1, blurIn = false) => {
  const Shot = (d: number) => <Clip src={`ad/clips/${src}.mp4`} trim={trim} duration={d} from={from} to={to} rate={rate} blurIn={blurIn} />;
  return Shot;
};

export const SHOTS: Shot[] = [
  // 0 — hook: the Hype emote, camera swinging round, then Take the L up close.
  { seg: 0, at: 0, entry: "cut", render: clip("takel", 0.5, F(900, 560, 1.08), F(900, 540, 1.22), 1, true) },
  { seg: 0, at: 0.5, entry: "zoom", render: clip("emote", 1.0, F(960, 600, 1.35), F(960, 590, 1.5)) },
  // 1 — no bus, no loot.
  { seg: 1, at: 0, entry: "flash", render: clip("bus", 0.45, F(960, 480, 1.15), F(960, 480, 1.45)) },
  { seg: 1, at: 0.5, entry: "whip", render: clip("land", 0.35, F(930, 560, 1.15), F(930, 560, 1.3)) },
  // 2 — straight into the final circles, full loadout, max mats.
  { seg: 2, at: 0, entry: "flash", render: clip("hill", 0.3, F(960, 560, 1.12), F(960, 580, 1.3)) },
  { seg: 2, at: 0.36, entry: "zoom", render: (d) => <HudShot d={d} trim={0.2} crop={[1690, 14, 218, 228]} width={640} y={1080} /> },
  { seg: 2, at: 0.62, entry: "zoom", render: (d) => <HudShot d={d} trim={0.9} crop={[1425, 905, 495, 100]} width={1000} y={1120} /> },
  { seg: 2, at: 0.83, entry: "zoom", render: (d) => <HudShot d={d} trim={1.6} crop={[1720, 702, 192, 98]} width={860} y={1080} /> },
  // 3 — eliminations and wins earn Hype.
  { seg: 3, at: 0, entry: "whip", render: clip("shoot", 1.2, F(930, 560, 1.15), F(930, 560, 1.3)) },
  { seg: 3, at: 0.45, entry: "zoom", render: clip("fight", 0.9, F(960, 540, 1.0), F(960, 540, 1.12)) },
  // 4 — climb the leagues: real ramps going up.
  { seg: 4, at: 0, entry: "flash", render: clip("builds", 0.9, F(960, 520, 1.0), F(960, 480, 1.15)) },
  // 5 — Solo or Trio, dedicated servers, no bots, real players.
  { seg: 5, at: 0, entry: "zoom", render: (d) => <ModesBackdrop d={d} /> },
  { seg: 5, at: 0.36, entry: "whip", render: clip("builds", 4.6, F(960, 540, 1.05), F(960, 540, 1.2)) },
  { seg: 5, at: 0.66, entry: "zoom", render: clip("fight2", 2.0, F(960, 540, 1.0), F(960, 540, 1.1)) },
  // 6 — OG Chapter 2 Season 3, on your Mac.
  { seg: 6, at: 0, entry: "flash", render: (d) => <Still src="film/wall/season-keyart.jpg" duration={d} from={F(960, 540, 1.0)} to={F(1010, 520, 1.12)} /> },
  { seg: 6, at: 0.56, entry: "zoom", render: (d) => <MacShot d={d} /> },
  // 7 — end card.
  { seg: 7, at: 0, entry: "flash", render: (d) => <EndBackdrop d={d} /> },
];

/** A piece of the HUD lifted out of the frame as a floating card, the gameplay blurred behind it. */
const HudShot: React.FC<{ d: number; trim: number; crop: [number, number, number, number]; width: number; y: number }> = ({ d, trim, crop, width, y }) => {
  const frame = useCurrentFrame();
  const p = usePop(0, 200, 12);
  const [cx, cy, cw, ch] = crop;
  const s = width / cw;
  const height = ch * s;
  const t = frame / FPS;
  return (
    <AbsoluteFill>
      <Clip src="ad/clips/hud.mp4" trim={trim} duration={d} from={F(1500, 700, 1.25)} to={F(1500, 700, 1.4)} filter="blur(18px) brightness(0.6) saturate(1.3)" />
      <div style={{ position: "absolute", left: (W - width) / 2, top: y - height / 2, width, height, perspective: 1200 }}>
        <div
          style={{
            width,
            height,
            overflow: "hidden",
            position: "relative",
            borderRadius: 28,
            border: "10px solid #fff",
            boxShadow: `0 40px 80px rgba(0,0,0,0.6), 0 0 90px ${C.cyan}77`,
            transform: `scale(${interpolate(p, [0, 1], [0.3, 1]) * (1 + t * 0.03)}) rotateY(${-10 + Math.sin(t * 2.4) * 6}deg) rotateX(${8 + Math.cos(t * 1.9) * 3}deg) rotate(-3deg)`,
            background: "#000",
          }}
        >
          <div style={{ position: "absolute", left: -cx * s, top: -cy * s, width: 1920 * s, height: 1080 * s }}>
            <Video src={staticFile("ad/clips/hud.mp4")} trimBefore={fr(trim)} muted objectFit="fill" style={{ width: "100%", height: "100%" }} />
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------ set pieces */

const ModesBackdrop: React.FC<{ d: number }> = ({ d }) => (
  <Still src="film/wall/game-lobby.jpg" duration={d} from={F(960, 540, 1.0)} to={F(960, 540, 1.08)} filter="blur(14px) brightness(0.7) saturate(1.2)" />
);

/** A mode tile cut out of the game's own selector, floating like the references' cards. */
const ModeTile: React.FC<{ crop: [number, number, number, number]; at: number; out: number; x: number; y: number; w: number; tilt: number }> = ({
  crop,
  at,
  out,
  x,
  y,
  w,
  tilt,
}) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 220, 11);
  if (frame < fr(at) || frame >= fr(out)) return null;
  const t = (frame - fr(at)) / FPS;
  const [cx, cy, cw, ch] = crop;
  const s = w / cw;
  const h = ch * s;
  return (
    <div style={{ position: "absolute", left: x - w / 2, top: y - h / 2, width: w, height: h, perspective: 1000 }}>
      <div
        style={{
          width: w,
          height: h,
          overflow: "hidden",
          borderRadius: 18,
          border: "8px solid #fff",
          boxShadow: `0 30px 60px rgba(0,0,0,0.55), 0 0 60px ${C.cyan}66`,
          transform: `scale(${interpolate(p, [0, 1], [0.2, 1])}) rotateY(${tilt + Math.sin(t * 2) * 6}deg) rotateX(${6 + Math.cos(t * 1.6) * 3}deg) rotate(${tilt * 0.3}deg)`,
          position: "relative",
        }}
      >
        <Img src={staticFile("film/wall/game-modes.jpg")} style={{ position: "absolute", left: -cx * s, top: -cy * s, width: 1920 * s, height: 1080 * s }} />
      </div>
    </div>
  );
};

const ModesCards: React.FC<{ at: number; out: number }> = ({ at, out }) => (
  <>
    {/* Tiles from film/wall/game-modes.jpg (LateGame Arena Solo / Trio). */}
    <ModeTile crop={[125, 174, 596, 278]} at={at} out={out} x={W / 2 - 20} y={860} w={900} tilt={-14} />
    <ModeTile crop={[753, 174, 596, 278]} at={at + 0.25} out={out} x={W / 2 + 20} y={1320} w={900} tilt={14} />
  </>
);

const MacShot: React.FC<{ d: number }> = ({ d }) => {
  const frame = useCurrentFrame();
  const p = usePop(0, 160, 14);
  const sw = 960;
  const sh = 600;
  return (
    <AbsoluteFill style={{ background: "radial-gradient(circle at 50% 40%, #12305e 0%, #060b1a 70%)" }}>
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", perspective: 1600 }}>
        <div
          style={{
            transform: `translateY(${interpolate(p, [0, 1], [300, 120])}px) rotateX(${interpolate(frame, [0, fr(d)], [16, 6], clamp)}deg) scale(${interpolate(p, [0, 1], [0.6, 1])})`,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
          }}
        >
          <div style={{ width: sw + 44, height: sh + 44, borderRadius: 34, background: "#0d0f14", border: "3px solid #3a3f4a", padding: 22, boxShadow: `0 40px 90px rgba(0,0,0,0.6), 0 0 120px ${C.cyan}44` }}>
            <div style={{ width: sw, height: sh, borderRadius: 10, overflow: "hidden", position: "relative", background: "#000" }}>
              {frame < fr(d * 0.42) ? (
                <Img src={staticFile("film/wall/launcher-home.jpg")} style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(${1 + frame / fr(d) * 0.08})` }} />
              ) : (
                <Video src={staticFile("ad/clips/fight.mp4")} trimBefore={fr(3.2)} muted objectFit="cover" style={{ width: "100%", height: "100%" }} />
              )}
            </div>
          </div>
          <div style={{ width: sw + 200, height: 34, background: "linear-gradient(#c9ced6, #8c929c)", borderRadius: "0 0 40px 40px", marginTop: -2 }} />
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const EndBackdrop: React.FC<{ d: number }> = ({ d }) => (
  <AbsoluteFill>
    <Clip src="ad/clips/hill.mp4" trim={1.0} duration={d} from={F(960, 540, 1.2)} to={F(960, 540, 1.32)} filter="blur(6px)" />
    <AbsoluteFill style={{ background: "radial-gradient(circle at 50% 45%, rgba(10,21,51,0.35) 0%, rgba(6,11,26,0.92) 75%)" }} />
  </AbsoluteFill>
);

type Look = { fill: string; icon: string; ring: string };

/** Arena-style league cards climbing up the screen. */
const Leagues: React.FC<{ names: string[]; division: string; at: number[]; out: number }> = ({ names, division, at, out }) => {
  const frame = useCurrentFrame();
  if (frame >= fr(out)) return null;
  const looks: Look[] = [
    { fill: "linear-gradient(135deg,#5b6b82,#2f3a4d)", icon: "🛡️", ring: "#a9b8cc" },
    { fill: "linear-gradient(135deg,#7b3cff,#2f1a8f)", icon: "💎", ring: "#c6a8ff" },
    { fill: "linear-gradient(135deg,#ffb52e,#d9541a)", icon: "👑", ring: "#ffe08a" },
  ];
  return (
    <AbsoluteFill>
      {names.map((n, i) => (
        <LeagueCard key={n} name={n} division={`${division} ${["I", "V", "X"][i]}`} at={at[i]} y={1400 - i * 300} look={looks[i]} active={i === names.length - 1} side={i % 2 ? -1 : 1} />
      ))}
    </AbsoluteFill>
  );
};

const LeagueCard: React.FC<{ name: string; division: string; at: number; y: number; look: Look; active: boolean; side: number }> = ({
  name,
  division,
  at,
  y,
  look,
  active,
  side,
}) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 240, 12);
  if (frame < fr(at)) return null;
  const t = (frame - fr(at)) / FPS;
  const glow = active ? 0.6 + Math.sin(t * 8) * 0.4 : 0;
  return (
    <div
      style={{
        position: "absolute",
        left: 110,
        top: y,
        width: 860,
        height: 230,
        borderRadius: 34,
        background: look.fill,
        border: `8px solid ${look.ring}`,
        boxShadow: `0 20px 0 ${C.ink}, 0 30px 60px rgba(0,0,0,0.5), 0 0 ${80 * glow}px ${look.ring}`,
        display: "flex",
        alignItems: "center",
        gap: 34,
        padding: "0 44px",
        transform: `translateX(${interpolate(p, [0, 1], [side * 700, 0])}px) rotate(-3deg) scale(${interpolate(p, [0, 1], [0.6, 1])})`,
        opacity: interpolate(p, [0, 0.1], [0, 1], clamp),
      }}
    >
      <div style={{ fontSize: 140, fontFamily: "'Apple Color Emoji'", filter: "drop-shadow(0 8px 10px rgba(0,0,0,0.4))" }}>{look.icon}</div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontFamily: "Burbank", fontSize: 112, lineHeight: 0.95, color: "#fff", WebkitTextStroke: `10px ${C.ink}`, paintOrder: "stroke fill", textTransform: "uppercase" }}>{name}</div>
        <div style={{ fontFamily: "Burbank", fontSize: 58, lineHeight: 1, color: look.ring, WebkitTextStroke: `6px ${C.ink}`, paintOrder: "stroke fill" }}>{division}</div>
      </div>
    </div>
  );
};

/** "+20 / +60" Arena points popping, with the Hype label. */
const Points: React.FC<{ at: number[]; out: number; label: string }> = ({ at, out, label }) => {
  const frame = useCurrentFrame();
  if (frame >= fr(out)) return null;
  const items = [
    { text: "+20", sub: "ELIM", x: 300, y: 980, rot: -10 },
    { text: "+20", sub: "ELIM", x: 760, y: 1150, rot: 8 },
    { text: "+60", sub: "WIN", x: 520, y: 1380, rot: -4 },
  ];
  return (
    <AbsoluteFill>
      {items.map((it, i) => (
        <PointPop key={i} {...it} at={at[i]} />
      ))}
      <Badge text={label} at={at[0] + 0.05} out={out} y={1610} fill={C.cyan} size={110} rotate={3} />
    </AbsoluteFill>
  );
};

const PointPop: React.FC<{ text: string; sub: string; x: number; y: number; rot: number; at: number }> = ({ text, sub, x, y, rot, at }) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at), 340, 9);
  if (frame < fr(at)) return null;
  return (
    <div style={{ position: "absolute", left: x - 220, top: y - 140, width: 440, textAlign: "center", transform: `rotate(${rot}deg) scale(${interpolate(p, [0, 1], [2.4, 1])})`, opacity: interpolate(p, [0, 0.1], [0, 1], clamp) }}>
      <div style={{ fontFamily: "Burbank", fontSize: 230, lineHeight: 0.9, color: C.yellow, WebkitTextStroke: `20px ${C.ink}`, paintOrder: "stroke fill", textShadow: `0 10px 0 #8a5a00, 0 24px 40px rgba(0,0,0,0.5)` }}>{text}</div>
      <div style={{ fontFamily: "Burbank", fontSize: 70, lineHeight: 1, color: "#fff", WebkitTextStroke: `8px ${C.ink}`, paintOrder: "stroke fill" }}>{sub}</div>
    </div>
  );
};

const EndCard: React.FC<{ at: number; copy: Copy }> = ({ at, copy }) => {
  const frame = useCurrentFrame();
  const p = usePop(fr(at + 0.05), 180, 12);
  if (frame < fr(at)) return null;
  const t = (frame - fr(at)) / FPS;
  const bounce = Math.abs(Math.sin(t * 7)) * -26;
  return (
    <AbsoluteFill>
      {/* Sparkle dust around the logo. */}
      {Array.from({ length: 18 }, (_, i) => {
        const a = hash(i) * Math.PI * 2;
        const r = 300 + hash(i + 40) * 260 + t * 60;
        const life = (t * 0.8 + hash(i + 9)) % 1;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: W / 2 + Math.cos(a) * r,
              top: 930 + Math.sin(a) * r * 0.8,
              width: 14,
              height: 14,
              borderRadius: 7,
              background: i % 3 ? C.cyan : "#fff",
              opacity: Math.sin(life * Math.PI) * interpolate(t, [0, 0.3], [0, 1], clamp),
              boxShadow: `0 0 20px ${C.cyan}`,
            }}
          />
        );
      })}
      <LogoCard at={at + 0.02} out={999} size={420} y={900} />
      <AbsoluteFill style={{ alignItems: "center" }}>
        <div
          style={{
            position: "absolute",
            top: 1170,
            fontFamily: "Burbank",
            fontSize: 220,
            lineHeight: 0.9,
            color: "#fff",
            WebkitTextStroke: `20px ${C.ink}`,
            paintOrder: "stroke fill",
            textShadow: `0 6px 0 #1b2b52, 0 12px 0 #1b2b52, 0 24px 40px rgba(0,0,0,0.6)`,
            transform: `scale(${interpolate(p, [0, 1], [0.3, 1])}) rotate(-2deg)`,
          }}
        >
          SATURN<span style={{ color: C.cyan }}>FN</span>
        </div>
      </AbsoluteFill>
      <Badge text={`LATEGAME ARENA • ${copy.out}`} at={at + 0.25} out={999} y={1410} size={72} fill={C.yellow} rotate={-2} />
      <AbsoluteFill style={{ alignItems: "center" }}>
        <div style={{ position: "absolute", top: 1560 + bounce, display: "flex", alignItems: "center", gap: 18, opacity: interpolate(t, [0.45, 0.6], [0, 1], clamp) }}>
          <span style={{ fontSize: 110, fontFamily: "'Apple Color Emoji'" }}>👆</span>
          <span style={{ fontFamily: "Burbank", fontSize: 110, color: "#fff", WebkitTextStroke: `12px ${C.ink}`, paintOrder: "stroke fill" }}>{copy.bio}</span>
        </div>
        <div style={{ position: "absolute", bottom: 70, fontFamily: "system-ui, sans-serif", fontSize: 26, color: "rgba(255,255,255,0.55)" }}>{copy.fine}</div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------- the ad */

export const LateGameAd: React.FC<{ lang: Lang }> = ({ lang }) => {
  const frame = useCurrentFrame();
  const { segs, starts, total } = layout(lang);
  const copy = COPY[lang];
  const at = (seg: number, frac: number) => starts[seg] + segs[seg].dur * frac;
  const chunks = chunksOf(segs, starts);

  // Shot spans.
  const spans = SHOTS.map((s, i) => {
    const from = i === 0 ? 0 : at(s.seg, s.at);
    const next = SHOTS[i + 1];
    const to = next ? at(next.seg, next.at) : total;
    return { ...s, from, to };
  });

  // Impact frames, for the camera shake.
  const impacts = [at(1, 0), at(2, 0), at(4, 0), at(6, 0), at(7, 0)].map(fr);
  const shakeT = impacts.map((f) => shake(frame, f, 26, 16)).find((s) => s) ?? "";

  // Music: loud in the gaps, under the voice when it talks, cut for "No bus. No looting."
  const speaking = (t: number) => segs.some((s, i) => t >= starts[i] - 0.05 && t <= starts[i] + s.dur + 0.05);
  const musicVolume = (f: number) => {
    const t = f / FPS;
    if (t >= starts[1] - 0.06 && t < starts[2]) return 0.04;
    const base = speaking(t) ? 0.22 : 0.62;
    const fadeIn = interpolate(t, [0, 0.25], [0.3, 1], clamp);
    const fadeOut = interpolate(t, [total - 0.8, total], [1, 0], clamp);
    return base * fadeIn * fadeOut;
  };

  const sfx: { src: string; t: number; v: number }[] = [];
  spans.forEach((s, i) => {
    if (i === 0) return;
    if (s.entry === "zoom" || s.entry === "whip") sfx.push({ src: "whoosh-up", t: s.from - 0.14, v: 0.45 });
    if (s.entry === "flash") sfx.push({ src: "impact", t: s.from, v: 0.55 });
  });
  sfx.push({ src: "whoosh-down", t: 0, v: 0.5 });
  sfx.push({ src: "riser", t: at(7, 0) - 1.2, v: 0.35 });

  // Titles and stickers, all on sentence fractions.
  const hookTitleAt = [at(0, 0.02), at(0, 0.2)];
  const logoAt = at(0, 0.66);
  [...hookTitleAt, logoAt].forEach((t) => sfx.push({ src: "pop-high", t, v: 0.55 }));
  const stickerTimes = [at(1, 0.05), at(1, 0.55), at(2, 0.64), at(2, 0.85), at(5, 0.05), at(5, 0.3), at(5, 0.4), at(5, 0.7), at(6, 0.62)];
  stickerTimes.forEach((t) => sfx.push({ src: "pop", t, v: 0.5 }));
  const pointsAt = [at(3, 0.5), at(3, 0.66), at(3, 0.82)];
  pointsAt.forEach((t) => sfx.push({ src: "ding", t, v: 0.45 }));
  const leagueAt = [at(4, 0.12), at(4, 0.42), at(4, 0.74)];
  leagueAt.forEach((t) => sfx.push({ src: "pop-high", t, v: 0.5 }));

  return (
    <AbsoluteFill style={{ background: "#000" }}>
      <AbsoluteFill style={{ transform: shakeT }}>
        {spans.map((s, i) => (
          <Sequence key={i} from={fr(s.from)} durationInFrames={Math.max(1, fr(s.to) - fr(s.from))}>
            <Entry kind={s.entry}>{s.render(s.to - s.from)}</Entry>
          </Sequence>
        ))}
        {/* Neo's pixel wipe on the two big turns of the story. */}
        <PixelWipe at={at(4, 0)} seed={3} />
        <PixelWipe at={at(6, 0)} seed={7} color={C.cyan} />

        {/* 0 — hook */}
        <TitleStack
          y={980}
          out={at(1, 0)}
          lines={[
            { text: copy.title[0], at: hookTitleAt[0], size: 220 },
            { text: copy.title[1], at: hookTitleAt[1], color: C.cyan, size: 250 },
          ]}
        />
        <LogoCard at={logoAt} out={at(1, 0)} size={290} y={815} />

        {/* 1 — no bus, no loot */}
        <Sticker emoji="❌" at={at(1, 0.05)} out={at(1, 0.5)} x={W / 2} y={1150} size={460} rotate={-6} />
        <Badge text={copy.noBus} at={at(1, 0.05)} out={at(1, 0.5)} y={1420} fill={C.red} color="#fff" size={120} />
        <Sticker emoji="📦" at={at(1, 0.55)} out={at(2, 0)} x={W / 2 - 40} y={1180} size={330} rotate={6} />
        <Sticker emoji="🚫" at={at(1, 0.6)} out={at(2, 0)} x={W / 2 + 120} y={1260} size={250} rotate={-4} />
        <Badge text={copy.noLoot} at={at(1, 0.55)} out={at(2, 0)} y={1440} fill={C.red} color="#fff" size={120} rotate={4} />

        {/* 2 — final circles, loadout, mats */}
        <Badge text={copy.circles} at={at(2, 0.38)} out={at(2, 0.62)} y={1470} size={104} />
        <Badge text={copy.loadout} at={at(2, 0.64)} out={at(2, 0.83)} y={1380} size={104} fill={C.yellow} />
        <Badge text={copy.mats} at={at(2, 0.85)} out={at(3, 0)} y={1380} size={104} fill={C.yellow} rotate={3} />

        {/* 3 — Hype */}
        <Points at={pointsAt} out={at(4, 0)} label={copy.hype} />

        {/* 4 — leagues */}
        <Leagues names={copy.leagues} division={copy.division} at={leagueAt} out={at(5, 0)} />
        <Sticker emoji="⬆️" at={at(4, 0.74)} out={at(5, 0)} x={900} y={760} size={200} rotate={8} />

        {/* 5 — modes, servers, real players */}
        <ModesCards at={at(5, 0.05)} out={at(5, 0.36)} />
        <Sticker emoji="🌍" at={at(5, 0.4)} out={at(5, 0.66)} x={W / 2} y={1130} size={300} rotate={-6} />
        <Badge text={copy.servers} at={at(5, 0.42)} out={at(5, 0.66)} y={1360} size={96} />
        <Sticker emoji="🤖" at={at(5, 0.7)} out={at(5, 0.86)} x={W / 2} y={1150} size={330} rotate={4} />
        <Sticker emoji="❌" at={at(5, 0.74)} out={at(5, 0.86)} x={W / 2 + 10} y={1150} size={380} rotate={-8} />
        <Badge text={copy.noBots} at={at(5, 0.72)} out={at(5, 0.86)} y={1390} size={110} fill={C.red} color="#fff" />
        <Badge text={copy.real} at={at(5, 0.86)} out={at(6, 0)} y={1390} size={96} />

        {/* 6 — OG C2S3 on Mac */}
        <TitleStack
          y={1000}
          out={at(6, 0.56)}
          tilt={-2}
          lines={[
            { text: "OG", at: at(6, 0.12), color: C.yellow, size: 200 },
            { text: copy.chapter[0], at: at(6, 0.24), size: 190 },
            { text: copy.chapter[1], at: at(6, 0.36), color: C.cyan, size: 210 },
          ]}
        />
        <Badge text={copy.mac} at={at(6, 0.62)} out={at(7, 0)} y={1500} size={110} />

        {/* 7 — end card */}
        <EndCard at={at(7, 0)} copy={copy} />
      </AbsoluteFill>

      <Captions chunks={chunks} y={at(7, 0) <= frame / FPS ? 330 : 560} />

      {/* Audio */}
      <Audio src={staticFile("ad/music.wav")} volume={musicVolume} />
      {segs.map((s, i) => (
        <Sequence key={`vo${i}`} from={fr(starts[i])}>
          <Audio src={staticFile(s.file)} volume={1.2} />
        </Sequence>
      ))}
      {sfx
        .filter((s) => s.t >= 0)
        .map((s, i) => (
          <Sequence key={`sfx${i}`} from={fr(s.t)}>
            <Audio src={staticFile(`ad/sfx/${s.src}.wav`)} volume={s.v} />
          </Sequence>
        ))}
    </AbsoluteFill>
  );
};
