import { AbsoluteFill } from "remotion";
import { Arrow, SaturnMark, WaterArt } from "./Elements";

const NavIcon = ({ kind }: { kind: number }) => (
  <svg width="27" height="27" viewBox="0 0 28 28" fill="none">
    {kind === 0 ? (
      <>
        <rect
          x="4"
          y="4"
          width="8"
          height="8"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <rect
          x="16"
          y="4"
          width="8"
          height="8"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <rect
          x="4"
          y="16"
          width="8"
          height="8"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <rect
          x="16"
          y="16"
          width="8"
          height="8"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.8"
        />
      </>
    ) : kind === 1 ? (
      <>
        <path d="M5 10h18l-2 14H7Z" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M10 11V8a4 4 0 0 1 8 0v3"
          stroke="currentColor"
          strokeWidth="1.8"
        />
      </>
    ) : (
      <>
        <circle cx="11" cy="10" r="4" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M3 24v-3a8 8 0 0 1 16 0v3m0-19a4 4 0 0 1 0 8m3 3a7 7 0 0 1 3 6"
          stroke="currentColor"
          strokeWidth="1.8"
        />
      </>
    )}
  </svg>
);

export const LauncherArt = ({ pressed = 0 }: { pressed?: number }) => (
  <div
    style={{
      position: "absolute",
      width: 1160,
      height: 590,
      borderRadius: 27,
      overflow: "hidden",
      background: "#111521",
      border: "1px solid #ffffff70",
      boxShadow: "0 40px 95px #172b4f35, 0 8px 20px #172b4f15",
      color: "#f1f5ff",
      fontFamily: "Geist",
    }}
  >
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        width: 176,
        background: "#0c101a",
        borderRight: "1px solid #ffffff0c",
      }}
    />
    <div
      style={{
        position: "absolute",
        height: 65,
        top: 0,
        left: 0,
        right: 0,
        borderBottom: "1px solid #ffffff0b",
        display: "flex",
        alignItems: "center",
        padding: "0 27px",
        boxSizing: "border-box",
      }}
    >
      <div style={{ display: "flex", gap: 8, width: 145 }}>
        {["#ff665e", "#f4c34d", "#50c482"].map((color) => (
          <div
            key={color}
            style={{
              width: 12,
              height: 12,
              borderRadius: 8,
              background: color,
            }}
          />
        ))}
      </div>
      <SaturnMark size={35} />
      <span
        style={{
          fontSize: 22,
          fontWeight: 650,
          letterSpacing: -0.8,
          marginLeft: 12,
        }}
      >
        SaturnFN
      </span>
      <div
        style={{
          marginLeft: "auto",
          display: "flex",
          alignItems: "center",
          gap: 9,
          fontSize: 16,
          color: "#a2b4cf",
        }}
      >
        <div
          style={{
            width: 7,
            height: 7,
            background: "#7fdcae",
            borderRadius: 5,
          }}
        />
        Online
      </div>
    </div>
    <div
      style={{
        position: "absolute",
        left: 16,
        top: 102,
        width: 143,
        height: 55,
        borderRadius: 12,
        background: "#243b61",
        color: "#c5e5ff",
        display: "flex",
        alignItems: "center",
        gap: 12,
        paddingLeft: 16,
        boxSizing: "border-box",
        fontSize: 18,
      }}
    >
      <NavIcon kind={0} />
      Library
    </div>
    <div
      style={{
        position: "absolute",
        left: 32,
        top: 187,
        display: "flex",
        gap: 12,
        alignItems: "center",
        color: "#77849a",
        fontSize: 18,
      }}
    >
      <NavIcon kind={1} />
      Shop
    </div>
    <div
      style={{
        position: "absolute",
        left: 32,
        top: 265,
        display: "flex",
        gap: 12,
        alignItems: "center",
        color: "#77849a",
        fontSize: 18,
      }}
    >
      <NavIcon kind={2} />
      Friends
    </div>
    <div
      style={{
        position: "absolute",
        left: 216,
        top: 87,
        fontSize: 32,
        fontWeight: 600,
        letterSpacing: -1,
      }}
    >
      Your library
    </div>
    <div
      style={{
        position: "absolute",
        left: 216,
        top: 143,
        width: 900,
        height: 290,
        borderRadius: 19,
        overflow: "hidden",
        border: "1px solid #ffffff1a",
      }}
    >
      <AbsoluteFill>
        <WaterArt />
      </AbsoluteFill>
      <AbsoluteFill
        style={{ background: "linear-gradient(90deg, #0b2d6a66, transparent)" }}
      />
      <div
        style={{
          position: "absolute",
          left: 35,
          top: 43,
          fontSize: 21,
          letterSpacing: 4,
          color: "#c0e3ff",
        }}
      >
        CHAPTER 2
      </div>
      <div
        style={{
          position: "absolute",
          left: 30,
          top: 88,
          fontSize: 86,
          fontWeight: 650,
          letterSpacing: -5,
        }}
      >
        Season 3.
      </div>
      <div
        style={{
          position: "absolute",
          left: 35,
          bottom: 34,
          fontSize: 20,
          color: "#bde1ff",
        }}
      >
        Your island is waiting.
      </div>
      <div
        style={{
          position: "absolute",
          right: 18,
          top: -18,
          fontSize: 282,
          fontWeight: 650,
          letterSpacing: -25,
          lineHeight: 1.12,
          color: "#d6f4ff88",
        }}
      >
        03
      </div>
    </div>
    <div
      style={{
        position: "absolute",
        left: 218,
        top: 465,
        fontSize: 35,
        fontWeight: 600,
        letterSpacing: -1,
      }}
    >
      Fortnite
    </div>
    <div
      style={{
        position: "absolute",
        left: 218,
        top: 517,
        fontSize: 19,
        color: "#8496b1",
      }}
    >
      Ready when you are.
    </div>
    <div
      style={{
        position: "absolute",
        left: 820,
        top: 470,
        width: 280,
        height: 78,
        borderRadius: 16,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 22,
        background: "#2768ff",
        color: "white",
        fontSize: 34,
        fontWeight: 600,
        letterSpacing: -1,
        scale: 1 - pressed * 0.06,
      }}
    >
      Play
      <Arrow size={32} />
    </div>
  </div>
);
