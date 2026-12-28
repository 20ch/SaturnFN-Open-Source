import React from "react";
import {
  AbsoluteFill,
  Interactive,
  useCurrentFrame,
  useVideoConfig,
  type InteractivitySchema,
} from "remotion";
import { Arrow, Avatar, Check, Kinetic, Paper, Pointer } from "./Elements";
import { between, mix, move, p, pop } from "./motion";

type Props = { question: string; answer: string; style?: React.CSSProperties };
const colors = ["#7394ec", "#56b9bf", "#9580d9", "#df9d75"];

const ModeIcon = ({
  count,
  arena = false,
}: {
  count: number;
  arena?: boolean;
}) => (
  <div
    style={{
      position: "absolute",
      inset: 0,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: count === 4 ? 0 : 9,
    }}
  >
    {arena ? (
      <svg width="100" height="115" viewBox="0 0 100 115" fill="none">
        <path
          d="m50 4 44 30-14 53-30 23-30-23L6 34Z"
          fill="#7e8ae0"
          stroke="#b2baff"
          strokeWidth="3"
        />
        <path d="m50 26 20 34-20 27-20-27Z" fill="#f1f3ff" />
      </svg>
    ) : (
      Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          style={{
            marginLeft: count === 4 && i > 0 ? -16 : 0,
            translate: `0px ${count === 4 && i % 2 ? 12 : 0}px`,
          }}
        >
          <Avatar color={colors[i]} size={count === 4 ? 65 : 87} />
        </div>
      ))
    )}
  </div>
);

