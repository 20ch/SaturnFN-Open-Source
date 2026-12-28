import React from "react";
import { AbsoluteFill, Sequence, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";
import { Drop } from "./scenes/Drop";
import { End } from "./scenes/End";
import { Flood } from "./scenes/Flood";
import { Friends, MODE_PILL } from "./scenes/Friends";
import { Mac } from "./scenes/Mac";
import { Season } from "./scenes/Season";
import { Wall } from "./scenes/Wall";
import { color, ease, FPS, lerp, prog, sec } from "./theme";

/** Scene starts and lengths, in seconds. Overlaps carry the transitions. */
export const TIMELINE = {
  flood: { at: 0, length: 4.5 },
  season: { at: 4.5, length: 4.0 },
  wall: { at: 8.05, length: 4.95 },
  mac: { at: 13.0, length: 5.6 },
  friends: { at: 18.6, length: 5.15 },
  drop: { at: 23.15, length: 4.5 },
  end: { at: 27.65, length: 3.85 },
};
export const FILM_SECONDS = 31.5;

/** The game opens through the last mode capsule until it fills the frame. */
const OpenThroughCapsule: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const t = useCurrentFrame() / FPS;
  const k = prog(t, 0, 0.62, ease.inOut);
  const { cx, cy, w, h } = MODE_PILL;
  const top = lerp(cy - h / 2, 0, k);
  const bottom = lerp(1080 - (cy + h / 2), 0, k);
  const left = lerp(cx - w / 2, 0, k);
  const right = lerp(1920 - (cx + w / 2), 0, k);
  const radius = lerp(h / 2, 0, k);
  return (
    <AbsoluteFill
      style={{
        clipPath:
          k < 1
            ? `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`
            : undefined,
      }}
    >
      {children}
    </AbsoluteFill>
  );
};

const at = (s: number) => sec(s);

export const Film: React.FC = () => (
  <AbsoluteFill style={{ background: color.abyss }}>
    <Sequence
      name="01 — The summer the island flooded"
      from={at(TIMELINE.flood.at)}
      durationInFrames={at(TIMELINE.flood.length)}
      premountFor={60}
    >
      <Flood />
    </Sequence>
    <Sequence
      name="02 — Season 13 surfaces"
      from={at(TIMELINE.season.at)}
      durationInFrames={at(TIMELINE.season.length)}
      premountFor={60}
    >
      <Season />
    </Sequence>
    <Sequence
      name="03 — Everything you loved (wall)"
      from={at(TIMELINE.wall.at)}
      durationInFrames={at(TIMELINE.wall.length)}
      premountFor={60}
    >
      <Wall />
    </Sequence>
    <Sequence
      name="04 — Now on your Mac → PLAY"
      from={at(TIMELINE.mac.at)}
      durationInFrames={at(TIMELINE.mac.length)}
      premountFor={60}
    >
      <Mac />
    </Sequence>
    <Sequence
      name="05 — Friends, modes"
      from={at(TIMELINE.friends.at)}
      durationInFrames={at(TIMELINE.friends.length)}
      premountFor={60}
    >
      <Friends />
    </Sequence>
    <Sequence
      name="06 — Drop back in (gameplay)"
      from={at(TIMELINE.drop.at)}
      durationInFrames={at(TIMELINE.drop.length)}
      premountFor={90}
    >
      <OpenThroughCapsule>
        <Drop />
      </OpenThroughCapsule>
    </Sequence>
    <Sequence
      name="07 — SaturnFN"
      from={at(TIMELINE.end.at)}
      durationInFrames={at(TIMELINE.end.length)}
      premountFor={60}
    >
      <End />
    </Sequence>
    <Audio name="Score" src={staticFile("film/score.wav")} />
  </AbsoluteFill>
);
