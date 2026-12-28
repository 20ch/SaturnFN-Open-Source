import React from "react";
import { AbsoluteFill, Sequence, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";
import { AbyssField, Grain, LightRays, Vignette } from "../film/primitives";
import { color, FPS, prog, sec } from "../film/theme";
import { COPY, type Lang } from "./copy";
import { SCENE_COMPONENTS } from "./scenes";
import script from "./script.json";
import { OVERLAP, Rail, SCENES, Stage, type SceneId } from "./ui";

export const TUTORIAL_SECONDS = script.total;

// Steps on the rail, in order, and the scene each one is.
const STEPS: SceneId[] = [
  "prep",
  "download",
  "allow",
  "account",
  "game",
  "play",
];

/**
 * "How to play from zero": the trailer's waterline identity, slowed to a
 * pace you can follow, with every command shown as macOS prints it.
 */
export const Tutorial: React.FC<{ lang: Lang }> = ({ lang }) => {
  const c = COPY[lang];
  const t = useCurrentFrame() / FPS;
  let current = 0;
  STEPS.forEach((id, i) => {
    if (t >= SCENES[id][0]) current = i;
  });
  const [at, length] = SCENES[STEPS[current]];
  const fill = Math.min(1, Math.max(0, (t - at) / length));
  const railIn = prog(t, SCENES.prep[0] + 0.2, 0.6);
  const railOut = prog(t, SCENES.play[0] + 2.85, 0.3);
  return (
    <AbsoluteFill style={{ background: color.abyss }}>
      <AbyssField glow={0.75} />
      <LightRays opacity={0.25} />
      {(Object.keys(SCENES) as SceneId[]).map((id) => {
        const Scene = SCENE_COMPONENTS[id];
        const [from, len] = SCENES[id];
        return (
          <Sequence
            key={id}
            name={id}
            from={sec(from)}
            durationInFrames={sec(len + OVERLAP)}
            premountFor={60}
          >
            {/* The outro does not blur away: the film ends on it. */}
            <Stage length={id === "outro" ? 999 : len}>
              <Scene c={c} />
            </Stage>
          </Sequence>
        );
      })}
      <Rail
        labels={c.rail}
        current={current}
        fill={fill}
        opacity={railIn * (1 - railOut)}
      />
      <Vignette strength={0.4} />
      <Grain opacity={0.06} />
      <Audio name="Score" src={staticFile("tutorial/score.wav")} />
    </AbsoluteFill>
  );
};
