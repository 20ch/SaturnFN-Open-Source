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

type Props = { title: string; subtitle: string; style?: React.CSSProperties };

const OpeningInner: React.FC<Props> = ({ title, subtitle, style }) => {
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
        name="Apparition de Saturne"
        style={{
          position: "absolute",
          left: 960,
          top: 340,
          opacity: interpolate(frame, [0, 0.55 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          scale: interpolate(
            frame,
            [0, 1.2 * fps, 3.2 * fps],
            [0.55, 1, 1.025],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
          rotate: interpolate(frame, [0, 1.5 * fps], ["-14deg", "0deg"], {
            easing: Easing.bezier(0.16, 1, 0.3, 1),
            extrapolateRight: "clamp",
          }),
        }}
      >
        <Saturn size={650} style={{ left: -325, top: -325 }} />
      </Interactive.Div>
      <Interactive.Div
        name="Halo orbital"
        style={{
          position: "absolute",
          left: 960,
          top: 340,
          width: 920,
          height: 920,
          marginLeft: -460,
          marginTop: -460,
          border: "1px solid #74bfff18",
          borderRadius: "50%",
          scale: interpolate(frame, [0, 1.5 * fps], [0.35, 1], {
            easing: Easing.bezier(0.16, 1, 0.3, 1),
            extrapolateRight: "clamp",
          }),
          opacity: interpolate(frame, [0, 0.4 * fps, 2 * fps], [0, 0.7, 0.2], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 600,
          left: 100,
          right: 100,
          display: "flex",
          justifyContent: "center",
          overflow: "hidden",
          paddingBottom: 14,
        }}
      >
        <Interactive.Div
          name="SATURNFN — titre"
          style={{
            fontSize: 214,
            lineHeight: 1,
            fontWeight: 750,
            letterSpacing: -13,
            translate: interpolate(
              frame,
              [0.28 * fps, 1.05 * fps],
              ["0px 240px", "0px 0px"],
              {
                easing: Easing.bezier(0.16, 1, 0.3, 1),
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              },
            ),
            opacity: interpolate(frame, [0.28 * fps, 0.7 * fps], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            }),
          }}
        >
          {title}
        </Interactive.Div>
      </div>
      <Interactive.Div
        name="Signature d’ouverture"
        style={{
          position: "absolute",
          top: 853,
          left: 140,
          right: 140,
          textAlign: "center",
          fontSize: 43,
          fontWeight: 400,
          color: "#b3c0d9",
          letterSpacing: -0.8,
          opacity: interpolate(frame, [0.75 * fps, 1.35 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          translate: interpolate(
            frame,
            [0.75 * fps, 1.35 * fps],
            ["0px 24px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        {subtitle}
      </Interactive.Div>
    </AbsoluteFill>
  );
};

const schema = {
  title: { type: "text-content", default: "SATURNFN", description: "Marque" },
  subtitle: {
    type: "text-content",
    default: "Fortnite. De retour sur Mac.",
    description: "Signature",
  },
} as const satisfies InteractivitySchema;

export const Opening = Interactive.withSchema({
  Component: OpeningInner,
  componentName: "<Opening>",
  schema,
  wrapInSequence: true,
});
