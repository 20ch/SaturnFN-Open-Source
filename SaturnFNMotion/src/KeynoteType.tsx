import React from "react";
import {
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { clamp, ease } from "./design";

type Props = {
  text: string;
  name: string;
  delay?: number;
  exitAt?: number;
  accent?: string;
  style?: React.CSSProperties;
};

// Each word follows the same template with a 55 ms offset. Every position and
// blur is a function of the frame, including when seeking backwards in Studio.
export const KeynoteType: React.FC<Props> = ({
  text,
  name,
  delay = 0,
  exitAt,
  accent,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <Interactive.Div
      name={name}
      style={{
        position: "absolute",
        left: 120,
        right: 120,
        fontFamily: "Geist",
        fontSize: 180,
        fontWeight: 600,
        lineHeight: 1.12,
        letterSpacing: -9,
        textAlign: "center",
        display: "flex",
        justifyContent: "center",
        gap: ".22em",
        opacity:
          exitAt === undefined
            ? 1
            : interpolate(
                frame,
                [exitAt * fps, (exitAt + 0.23) * fps],
                [1, 0],
                clamp,
              ),
        translate:
          exitAt === undefined
            ? undefined
            : `0px ${interpolate(frame, [exitAt * fps, (exitAt + 0.23) * fps], [0, -44], { ...clamp, easing: Easing.bezier(0.4, 0, 1, 1) })}px`,
        ...style,
      }}
    >
      {text.split(" ").map((word, index) => (
        <span
          key={`${index}-${word}`}
          style={{
            display: "inline-block",
            whiteSpace: "nowrap",
            paddingBottom: ".08em",
            opacity: interpolate(
              frame,
              [
                (delay + index * 0.055) * fps,
                (delay + index * 0.055 + 0.26) * fps,
              ],
              [0, 1],
              clamp,
            ),
            translate: `0px ${interpolate(frame, [(delay + index * 0.055) * fps, (delay + index * 0.055 + 0.62) * fps], [72, 0], { ...clamp, easing: ease })}px`,
            scale: interpolate(
              frame,
              [
                (delay + index * 0.055) * fps,
                (delay + index * 0.055 + 0.62) * fps,
              ],
              [0.94, 1],
              { ...clamp, easing: ease },
            ),
            filter: `blur(${interpolate(frame, [(delay + index * 0.055) * fps, (delay + index * 0.055 + 0.48) * fps], [15, 0], { ...clamp, easing: ease })}px)`,
            ...(accent === word
              ? {
                  color: "transparent",
                  backgroundImage:
                    "linear-gradient(115deg, #41b9f8 3%, #687bff 48%, #b66be4 87%)",
                  backgroundSize: "160% 100%",
                  backgroundPosition: `${interpolate(frame, [delay * fps, (delay + 2) * fps], [10, 90], clamp)}% 50%`,
                  backgroundClip: "text",
                  WebkitBackgroundClip: "text",
                }
              : {}),
          }}
        >
          {word}
        </span>
      ))}
    </Interactive.Div>
  );
};

export const GentleCaption: React.FC<Props> = ({
  text,
  name,
  delay = 0,
  exitAt,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <Interactive.Div
      name={name}
      style={{
        position: "absolute",
        left: 120,
        right: 120,
        textAlign: "center",
        fontFamily: "Geist",
        fontSize: 46,
        lineHeight: 1.3,
        fontWeight: 450,
        letterSpacing: -1.5,
        opacity:
          interpolate(
            frame,
            [delay * fps, (delay + 0.4) * fps],
            [0, 1],
            clamp,
          ) *
          (exitAt === undefined
            ? 1
            : interpolate(
                frame,
                [exitAt * fps, (exitAt + 0.2) * fps],
                [1, 0],
                clamp,
              )),
        translate: `0px ${interpolate(frame, [delay * fps, (delay + 0.55) * fps], [22, 0], { ...clamp, easing: ease })}px`,
        ...style,
      }}
    >
      {text}
    </Interactive.Div>
  );
};
