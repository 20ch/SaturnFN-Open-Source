import React from "react";
import {
  AbsoluteFill,
  Interactive,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Fluid, Kinetic, SeasonTile, SmallCopy } from "./Elements";
import { mix, move, p, pop } from "./motion";

type Props = {
  chapter: string;
  season: string;
  caption: string;
  style?: React.CSSProperties;
};
const SeasonFlowInner: React.FC<Props> = ({
  chapter,
  season,
  caption,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const gallery = move(frame, fps, 2.25, 3.12);
  const white = move(frame, fps, 3.48, 3.96);
  return (
    <AbsoluteFill
      style={{
        fontFamily: "Geist",
        color: "white",
        overflow: "hidden",
        ...style,
      }}
    >
      <Fluid phase={4} />
      <AbsoluteFill
        style={{ background: "#2768ff", opacity: 1 - p(frame, fps, 0, 0.4) }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          opacity: gallery,
          perspective: 2000,
        }}
      >
        <div
          style={{
            position: "absolute",
            width: 2400,
            height: 2100,
            left: -270,
            top: -530,
            transform: `rotate(-18deg) rotateY(-9deg) scale(${mix(0.8, 1.08, gallery)}) translateX(${-gallery * 120}px)`,
          }}
        >
          {Array.from({ length: 18 }, (_, i) => (
            <SeasonTile
              key={i}
              index={i}
              label={
                ["Solo", "Duo", "Squads", "Arena", "Season 3", "The comeback"][
                  i % 6
                ]
              }
              style={{
                width: 390,
                height: 500,
                left: (i % 6) * 416,
                top: Math.floor(i / 6) * 530,
                opacity: 0.9,
              }}
            />
          ))}
        </div>
        <AbsoluteFill style={{ background: "#020b2855" }} />
      </div>
      <Interactive.Div
        name="Season — camera and hero"
        style={{
          position: "absolute",
          inset: 0,
          perspective: 1800,
          translate: `${-gallery * 1300}px 0px`,
          opacity: 1 - gallery,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 148,
            top: 195,
            fontSize: 26,
            letterSpacing: 5,
            fontWeight: 550,
            opacity: p(frame, fps, 0.2, 0.55),
            color: "#b6d4ff",
          }}
        >
          RIGHT WHERE YOU LEFT IT.
        </div>
        <Kinetic
          name="Chapter 2"
          start={0.12}
          top={324}
          size={136}
          color="white"
          style={{ left: 135, right: "auto", justifyContent: "flex-start" }}
        >
          {chapter}
        </Kinetic>
        <Kinetic
          name="Season 3"
          start={0.3}
          top={481}
          size={166}
          color="#a3eaff"
          style={{ left: 135, right: "auto", justifyContent: "flex-start" }}
        >
          {season}
        </Kinetic>
        <SmallCopy
          name="The memories"
          top={734}
          start={0.65}
          color="#c8d6ed"
          style={{ left: 145, right: "auto", fontSize: 35 }}
        >
          {caption}
        </SmallCopy>
        <div
          style={{
            position: "absolute",
            left: 1310,
            top: 535,
            transformStyle: "preserve-3d",
            transform: `translate(-50%, -50%) rotateY(${mix(-28, -13, pop(frame, fps, 0.18))}deg) rotateZ(${mix(18, 7, pop(frame, fps, 0.18))}deg) translateY(${mix(260, Math.sin((frame / fps) * 1.1) * 8, pop(frame, fps, 0.18))}px) scale(${mix(0.7, 1.12, pop(frame, fps, 0.18))})`,
          }}
        >
          <SeasonTile style={{ left: -235, top: -300 }} />
        </div>
      </Interactive.Div>
      <div
        style={{
          position: "absolute",
          left: 960,
          top: 540,
          width: mix(1000, 2700, white),
          height: mix(210, 1600, white),
          translate: "-50% -50%",
          borderRadius: mix(110, 0, white),
          background: "#f5f5f7",
          boxShadow: "0 40px 100px #0002",
          opacity: p(frame, fps, 3.07, 3.35),
          overflow: "hidden",
        }}
      >
        <Kinetic
          name="Question — on your Mac"
          start={3.1}
          top={mix(210, 1600, white) / 2 - 115}
          size={142}
          style={{ opacity: p(frame, fps, 3.1, 3.32) }}
        >
          On your Mac?
        </Kinetic>
      </div>
    </AbsoluteFill>
  );
};
const schema = {
  chapter: {
    type: "text-content",
    default: "Chapter 2.",
    description: "Chapter",
  },
  season: { type: "text-content", default: "Season 3.", description: "Season" },
  caption: {
    type: "text-content",
    default: "The island. The memories. All back.",
    description: "Season caption",
  },
} as const satisfies InteractivitySchema;
export const SeasonFlow = Interactive.withSchema({
  Component: SeasonFlowInner,
  componentName: "<SeasonFlow>",
  schema,
  wrapInSequence: true,
});
