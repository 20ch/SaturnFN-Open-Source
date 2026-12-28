import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { GentleCaption, KeynoteType } from "./KeynoteType";
import { MacArtwork } from "./MacArtwork";
import { clamp, ease } from "./design";

type Props = {
  question: string;
  answer: string;
  detail: string;
  style?: React.CSSProperties;
};

const MacAnswerInner: React.FC<Props> = ({
  question,
  answer,
  detail,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        background: "#f5f5f7",
        color: "#1d1d1f",
        overflow: "hidden",
        ...style,
      }}
    >
      <KeynoteType
        name="Question — on a Mac"
        text={question}
        delay={0.025}
        exitAt={0.78}
        style={{ top: 421, fontSize: 195, letterSpacing: -10 }}
      />
      <KeynoteType
        name="Answer — yes, your Mac"
        text={answer}
        delay={1.08}
        exitAt={2.76}
        accent="Yes."
        style={{ top: 215, fontSize: 166, letterSpacing: -9 }}
      />
      <GentleCaption
        name="Apple silicon and Intel"
        text={detail}
        delay={1.41}
        exitAt={2.76}
        style={{ top: 444, fontSize: 42, color: "#86868b" }}
      />
      <Interactive.Div
        name="Laptop — soft product reveal"
        style={{
          position: "absolute",
          width: 780,
          height: 422.5,
          left: 570,
          top: 546,
          opacity: interpolate(
            frame,
            [1.1 * fps, 1.6 * fps, 2.76 * fps, 3 * fps],
            [0, 1, 1, 0],
            clamp,
          ),
          translate: `0px ${interpolate(frame, [1.1 * fps, 2.02 * fps, 2.76 * fps, 3 * fps], [95, 0, 0, -30], { ...clamp, easing: ease })}px`,
          scale: interpolate(frame, [1.1 * fps, 2.1 * fps], [0.86, 1], {
            ...clamp,
            easing: ease,
          }),
        }}
      >
        <MacArtwork />
      </Interactive.Div>
    </AbsoluteFill>
  );
};

const schema = {
  question: {
    type: "text-content",
    default: "On a Mac?",
    description: "Question",
  },
  answer: {
    type: "text-content",
    default: "Yes. Your Mac.",
    description: "Answer",
  },
  detail: {
    type: "text-content",
    default: "Apple silicon. Intel. Both.",
    description: "Compatibility",
  },
} as const satisfies InteractivitySchema;

export const MacAnswer = Interactive.withSchema({
  Component: MacAnswerInner,
  componentName: "<MacAnswer>",
  schema,
  wrapInSequence: true,
});
