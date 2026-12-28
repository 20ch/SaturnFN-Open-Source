import React from "react";
import {
  AbsoluteFill,
  Interactive,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Arrow, Kinetic, Paper, Pointer, SearchIcon } from "./Elements";
import { between, mix, move, p, pop } from "./motion";

type Props = {
  question: string;
  subject: string;
  response: string;
  query: string;
  style?: React.CSSProperties;
};

const IntroFlowInner: React.FC<Props> = ({
  question,
  subject,
  response,
  query,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const leave = move(frame, fps, 1.45, 1.83);
  const expand = pop(frame, fps, 1.72);
  const zoom = move(frame, fps, 3.12, 3.72);
  const click = between(frame, fps, 3.04, 3.18, 0.07);
  const portal = move(frame, fps, 3.4, 4);
  return (
    <AbsoluteFill style={{ fontFamily: "Geist", overflow: "hidden", ...style }}>
      <Paper />
      <div
        style={{
          position: "absolute",
          inset: 0,
          scale: 1 + leave * 0.8,
          translate: `0px ${-leave * 380}px`,
          opacity: 1 - leave,
          transformOrigin: "960px 500px",
        }}
      >
        <Kinetic name="The opening question" start={0.05} top={312} size={139}>
          {question}
        </Kinetic>
        <Kinetic name="Fortnite?" start={0.18} top={472} size={197}>
          {subject}
        </Kinetic>
        <svg
          width="580"
          height="36"
          viewBox="0 0 580 36"
          style={{
            position: "absolute",
            left: 674,
            top: 690,
            overflow: "visible",
          }}
        >
          <path
            d="M10 16Q280-9 570 13"
            fill="none"
            stroke="#326aff"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray="570"
            strokeDashoffset={570 * (1 - p(frame, fps, 0.65, 1.14))}
          />
        </svg>
      </div>
      <div
        style={{
          position: "absolute",
          inset: 0,
          scale: 1 + zoom * 0.35,
          transformOrigin: "960px 540px",
        }}
      >
        <Kinetic
          name="Let’s go back"
          start={2.05}
          end={3.25}
          top={270}
          size={132}
          accent="back."
        >
          {response}
        </Kinetic>
        <Interactive.Div
          name="Search — elastic morph"
          style={{
            position: "absolute",
            left: 960,
            top: 545,
            width: mix(86, 790, expand),
            height: 100,
            borderRadius: 52,
            translate: "-50% -50%",
            scale: mix(0.4, 1, pop(frame, fps, 1.55)),
            opacity: p(frame, fps, 1.55, 1.7),
            background: "#fff",
            border: "1.5px solid #e3e5e9",
            boxShadow: "0 16px 50px #1d345818",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 30,
              top: 33,
              color: "#7e8491",
              opacity: p(frame, fps, 1.9, 2.1),
            }}
          >
            <SearchIcon size={34} />
          </div>
          <div
            style={{
              position: "absolute",
              left: 91,
              top: 29,
              fontSize: 34,
              fontWeight: 500,
              letterSpacing: -1.1,
              color: "#303443",
              whiteSpace: "nowrap",
              opacity: p(frame, fps, 1.94, 2.05),
            }}
          >
            {query.slice(0, Math.max(0, Math.floor((t - 1.96) * 34)))}
            <span
              style={{
                color: "#316cff",
                opacity: Math.floor(t * 4) % 2 === 0 ? 0.9 : 0.1,
              }}
            >
              │
            </span>
          </div>
          <div
            style={{
              position: "absolute",
              right: 13,
              top: 12,
              width: 76,
              height: 76,
              background: "#2768ff",
              color: "white",
              borderRadius: 40,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              scale: 1 - click * 0.15,
              opacity: p(frame, fps, 2.05, 2.25),
            }}
          >
            <Arrow size={36} />
          </div>
        </Interactive.Div>
        <div style={{ opacity: between(frame, fps, 2.65, 3.4, 0.12) }}>
          <Pointer
            x={mix(1470, 1302, p(frame, fps, 2.64, 3.07))}
            y={mix(815, 541, p(frame, fps, 2.64, 3.07))}
            pressed={click}
          />
        </div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 1300,
          top: 545,
          width: 4100,
          height: 4100,
          background: "#2768ff",
          borderRadius: "50%",
          translate: "-50% -50%",
          scale: portal,
          opacity: portal > 0 ? 1 : 0,
        }}
      />
    </AbsoluteFill>
  );
};
const schema = {
  question: {
    type: "text-content",
    default: "Miss the old",
    description: "Opening question",
  },
  subject: {
    type: "text-content",
    default: "Fortnite?",
    description: "Question subject",
  },
  response: {
    type: "text-content",
    default: "Let’s go back.",
    description: "Answer",
  },
  query: {
    type: "text-content",
    default: "Fortnite, Chapter 2",
    description: "Search query",
  },
} as const satisfies InteractivitySchema;
export const IntroFlow = Interactive.withSchema({
  Component: IntroFlowInner,
  componentName: "<IntroFlow>",
  schema,
  wrapInSequence: true,
});
