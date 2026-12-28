import React from "react";
import {
  AbsoluteFill,
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Background, Saturn } from "./Artwork";
import "./design";

type Props = {
  title: string;
  tagline: string;
  url: string;
  style?: React.CSSProperties;
};

const ClosingInner: React.FC<Props> = ({ title, tagline, url, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        fontFamily: "Geist",
        color: "#eff5ff",
        overflow: "hidden",
        ...style,
      }}
    >
      <Background />
      <Interactive.Div
        name="Saturne — signature"
        style={{
          position: "absolute",
          left: 401,
          top: 485,
          scale: interpolate(
            frame,
            [0, 1.3 * fps, 3.8 * fps],
            [0.75, 1, 1.025],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
          opacity: interpolate(frame, [0, 0.6 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        <Saturn size={750} style={{ left: -375, top: -375 }} />
      </Interactive.Div>
      <div
        style={{
          position: "absolute",
          left: 777,
          top: 330,
          width: 1040,
          overflow: "hidden",
          paddingBottom: 10,
        }}
      >
        <Interactive.Div
          name="Marque finale"
          style={{
            fontSize: 157,
            fontWeight: 750,
            lineHeight: 1.05,
            letterSpacing: -10,
            translate: interpolate(
              frame,
              [0.15 * fps, 0.9 * fps],
              ["0px 190px", "0px 0px"],
              {
                easing: Easing.bezier(0.16, 1, 0.3, 1),
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              },
            ),
          }}
        >
          {title}
        </Interactive.Div>
      </div>
      <Interactive.Div
        name="Invitation à jouer"
        style={{
          position: "absolute",
          top: 532,
          left: 785,
          fontSize: 53,
          letterSpacing: -2,
          fontWeight: 450,
          color: "#b9cae0",
          opacity: interpolate(frame, [0.4 * fps, 1.05 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          translate: interpolate(
            frame,
            [0.4 * fps, 1.05 * fps],
            ["0px 32px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        {tagline}
      </Interactive.Div>
      <Interactive.Div
        name="Adresse du site"
        style={{
          position: "absolute",
          top: 674,
          left: 785,
          display: "flex",
          alignItems: "center",
          gap: 34,
          padding: "23px 31px",
          borderRadius: 7,
          background: "#9ae7ff",
          color: "#071324",
          fontSize: 36,
          fontWeight: 550,
          letterSpacing: -1,
          opacity: interpolate(frame, [0.7 * fps, 1.2 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          translate: interpolate(
            frame,
            [0.7 * fps, 1.2 * fps],
            ["0px 28px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        <span>{url}</span>
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
          <path
            d="M6 16h20M18 8l8 8-8 8"
            stroke="currentColor"
            strokeWidth="2.2"
          />
        </svg>
      </Interactive.Div>
      <Interactive.Div
        name="Plateformes"
        style={{
          position: "absolute",
          left: 785,
          top: 813,
          fontSize: 22,
          color: "#8d9eb9",
          letterSpacing: 0.5,
          opacity: interpolate(frame, [0.9 * fps, 1.4 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        macOS · Apple Silicon & Intel
      </Interactive.Div>
    </AbsoluteFill>
  );
};

const schema = {
  title: { type: "text-content", default: "SATURNFN", description: "Marque" },
  tagline: {
    type: "text-content",
    default: "Reviens dans la partie.",
    description: "Signature finale",
  },
  url: {
    type: "text-content",
    default: "saturnfn.invalid",
    description: "Adresse du site",
  },
} as const satisfies InteractivitySchema;

export const Closing = Interactive.withSchema({
  Component: ClosingInner,
  componentName: "<Closing>",
  schema,
  wrapInSequence: true,
});
