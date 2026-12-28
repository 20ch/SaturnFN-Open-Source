import { AbsoluteFill, Series, staticFile, useVideoConfig } from "remotion";
import { Audio } from "@remotion/media";
import { Nostalgia } from "./Nostalgia";
import { MacAnswer } from "./MacAnswer";
import { BrandAnswer } from "./BrandAnswer";

export const KeynoteFilm = () => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: "#f5f5f7" }}>
      <Series>
        <Series.Sequence
          name="01 — Miss the old Fortnite?"
          durationInFrames={3.3 * fps}
          premountFor={fps}
        >
          <Nostalgia
            question="Miss the old"
            subject="Fortnite?"
            answer="It’s back."
            detail="Chapter 2. Season 3."
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="02 — On a Mac?"
          durationInFrames={3 * fps}
          premountFor={fps}
        >
          <MacAnswer
            question="On a Mac?"
            answer="Yes. Your Mac."
            detail="Apple silicon. Intel. Both."
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="03 — How? SaturnFN."
          durationInFrames={3.7 * fps}
          premountFor={fps}
        >
          <BrandAnswer
            question="How?"
            brand="SaturnFN."
            tagline="Welcome back."
            url="saturnfn.invalid"
            premountFor={fps}
          />
        </Series.Sequence>
      </Series>
      <Audio
        name="Soft questions and answers — original synthesis"
        src={staticFile("saturn-keynote-soundtrack.wav")}
        premountFor={fps}
        volume={0.65}
      />
    </AbsoluteFill>
  );
};
