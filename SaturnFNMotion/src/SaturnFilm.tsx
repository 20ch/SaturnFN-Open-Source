import {
  AbsoluteFill,
  Composition,
  Series,
  staticFile,
  useVideoConfig,
} from "remotion";
import { Audio } from "@remotion/media";
import { IntroFlow } from "./campaign/IntroFlow";
import { SeasonFlow } from "./campaign/SeasonFlow";
import { MacFlow } from "./campaign/MacFlow";
import { SquadFlow } from "./campaign/SquadFlow";
import { FinalFlow } from "./campaign/FinalFlow";

export const SaturnFilm = () => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: "#f5f5f7" }}>
      <Series>
        <Series.Sequence
          name="01 — Question → Search → Portal"
          durationInFrames={4 * fps}
          premountFor={fps}
        >
          <IntroFlow
            question="Miss the old"
            subject="Fortnite?"
            response="Let’s go back."
            query="Fortnite, Chapter 2"
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="02 — Season → Perspective gallery"
          durationInFrames={4 * fps}
          premountFor={fps}
        >
          <SeasonFlow
            chapter="Chapter 2."
            season="Season 3."
            caption="The island. The memories. All back."
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="03 — Your Mac → Launcher → Play"
          durationInFrames={4 * fps}
          premountFor={fps}
        >
          <MacFlow
            answer="Of course."
            detail="Apple silicon. Intel. Your Mac."
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="04 — Modes → Your party → Drop"
          durationInFrames={4 * fps}
          premountFor={fps}
        >
          <SquadFlow
            question="Going solo?"
            answer="Bring your people."
            premountFor={fps}
          />
        </Series.Sequence>
        <Series.Sequence
          name="05 — Drop back in → SaturnFN"
          durationInFrames={4 * fps}
          premountFor={fps}
        >
          <FinalFlow
            brand="SaturnFN"
            tagline="Your next chapter starts here."
            url="saturnfn.invalid"
            premountFor={fps}
          />
        </Series.Sequence>
      </Series>
      <Audio
        name="120 BPM — original electronic score + UI sound design"
        src={staticFile("saturn-campaign.wav")}
        premountFor={fps}
        volume={0.82}
      />
    </AbsoluteFill>
  );
};

export const MainComposition = () => (
  <Composition
    id="SaturnFNCampaign"
    component={SaturnFilm}
    width={1920}
    height={1080}
    fps={60}
    durationInFrames={1200}
  />
);
