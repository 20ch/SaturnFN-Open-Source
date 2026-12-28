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
import { Background, Ocean, Saturn } from "./Artwork";
import "./design";

type Props = {
  chapter: string;
  season: string;
  caption: string;
  style?: React.CSSProperties;
};

const SeasonInner: React.FC<Props> = ({ chapter, season, caption, style }) => {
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
      <Background variant="ocean" />
      <Ocean />
      <Interactive.Div
        name="Planète filaire"
        style={{
          position: "absolute",
          left: 1400,
          top: 452,
          opacity: interpolate(frame, [0.1 * fps, 0.8 * fps], [0, 0.95], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          scale: interpolate(frame, [0, 3.6 * fps], [0.85, 1.04], {
            easing: Easing.bezier(0.16, 1, 0.3, 1),
            extrapolateRight: "clamp",
          }),
        }}
      >
        <Saturn wire size={850} style={{ left: -425, top: -425 }} />
      </Interactive.Div>
      <Interactive.Div
        name="Replonge"
        style={{
          position: "absolute",
          left: 140,
          top: 213,
          color: "#98accc",
          fontSize: 25,
          letterSpacing: 7,
          fontWeight: 500,
          opacity: interpolate(frame, [0.12 * fps, 0.55 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        REPLONGE DANS
      </Interactive.Div>
      <div
        style={{
          position: "absolute",
          left: 132,
          top: 294,
          width: 1120,
          overflow: "hidden",
          paddingBottom: 12,
        }}
      >
        <Interactive.Div
          name="Chapitre"
          style={{
            fontFamily: "Sofia",
            fontSize: 174,
            fontWeight: 750,
            lineHeight: 0.98,
            letterSpacing: -3,
            translate: interpolate(
              frame,
              [0.1 * fps, 0.8 * fps],
              ["0px 190px", "0px 0px"],
              {
                easing: Easing.bezier(0.16, 1, 0.3, 1),
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              },
            ),
          }}
        >
          {chapter}
        </Interactive.Div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 132,
          top: 463,
          width: 1100,
          overflow: "hidden",
          paddingBottom: 16,
        }}
      >
        <Interactive.Div
          name="Saison"
          style={{
            fontFamily: "Sofia",
            fontSize: 208,
            fontWeight: 750,
            lineHeight: 0.98,
            letterSpacing: -4,
            color: "#82e5ff",
            translate: interpolate(
              frame,
              [0.26 * fps, 0.95 * fps],
              ["0px 220px", "0px 0px"],
              {
                easing: Easing.bezier(0.16, 1, 0.3, 1),
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              },
            ),
          }}
        >
          {season}
        </Interactive.Div>
      </div>
      <Interactive.Div
        name="Souvenirs"
        style={{
          position: "absolute",
          left: 140,
          top: 713,
          fontSize: 39,
          letterSpacing: -0.8,
          color: "#b5c9e1",
          opacity: interpolate(frame, [0.6 * fps, 1.2 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          translate: interpolate(
            frame,
            [0.6 * fps, 1.2 * fps],
            ["0px 20px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        {caption}
      </Interactive.Div>
      <Interactive.Div
        name="Modes de jeu"
        style={{
          position: "absolute",
          top: 863,
          left: 140,
          display: "flex",
          alignItems: "center",
          gap: 28,
          fontSize: 29,
          fontWeight: 500,
          opacity: interpolate(frame, [0.85 * fps, 1.35 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        <span>SOLO</span>
        <span style={{ color: "#61c9e0" }}>·</span>
        <span>DUO</span>
        <span style={{ color: "#61c9e0" }}>·</span>
        <span>SQUADS</span>
        <span style={{ color: "#61c9e0" }}>·</span>
        <span>ARÈNE</span>
      </Interactive.Div>
    </AbsoluteFill>
  );
};

const schema = {
  chapter: {
    type: "text-content",
    default: "CHAPITRE 2.",
    description: "Chapitre",
  },
  season: { type: "text-content", default: "SAISON 3.", description: "Saison" },
  caption: {
    type: "text-content",
    default: "L’île inondée. Les souvenirs intacts.",
    description: "Description",
  },
} as const satisfies InteractivitySchema;

export const Season = Interactive.withSchema({
  Component: SeasonInner,
  componentName: "<Season>",
  schema,
  wrapInSequence: true,
});
