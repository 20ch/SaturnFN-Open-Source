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
import { Saturn } from "./Artwork";
import { clamp, ease } from "./design";

type Props = {
  question: string;
  brand: string;
  tagline: string;
  url: string;
  style?: React.CSSProperties;
};

const BrandAnswerInner: React.FC<Props> = ({
  question,
  brand,
  tagline,
  url,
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
        name="Question — how"
        text={question}
        delay={0.025}
        exitAt={0.72}
        style={{ top: 399, fontSize: 240, letterSpacing: -13 }}
      />
      <Interactive.Div
        name="Soft colour bloom"
        style={{
          position: "absolute",
          left: 530,
          top: 50,
          width: 860,
          height: 500,
          background:
            "radial-gradient(ellipse, #b5d8f94d 0%, #e2d5fa20 40%, transparent 70%)",
          opacity: interpolate(frame, [1.05 * fps, 2 * fps], [0, 1], clamp),
          scale: interpolate(frame, [1.05 * fps, 3.7 * fps], [0.7, 1.1], {
            ...clamp,
            easing: ease,
          }),
        }}
      />
      <Interactive.Div
        name="SaturnFN — vector mark"
        style={{
          position: "absolute",
          left: 960,
          top: 288,
          opacity: interpolate(frame, [1 * fps, 1.5 * fps], [0, 1], clamp),
          scale: interpolate(frame, [1 * fps, 1.85 * fps], [0.55, 1], {
            ...clamp,
            easing: ease,
          }),
          translate: `0px ${interpolate(frame, [1 * fps, 1.85 * fps], [38, 0], { ...clamp, easing: ease })}px`,
        }}
      >
        <Saturn size={285} style={{ left: -142.5, top: -142.5 }} />
      </Interactive.Div>
      <KeynoteType
        name="Answer — SaturnFN"
        text={brand}
        delay={1.15}
        style={{ top: 456, fontSize: 178, fontWeight: 650, letterSpacing: -10 }}
      />
      <GentleCaption
        name="Welcome back"
        text={tagline}
        delay={1.54}
        style={{ top: 684, fontSize: 47, color: "#86868b" }}
      />
      <GentleCaption
        name="SaturnFN website"
        text={url}
        delay={1.85}
        style={{ top: 821, fontSize: 31, color: "#06c", letterSpacing: -0.8 }}
      />
    </AbsoluteFill>
  );
};

const schema = {
  question: { type: "text-content", default: "How?", description: "Question" },
  brand: {
    type: "text-content",
    default: "SaturnFN.",
    description: "Brand answer",
  },
  tagline: {
    type: "text-content",
    default: "Welcome back.",
    description: "Tagline",
  },
  url: {
    type: "text-content",
    default: "saturnfn.invalid",
    description: "Website",
  },
} as const satisfies InteractivitySchema;

export const BrandAnswer = Interactive.withSchema({
  Component: BrandAnswerInner,
  componentName: "<BrandAnswer>",
  schema,
  wrapInSequence: true,
});
