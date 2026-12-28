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
import { clamp } from "./design";

type Props = {
  question: string;
  subject: string;
  answer: string;
  detail: string;
  style?: React.CSSProperties;
};

const NostalgiaInner: React.FC<Props> = ({
  question,
  subject,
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
      <AbsoluteFill
        style={{
          background: "#08090b",
          opacity: interpolate(
            frame,
            [1.32 * fps, 1.52 * fps, 3.08 * fps, 3.3 * fps],
            [0, 1, 1, 0],
            clamp,
          ),
        }}
      />
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 110%, #18284b77 0%, transparent 57%)",
          opacity: interpolate(
            frame,
            [1.4 * fps, 1.9 * fps, 2.95 * fps, 3.2 * fps],
            [0, 0.8, 0.8, 0],
            clamp,
          ),
        }}
      />
      <KeynoteType
        name="Question — miss the old"
        text={question}
        delay={0.025}
        exitAt={1.1}
        style={{ top: 327, fontSize: 140, letterSpacing: -7, fontWeight: 550 }}
      />
      <KeynoteType
        name="Question — Fortnite"
        text={subject}
        delay={0.14}
        exitAt={1.1}
        style={{ top: 482, fontSize: 190, letterSpacing: -10 }}
      />
      <KeynoteType
        name="Answer — it’s back"
        text={answer}
        delay={1.46}
        exitAt={2.99}
        accent="back."
        style={{
          top: 360,
          fontSize: 250,
          letterSpacing: -14,
          color: "#f5f5f7",
        }}
      />
      <GentleCaption
        name="Chapter and season"
        text={detail}
        delay={1.86}
        exitAt={2.99}
        style={{ top: 681, color: "#a1a1a6", fontSize: 49 }}
      />
    </AbsoluteFill>
  );
};

const schema = {
  question: {
    type: "text-content",
    default: "Miss the old",
    description: "Question, first line",
  },
  subject: {
    type: "text-content",
    default: "Fortnite?",
    description: "Question, second line",
  },
  answer: {
    type: "text-content",
    default: "It’s back.",
    description: "Answer",
  },
  detail: {
    type: "text-content",
    default: "Chapter 2. Season 3.",
    description: "Season detail",
  },
} as const satisfies InteractivitySchema;

export const Nostalgia = Interactive.withSchema({
  Component: NostalgiaInner,
  componentName: "<Nostalgia>",
  schema,
  wrapInSequence: true,
});
