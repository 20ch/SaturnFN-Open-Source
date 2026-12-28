import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import {
  DirBlur,
  Grain,
  KineticLine,
  RippleFilter,
  useTime,
  Vignette,
  WaveStroke,
} from "../primitives";
import { color, ease, font, lerp, prog, waveLine, wavePath } from "../theme";

const TITLE = "SEASON 13";
const WATER = 700;

/**
 * 4.5–8.5 s. We surface into the flooded island; the season title rises out of
 * the sea and settles on the waterline, cut in two like on the launcher.
 */
export const Season: React.FC = () => {
  const t = useTime();
  const surface = lerp(-140, 1240, prog(t, 0, 1.15, ease.inOut));
  const phase = t * 2;
  const camera = lerp(1.17, 1.05, prog(t, 0, 4, ease.soft));
  const exit = prog(t, 3.55, 0.45, ease.in);
  // Focus pull: the island softens behind the title as it rises.
  const focus = prog(t, 1.0, 1.4, ease.inOut);

  const photo = (filter?: string) => (
    <AbsoluteFill
      style={{
        transform: `scale(${camera}) translateY(${lerp(-18, 0, prog(t, 0, 4))}px)`,
      }}
    >
      <Img
        src={staticFile("film/ocean.jpg")}
        style={{ width: "100%", height: "100%", objectFit: "cover", filter }}
      />
    </AbsoluteFill>
  );

  const title = (submerged: boolean) => (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: WATER - 196,
        display: "flex",
        justifyContent: "center",
        fontFamily: font.display,
        fontWeight: 800,
        fontSize: 318,
        lineHeight: 0.86,
        letterSpacing: "-0.005em",
        color: submerged ? "rgba(127,214,194,0.66)" : color.foam,
        filter: submerged
          ? undefined
          : "drop-shadow(0 6px 26px rgba(0,16,22,0.35))",
      }}
    >
      {TITLE.split("").map((ch, i) => {
        const rise = prog(t, 0.95 + i * 0.05, 1.05, ease.out);
        return (
          <span
            key={i}
            style={{
              display: "inline-block",
              whiteSpace: "pre",
              transform: `translateY(${((1 - rise) * 330).toFixed(1)}px)`,
            }}
          >
            {ch}
          </span>
        );
      })}
    </div>
  );

  return (
    <AbsoluteFill style={{ background: color.abyss, overflow: "hidden" }}>
      <DirBlur
        y={exit * 70}
        style={{ transform: `translateY(${-exit * 1000}px)` }}
      >
        {/* Above the surface we are rising through. */}
        <AbsoluteFill
          style={{
            clipPath: `path('${wavePath(surface, phase * 1.4, "above", 14)}')`,
          }}
        >
          {photo(
            `saturate(1.06) blur(${(focus * 7).toFixed(2)}px) brightness(${1 - focus * 0.14})`,
          )}
          <AbsoluteFill
            style={{
              background:
                "linear-gradient(180deg, rgba(4,18,26,0.42) 0%, rgba(4,18,26,0) 34%, rgba(4,18,26,0) 70%, rgba(4,18,26,0.5) 100%)",
            }}
          />
          {/* The title, in two halves around the sea's waterline. */}
          <AbsoluteFill
            style={{
              clipPath: `path('${wavePath(WATER, phase, "above", 6)}')`,
            }}
          >
            {title(false)}
          </AbsoluteFill>
          <RippleFilter id="season-ripple" scale={14} seed={7} />
          <AbsoluteFill
            style={{
              clipPath: `path('${wavePath(WATER, phase, "below", 6)}')`,
              filter: "url(#season-ripple)",
            }}
          >
            {title(true)}
          </AbsoluteFill>
          <WaveStroke
            d={waveLine(WATER, phase, 6)}
            opacity={prog(t, 0.75, 0.6)}
            width={2}
          />
          <KineticLine
            words={[
              { text: "FORTNITE", at: 1.75 },
              { text: "·", at: 1.85, color: color.seafoam },
              { text: "CHAPTER 2", at: 1.95 },
            ]}
            size={34}
            y={WATER - 262}
            color={color.foam}
            weight={600}
            tracking={0.32}
            appear={0.7}
          />
        </AbsoluteFill>
        {/* Still under water: the same view, refracted and tinted. */}
        <AbsoluteFill
          style={{
            clipPath: `path('${wavePath(surface, phase * 1.4, "below", 14)}')`,
          }}
        >
          {photo("blur(5px) saturate(0.8)")}
          <AbsoluteFill
            style={{
              background:
                "linear-gradient(180deg, rgba(127,214,194,0.35), rgba(18,90,104,0.7) 40%, rgba(4,30,40,0.92))",
            }}
          />
        </AbsoluteFill>
        <WaveStroke
          d={waveLine(surface, phase * 1.4, 14)}
          opacity={surface > -80 && surface < 1160 ? 1 : 0}
          width={3}
        />
      </DirBlur>
      <Vignette strength={0.45} />
      <Grain opacity={0.07} />
    </AbsoluteFill>
  );
};
