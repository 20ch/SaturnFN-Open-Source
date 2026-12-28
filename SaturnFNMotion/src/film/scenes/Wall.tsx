import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import {
  AbyssField,
  DirBlur,
  Grain,
  KineticLine,
  RollingPill,
  useTime,
  Vignette,
} from "../primitives";
import { color, ease, lerp, prog } from "../theme";

/** Real captures: the game on this Mac, the launcher and the season's art. */
export const WALL_IMAGES = [
  "film/wall/game-lobby.jpg",
  "film/wall/game-1565.jpg",
  "film/wall/launcher-home.jpg",
  "film/wall/game-0986.jpg",
  "film/wall/game-1541.jpg",
  "film/wall/season-keyart.jpg",
  "film/wall/game-1603.jpg",
  "film/wall/game-modes.jpg",
  "film/wall/game-1589.jpg",
  "film/wall/game-1021.jpg",
  "film/wall/season-world.jpg",
  "film/wall/game-1567.jpg",
  "film/wall/launcher-library.jpg",
  "film/wall/game-1624.jpg",
  "film/wall/game-1599.jpg",
  "film/wall/ocean.jpg",
  "film/wall/game-1029.jpg",
  "film/wall/game-1543.jpg",
];

const CARD_W = 520;
const CARD_H = 292;
const GAP = 30;
const ROWS = 6;
const PER_ROW = 9;

/**
 * 8.05–13.0 s. We dive into a tilted wall of real screens drifting in both
 * directions; the season's places roll through a glass capsule, which then
 * opens into the light of the next scene.
 */
export const Wall: React.FC = () => {
  const t = useTime();
  const enter = prog(t, 0, 0.5, ease.out);
  const settle = prog(t, 0, 4.9, ease.soft);
  const morph = prog(t, 3.95, 0.9, ease.inOut);
  const rotZ = lerp(-19, -9, settle);
  const rotX = lerp(26, 12, settle);
  const scale = lerp(1.42, 1.08, settle) * lerp(1, 1.12, morph);

  return (
    <AbsoluteFill style={{ background: color.abyss, overflow: "hidden" }}>
      <DirBlur
        y={(1 - enter) * 70}
        style={{ transform: `translateY(${(1 - enter) * 1000}px)` }}
      >
        <AbyssField glow={0.7} />
        <AbsoluteFill style={{ perspective: 2400 }}>
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: PER_ROW * (CARD_W + GAP),
              height: ROWS * (CARD_H + GAP),
              marginLeft: -(PER_ROW * (CARD_W + GAP)) / 2,
              marginTop: -(ROWS * (CARD_H + GAP)) / 2,
              transform: `rotateX(${rotX}deg) rotateZ(${rotZ}deg) scale(${scale})`,
              transformStyle: "preserve-3d",
            }}
          >
            {Array.from({ length: ROWS }, (_, r) => {
              const dir = r % 2 ? 1 : -1;
              // Rows keep the momentum of the dive, then cruise.
              const boost = (1 - enter) * 520;
              const travel =
                dir * (t * (64 + r * 9) + boost) + (r % 3) * 173 - 300;
              return (
                <div
                  key={r}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: r * (CARD_H + GAP),
                    display: "flex",
                    gap: GAP,
                    transform: `translateX(${travel.toFixed(2)}px)`,
                  }}
                >
                  {Array.from({ length: PER_ROW + 2 }, (_, c) => {
                    const src =
                      WALL_IMAGES[
                        (r * 4 + c * 1 + (r % 2) * 2) % WALL_IMAGES.length
                      ];
                    return (
                      <div
                        key={c}
                        style={{
                          width: CARD_W,
                          height: CARD_H,
                          flex: "none",
                          borderRadius: 22,
                          overflow: "hidden",
                          border: "1px solid rgba(255,255,255,0.10)",
                          boxShadow: "0 30px 60px rgba(0,0,0,0.45)",
                          background: color.deep,
                        }}
                      >
                        <Img
                          src={staticFile(src)}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            filter: "saturate(1.05) brightness(0.92)",
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </AbsoluteFill>
        {/* A pool of shade behind the words. */}
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(ellipse 52% 46% at 50% 50%, rgba(4,18,26,0.84), rgba(4,18,26,0.5) 55%, rgba(4,18,26,0.12) 100%)",
          }}
        />
        <KineticLine
          words={[
            { text: "Everything", at: 0.55 },
            { text: "you", at: 0.75 },
            {
              text: "loved.",
              at: 0.92,
              gradient: `linear-gradient(180deg, #ffffff 20%, ${color.seafoam} 130%)`,
            },
          ]}
          size={96}
          y={448}
          color={color.foam}
          exitAt={3.8}
          exitDuration={0.45}
        />
        <RollingPill
          items={[
            { text: "Sweaty Sands", at: 1.2 },
            { text: "Coral Castle", at: 1.9 },
            { text: "Rickety Rig", at: 2.55 },
            { text: "The Authority", at: 3.2 },
          ]}
          y={598}
          size={50}
          height={100}
          padX={48}
          textColor={color.foam}
          background="rgba(232,243,241,0.12)"
          border="1.5px solid rgba(232,243,241,0.26)"
          backdrop="blur(18px) saturate(1.5)"
          shadow="0 24px 60px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.22)"
          morph={morph}
          morphColor={color.paper}
        />
      </DirBlur>
      <Vignette strength={0.5 * (1 - morph)} />
      <Grain opacity={0.07 * (1 - morph) + 0.035} />
    </AbsoluteFill>
  );
};
