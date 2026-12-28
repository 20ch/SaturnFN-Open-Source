import { Composition, Folder } from "remotion";
import { MainComposition } from "./SaturnFilm";
import { Opening } from "./Opening";
import { Season } from "./Season";
import { Closing } from "./Closing";
import { Nostalgia } from "./Nostalgia";
import { MacAnswer } from "./MacAnswer";
import { BrandAnswer } from "./BrandAnswer";
import { ClassicFilm } from "./ClassicFilm";
import { KeynoteFilm } from "./KeynoteFilm";
import { IntroFlow } from "./campaign/IntroFlow";
import { SeasonFlow } from "./campaign/SeasonFlow";
import { MacFlow } from "./campaign/MacFlow";
import { SquadFlow } from "./campaign/SquadFlow";
import { FinalFlow } from "./campaign/FinalFlow";
import { Film, FILM_SECONDS, TIMELINE } from "./film/Film";
import { Tutorial, TUTORIAL_SECONDS } from "./tutorial/Tutorial";
import { adSeconds, LateGameAd } from "./ad/Ad";
import { Drop } from "./film/scenes/Drop";
import { End } from "./film/scenes/End";
import { Flood } from "./film/scenes/Flood";
import { Friends } from "./film/scenes/Friends";
import { Mac } from "./film/scenes/Mac";
import { Season as FilmSeason } from "./film/scenes/Season";
import { Wall } from "./film/scenes/Wall";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="SaturnFN"
        component={Film}
        width={1920}
        height={1080}
        fps={60}
        durationInFrames={Math.round(FILM_SECONDS * 60)}
      />
      <Composition
        id="SaturnFN-Tutoriel"
        component={Tutorial}
        width={1920}
        height={1080}
        fps={60}
        durationInFrames={Math.round(TUTORIAL_SECONDS * 60)}
        defaultProps={{ lang: "fr" as const }}
      />
      <Composition
        id="SaturnFN-Tutorial"
        component={Tutorial}
        width={1920}
        height={1080}
        fps={60}
        durationInFrames={Math.round(TUTORIAL_SECONDS * 60)}
        defaultProps={{ lang: "en" as const }}
      />
      <Composition
        id="SaturnFN-LateGameArena-EN"
        component={LateGameAd}
        width={1080}
        height={1920}
        fps={60}
        durationInFrames={Math.round(adSeconds("en") * 60)}
        defaultProps={{ lang: "en" as const }}
      />
      <Composition
        id="SaturnFN-LateGameArena-FR"
        component={LateGameAd}
        width={1080}
        height={1920}
        fps={60}
        durationInFrames={Math.round(adSeconds("fr") * 60)}
        defaultProps={{ lang: "fr" as const }}
      />
      <Folder name="Film-scenes">
        {(
          [
            ["Film-1-Flood", Flood, TIMELINE.flood.length],
            ["Film-2-Season", FilmSeason, TIMELINE.season.length],
            ["Film-3-Wall", Wall, TIMELINE.wall.length],
            ["Film-4-Mac", Mac, TIMELINE.mac.length],
            ["Film-5-Friends", Friends, TIMELINE.friends.length],
            ["Film-6-Drop", Drop, TIMELINE.drop.length],
            ["Film-7-End", End, TIMELINE.end.length],
          ] as const
        ).map(([id, component, seconds]) => (
          <Composition
            key={id}
            id={id}
            component={component}
            width={1920}
            height={1080}
            fps={60}
            durationInFrames={Math.round(seconds * 60)}
          />
        ))}
      </Folder>
      <Folder name="Previous-campaign">
        <MainComposition />
      </Folder>
      <Folder name="Scenes">
        <Composition
          id="IntroFlow"
          component={IntroFlow}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={240}
          defaultProps={{
            question: "Miss the old",
            subject: "Fortnite?",
            response: "Let’s go back.",
            query: "Fortnite, Chapter 2",
          }}
        />
        <Composition
          id="SeasonFlow"
          component={SeasonFlow}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={240}
          defaultProps={{
            chapter: "Chapter 2.",
            season: "Season 3.",
            caption: "The island. The memories. All back.",
          }}
        />
        <Composition
          id="MacFlow"
          component={MacFlow}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={240}
          defaultProps={{
            answer: "Of course.",
            detail: "Apple silicon. Intel. Your Mac.",
          }}
        />
        <Composition
          id="SquadFlow"
          component={SquadFlow}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={240}
          defaultProps={{
            question: "Going solo?",
            answer: "Bring your people.",
          }}
        />
        <Composition
          id="FinalFlow"
          component={FinalFlow}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={240}
          defaultProps={{
            brand: "SaturnFN",
            tagline: "Your next chapter starts here.",
            url: "saturnfn.invalid",
          }}
        />
      </Folder>
      <Folder name="Previous">
        <Composition
          id="SaturnFNKeynote"
          component={KeynoteFilm}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={600}
        />
        <Composition
          id="Nostalgia"
          component={Nostalgia}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={198}
          defaultProps={{
            question: "Miss the old",
            subject: "Fortnite?",
            answer: "It’s back.",
            detail: "Chapter 2. Season 3.",
          }}
        />
        <Composition
          id="MacAnswer"
          component={MacAnswer}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={180}
          defaultProps={{
            question: "On a Mac?",
            answer: "Yes. Your Mac.",
            detail: "Apple silicon. Intel. Both.",
          }}
        />
        <Composition
          id="BrandAnswer"
          component={BrandAnswer}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={222}
          defaultProps={{
            question: "How?",
            brand: "SaturnFN.",
            tagline: "Welcome back.",
            url: "saturnfn.invalid",
          }}
        />
        <Composition
          id="SaturnFNClassic"
          component={ClassicFilm}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={600}
        />
        <Composition
          id="Opening"
          component={Opening}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={192}
          defaultProps={{
            title: "SATURNFN",
            subtitle: "Fortnite. De retour sur Mac.",
          }}
        />
        <Composition
          id="Season"
          component={Season}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={216}
          defaultProps={{
            chapter: "CHAPITRE 2.",
            season: "SAISON 3.",
            caption: "L’île inondée. Les souvenirs intacts.",
          }}
        />
        <Composition
          id="Closing"
          component={Closing}
          width={1920}
          height={1080}
          fps={60}
          durationInFrames={228}
          defaultProps={{
            title: "SATURNFN",
            tagline: "Reviens dans la partie.",
            url: "saturnfn.invalid",
          }}
        />
      </Folder>
    </>
  );
};