const SquadFlowInner: React.FC<Props> = ({ question, answer, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const select = move(frame, fps, 2.25, 2.86);
  const ready = p(frame, fps, 3, 3.4);
  const portal = move(frame, fps, 3.55, 4);
  const click = between(frame, fps, 2.14, 2.24, 0.05);
  return (
    <AbsoluteFill
      style={{
        fontFamily: "Geist",
        color: "#222432",
        overflow: "hidden",
        ...style,
      }}
    >
      <Paper />
      <div
        style={{
          position: "absolute",
          left: 960,
          top: mix(540, 253, p(frame, fps, 0.04, 0.65)),
          width: 420,
          height: 96,
          translate: "-50% -50%",
          borderRadius: 48,
          background: "#fff",
          border: "1px solid #e5e7ed",
          boxShadow: "0 20px 60px #152e5719",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          fontSize: 34,
          fontWeight: 550,
          letterSpacing: -1,
          opacity: 1 - p(frame, fps, 0.37, 0.72),
          scale: mix(1, 0.8, p(frame, fps, 0.37, 0.72)),
        }}
      >
        Choose your mode.
      </div>
      <Kinetic name="Going solo?" start={0.42} end={1.28} top={195} size={116}>
        {question}
      </Kinetic>
      <Kinetic
        name="Bring your people"
        start={1.38}
        end={2.65}
        top={195}
        size={116}
        accent="people."
      >
        {answer}
      </Kinetic>
      <Kinetic
        name="Ready to drop?"
        start={2.82}
        top={244}
        size={115}
        style={{ opacity: 1 - portal }}
      >
        Ready to drop?
      </Kinetic>
      {["Solo", "Duo", "Squads", "Arena"].map((label, i) => {
        const s = pop(frame, fps, 0.49 + i * 0.085);
        const selected = i === 2;
        const x = selected
          ? mix(1170, 960, select)
          : mix(960, 330 + i * 420, s) + (i < 2 ? -1 : 1) * select * 1000;
        const y = selected
          ? mix(610, 621, select)
          : mix(780, 610, s) + select * 120;
        const w = selected ? mix(312, 1080, select) : 312;
        const h = selected ? mix(350, 246, select) : 350;
        return (
          <Interactive.Div
            name={`Mode ${label}`}
            key={label}
            style={{
              position: "absolute",
              left: x,
              top: y,
              width: w,
              height: h,
              translate: "-50% -50%",
              borderRadius: mix(28, 38, selected ? select : 0),
              border: `2px solid ${selected && frame / fps > 2.13 ? "#80a7ff" : "#ffffff"}`,
              background: "#fff",
              boxShadow:
                selected && frame / fps > 2.13
                  ? "0 18px 70px #3973ef22, 0 0 0 6px #3a75ff0b"
                  : "0 20px 55px #172c5710",
              opacity:
                p(frame, fps, 0.49 + i * 0.085, 0.7 + i * 0.085) *
                (selected ? 1 : 1 - select),
              scale: mix(0.65, 1, s),
              rotate: `${(1 - s) * (i - 1.5) * 12}deg`,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "absolute",
                inset: 0,
                opacity: selected ? 1 - p(frame, fps, 2.25, 2.43) : 1,
              }}
            >
              <div
                style={{
                  position: "absolute",
                  left: 15,
                  right: 15,
                  top: 15,
                  height: 219,
                  borderRadius: 19,
                  background: ["#edf1ff", "#e8f5f5", "#eeeafa", "#edf0fe"][i],
                }}
              >
                <ModeIcon count={[1, 2, 4, 0][i]} arena={i === 3} />
              </div>
              <div
                style={{
                  position: "absolute",
                  left: 28,
                  top: 261,
                  fontSize: 34,
                  fontWeight: 600,
                  letterSpacing: -1,
                }}
              >
                {label}
              </div>
              {selected && (
                <div
                  style={{
                    position: "absolute",
                    right: 27,
                    top: 267,
                    color: "#4c7bf2",
                    opacity: p(frame, fps, 2.13, 2.3),
                  }}
                >
                  <Check size={30} />
                </div>
              )}
            </div>
            {selected && (
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: (h - (246 * w) / 1080) / 2,
                  width: 1080,
                  height: 246,
                  opacity: p(frame, fps, 2.48, 2.8),
                  scale: w / 1080,
                  transformOrigin: "top left",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    left: 40,
                    top: 28,
                    fontSize: 28,
                    fontWeight: 600,
                    letterSpacing: -0.8,
                  }}
                >
                  Your party
                </div>
                <div
                  style={{
                    position: "absolute",
                    left: 40,
                    top: 88,
                    display: "flex",
                    gap: 32,
                  }}
                >
                  {["You", "Nova", "Luna", "Orbit"].map((name, j) => (
                    <div key={name} style={{ width: 93, textAlign: "center" }}>
                      <Avatar color={colors[j]} size={76} />
                      <div
                        style={{ fontSize: 18, marginTop: 8, color: "#7a8291" }}
                      >
                        {name}
                      </div>
                    </div>
                  ))}
                </div>
                <div
                  style={{
                    position: "absolute",
                    right: 188,
                    top: 108,
                    display: "flex",
                    alignItems: "center",
                    gap: 11,
                    color: "#79948d",
                    fontSize: 23,
                    opacity: ready,
                  }}
                >
                  <Check size={25} />4 / 4 ready
                </div>
                <div
                  style={{
                    position: "absolute",
                    right: 33,
                    top: 72,
                    width: 104,
                    height: 104,
                    borderRadius: 55,
                    background: "#2768ff",
                    color: "white",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Arrow size={46} />
                </div>
              </div>
            )}
          </Interactive.Div>
        );
      })}
      <div style={{ opacity: between(frame, fps, 1.78, 2.42, 0.08) }}>
        <Pointer
          x={mix(1490, 1170, p(frame, fps, 1.78, 2.13))}
          y={mix(940, 620, p(frame, fps, 1.78, 2.13))}
          pressed={click}
        />
      </div>
      <div style={{ opacity: between(frame, fps, 3.18, 3.6, 0.08) }}>
        <Pointer
          x={mix(1590, 1407, p(frame, fps, 3.18, 3.5))}
          y={mix(880, 621, p(frame, fps, 3.18, 3.5))}
          pressed={p(frame, fps, 3.49, 3.56)}
        />
      </div>
      <div
        style={{
          position: "absolute",
          left: 1415,
          top: 621,
          width: 4400,
          height: 4400,
          translate: "-50% -50%",
          scale: portal,
          opacity: portal > 0 ? 1 : 0,
          borderRadius: "50%",
          background: "#2768ff",
        }}
      />
    </AbsoluteFill>
  );
};
const schema = {
  question: {
    type: "text-content",
    default: "Going solo?",
    description: "Squad question",
  },
  answer: {
    type: "text-content",
    default: "Bring your people.",
    description: "Squad answer",
  },
} as const satisfies InteractivitySchema;
export const SquadFlow = Interactive.withSchema({
  Component: SquadFlowInner,
  componentName: "<SquadFlow>",
  schema,
  wrapInSequence: true,
});
