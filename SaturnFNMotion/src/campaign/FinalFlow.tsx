import React from "react";
import {
  AbsoluteFill,
  Interactive,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Fluid, Kinetic, SaturnMark, SmallCopy } from "./Elements";
import { between, mix, move, p, pop } from "./motion";

type Props = {
  brand: string;
  tagline: string;
  url: string;
  style?: React.CSSProperties;
};
const FinalFlowInner: React.FC<Props> = ({ brand, tagline, url, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = pop(frame, fps, 1.26);
  const orbit = move(frame, fps, 0.12, 1.18);
  return (
    <AbsoluteFill
      style={{
        fontFamily: "Geist",
        overflow: "hidden",
        color: "white",
        ...style,
      }}
    >
      <Fluid phase={16} />
      <AbsoluteFill
        style={{ background: "#2768ff", opacity: 1 - p(frame, fps, 0, 0.45) }}
      />
      <svg
        width="1920"
        height="1080"
        style={{
          position: "absolute",
          opacity: between(frame, fps, 0.07, 1.5, 0.2),
        }}
      >
        <ellipse
          cx="960"
          cy="540"
          rx={mix(80, 1550, orbit)}
          ry={mix(35, 800, orbit)}
          fill="none"
          stroke="#e0f5ff"
          strokeWidth="3"
          opacity={0.6 * (1 - orbit)}
          transform={`rotate(${mix(-40, -20, orbit)} 960 540)`}
        />
        <ellipse
          cx="960"
          cy="540"
          rx={mix(40, 1250, orbit)}
          ry={mix(15, 550, orbit)}
          fill="none"
          stroke="#dce8ff"
          strokeWidth="1.5"
          opacity={0.4 * (1 - orbit)}
          transform="rotate(20 960 540)"
        />
      </svg>
      <Kinetic
        name="Drop back in"
        start={0.16}
        end={1.17}
        top={419}
        size={178}
        color="white"
      >
        Drop back in.
      </Kinetic>
      <Interactive.Div
        name="SaturnFN — moving brand lockup"
        style={{
          position: "absolute",
          top: 425,
          left: 280,
          right: 280,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 38,
          opacity: p(frame, fps, 1.24, 1.56),
          translate: `${(1 - enter) * 430}px 0px`,
          scale: mix(0.9, 1, enter),
          rotate: `${(1 - enter) * 3}deg`,
        }}
      >
        <div style={{ rotate: `${mix(-55, 0, pop(frame, fps, 1.3))}deg` }}>
          <SaturnMark size={215} white />
        </div>
        <div
          style={{
            fontSize: 190,
            fontWeight: 650,
            letterSpacing: -11,
            lineHeight: 1.05,
          }}
        >
          {brand}
        </div>
      </Interactive.Div>
      <SmallCopy
        name="Next chapter"
        top={702}
        start={1.7}
        color="#c6d9f6"
        style={{ fontSize: 43 }}
      >
        {tagline}
      </SmallCopy>
      <SmallCopy
        name="SaturnFN website"
        top={838}
        start={2.03}
        color="#e1efff"
        style={{ fontSize: 32, letterSpacing: -0.5 }}
      >
        {url}
      </SmallCopy>
    </AbsoluteFill>
  );
};
const schema = {
  brand: { type: "text-content", default: "SaturnFN", description: "Brand" },
  tagline: {
    type: "text-content",
    default: "Your next chapter starts here.",
    description: "Final tagline",
  },
  url: {
    type: "text-content",
    default: "saturnfn.invalid",
    description: "Website",
  },
} as const satisfies InteractivitySchema;
export const FinalFlow = Interactive.withSchema({
  Component: FinalFlowInner,
  componentName: "<FinalFlow>",
  schema,
  wrapInSequence: true,
});
