import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolateColors,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Arrow, Kinetic, Paper, Pointer, SmallCopy } from "./Elements";
import { LauncherArt } from "./LauncherArt";
import { between, mix, move, p, pop } from "./motion";

type Props = { answer: string; detail: string; style?: React.CSSProperties };
const MacFlowInner: React.FC<Props> = ({ answer, detail, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = pop(frame, fps, 0.65);
  const zoom = move(frame, fps, 2.26, 2.88);
  const detach = p(frame, fps, 2.86, 3.65);
  const press = between(frame, fps, 2.6, 2.72, 0.06);
  return (
    <AbsoluteFill style={{ fontFamily: "Geist", overflow: "hidden", ...style }}>
      <Paper />
      <div
        style={{
          position: "absolute",
          inset: 0,
          opacity: 1 - p(frame, fps, 0.32, 0.6),
          translate: `0px ${-80 * p(frame, fps, 0.32, 0.6)}px`,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 100,
            right: 100,
            top: 425,
            textAlign: "center",
            fontSize: 142,
            letterSpacing: -7.384,
            fontWeight: 650,
            lineHeight: 1.08,
            color: "#1d1d1f",
          }}
        >
          On your Mac?
        </div>
      </div>
      <Interactive.Div
        name="Launcher — camera push into Play"
        style={{
          position: "absolute",
          inset: 0,
          scale: 1 + 0.8 * zoom,
          translate: `${-380 * zoom}px ${-369 * zoom}px`,
          transformOrigin: "1340px 909px",
          opacity: 1 - p(frame, fps, 2.9, 3.23),
          filter: `blur(${p(frame, fps, 2.91, 3.23) * 10}px)`,
        }}
      >
        <Kinetic
          name="Mac answer"
          start={0.64}
          top={125}
          size={121}
          accent="course."
        >
          {answer}
        </Kinetic>
        <SmallCopy
          name="Mac compatibility"
          start={1}
          top={285}
          style={{ fontSize: 32, color: "#898c96" }}
        >
          {detail}
        </SmallCopy>
        <div
          style={{
            position: "absolute",
            left: 380,
            top: 400,
            perspective: 1900,
            transformStyle: "preserve-3d",
            transform: `translateY(${(1 - enter) * 140}px) rotateX(${(1 - enter) * 12}deg) rotateY(${(1 - enter) * -12}deg) rotateZ(${(1 - enter) * -5}deg) scale(${mix(0.8, 1, enter)})`,
            transformOrigin: "580px 295px",
            opacity: p(frame, fps, 0.65, 0.9),
          }}
        >
          <LauncherArt pressed={press} />
        </div>
        <div style={{ opacity: between(frame, fps, 2.1, 2.89, 0.1) }}>
          <Pointer
            x={mix(1540, 1338, p(frame, fps, 2.1, 2.59))}
            y={mix(1035, 905, p(frame, fps, 2.1, 2.59))}
            pressed={press}
          />
        </div>
      </Interactive.Div>
      <Interactive.Div
        name="Play morphs into the mode selector"
        style={{
          position: "absolute",
          left: 960,
          top: 540,
          width: mix(504, 420, detach),
          height: mix(140.4, 96, detach),
          translate: "-50% -50%",
          background: interpolateColors(detach, [0, 1], ["#2768ff", "#ffffff"]),
          borderRadius: mix(28.8, 48, detach),
          border: "1px solid #e5e7ed",
          boxShadow: "0 20px 60px #152e5719",
          opacity: p(frame, fps, 2.86, 2.94),
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          color: detach > 0.3 ? "#232a3b" : "#fff",
        }}
      >
        <div
          style={{
            position: "absolute",
            display: "flex",
            gap: 25,
            alignItems: "center",
            fontSize: 59,
            fontWeight: 600,
            opacity: 1 - p(frame, fps, 2.98, 3.23),
          }}
        >
          Play
          <Arrow size={49} />
        </div>
        <div
          style={{
            fontSize: 34,
            fontWeight: 550,
            letterSpacing: -1,
            opacity: p(frame, fps, 3.05, 3.4),
          }}
        >
          Choose your mode.
        </div>
      </Interactive.Div>
    </AbsoluteFill>
  );
};
const schema = {
  answer: {
    type: "text-content",
    default: "Of course.",
    description: "Mac answer",
  },
  detail: {
    type: "text-content",
    default: "Apple silicon. Intel. Your Mac.",
    description: "Compatibility",
  },
} as const satisfies InteractivitySchema;
export const MacFlow = Interactive.withSchema({
  Component: MacFlowInner,
  componentName: "<MacFlow>",
  schema,
  wrapInSequence: true,
});
