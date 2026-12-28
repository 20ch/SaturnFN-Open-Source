import { AbsoluteFill, staticFile, useVideoConfig } from "remotion";
import { Audio } from "@remotion/media";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { wipe } from "@remotion/transitions/wipe";
import { Opening } from "./Opening";
import { Season } from "./Season";
import { Closing } from "./Closing";
import { Frame } from "./Artwork";

export const ClassicFilm = () => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: "#050914" }}>
      <TransitionSeries>
        <TransitionSeries.Sequence
          name="01 — SaturnFN"
          durationInFrames={3.2 * fps}
          premountFor={fps}
        >
          <Opening title="SATURNFN" subtitle="Fortnite. De retour sur Mac." />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition
          presentation={wipe({ direction: "from-left" })}
          timing={linearTiming({ durationInFrames: 0.3 * fps })}
        />
        <TransitionSeries.Sequence
          name="02 — Chapitre 2, Saison 3"
          durationInFrames={3.6 * fps}
          premountFor={fps}
        >
          <Season
            chapter="CHAPITRE 2."
            season="SAISON 3."
            caption="L’île inondée. Les souvenirs intacts."
          />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition
          presentation={wipe({ direction: "from-left" })}
          timing={linearTiming({ durationInFrames: 0.3 * fps })}
        />
        <TransitionSeries.Sequence
          name="03 — Reviens dans la partie"
          durationInFrames={3.8 * fps}
          premountFor={fps}
        >
          <Closing
            title="SATURNFN"
            tagline="Reviens dans la partie."
            url="saturnfn.invalid"
          />
        </TransitionSeries.Sequence>
      </TransitionSeries>
      <Frame />
      <Audio
        name="Identité sonore — synthèse procédurale"
        src={staticFile("saturn-classic-soundtrack.wav")}
        premountFor={fps}
        volume={0.75}
      />
    </AbsoluteFill>
  );
};
