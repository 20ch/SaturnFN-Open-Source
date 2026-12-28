// Every word the tutorial shows, in both languages. Commands and their output
// stay as macOS prints them, so they live in the scenes, not here.
export type Lang = "fr" | "en";

export type Caption = { at: number; text: string };

export type Copy = {
  intro: { a: string[]; b: string[]; needs: string[]; once: string };
  rail: string[];
  step: string;
  prep: {
    title: string;
    captions: Caption[];
    keys: string[];
    spotlightHint: string;
    result: string;
  };
  download: {
    title: string;
    captions: Caption[];
    button: string;
    tagline: string;
    copied: string;
  };
  allow: { title: string; captions: Caption[] };
  account: {
    title: string;
    captions: Caption[];
    dm: string;
    form: string;
    fields: string[];
    submit: string;
    welcome: string;
  };
  game: {
    title: string;
    captions: Caption[];
    download: string;
    easiest: string;
    downloadSub: string;
    have: string;
    haveSub: string;
    fast: string;
  };
  play: { line: string[]; modes: string; modeNames: string[]; drop: string };
  outro: { line: string[]; help: string; fine: string };
};

export const COPY: Record<Lang, Copy> = {
  fr: {
    intro: {
      a: ["Jouer", "à", "SaturnFN,"],
      b: ["depuis", "zéro."],
      needs: [
        "Un Mac Apple Silicon ou Intel",
        "Environ 160 Go libres",
        "Un code d’invitation",
      ],
      once: "Six étapes, à faire une seule fois.",
    },
    rail: ["Terminal", "Télécharger", "Autoriser", "Compte", "Le jeu", "Jouer"],
    step: "ÉTAPE",
    prep: {
      title: "Prépare ton Mac.",
      keys: ["⌘", "espace"],
      spotlightHint: "Recherche Spotlight",
      result: "Application",
      captions: [
        {
          at: 0.2,
          text: "Ouvre le Terminal : ⌘ + espace, tape « Terminal », puis Entrée.",
        },
        {
          at: 2.9,
          text: "uname -m dit quel Mac tu as. arm64 : Apple Silicon. x86_64 : Intel.",
        },
        {
          at: 4.4,
          text: "Sur Apple Silicon, installe Rosetta : le jeu est une app Intel. Sur Intel, passe cette ligne.",
        },
        {
          at: 8.7,
          text: "Regarde la colonne Avail : il faut environ 160 Go libres pour télécharger le jeu.",
        },
      ],
    },
    download: {
      title: "Télécharge le launcher.",
      button: "Télécharger",
      tagline: "Fortnite saison 13, sur ton Mac.",
      copied: "Copié",
      captions: [
        {
          at: 0.3,
          text: "Va sur saturnfn.invalid et clique sur Télécharger.",
        },
        {
          at: 3.8,
          text: "Ouvre le .dmg, puis glisse SaturnFN sur le dossier Applications.",
        },
      ],
    },
    allow: {
      title: "Autorise-le une fois.",
      captions: [
        {
          at: 0.2,
          text: "macOS bloque les apps qui ne viennent pas de l’App Store. Cette commande le débloque.",
        },
        { at: 3.7, text: "Aucun message ? C’est bon signe." },
        { at: 4.6, text: "Lance le launcher." },
        {
          at: 6.4,
          text: "Sans Terminal : Réglages Système › Confidentialité et sécurité › Ouvrir quand même.",
        },
      ],
    },
    account: {
      title: "Crée ton compte.",
      dm: "Ton code d’invitation",
      form: "J’ai un code d’invitation",
      fields: ["Code d’invitation", "Pseudo", "Mot de passe"],
      submit: "Créer mon compte",
      welcome: "Bienvenue, Nova",
      captions: [
        {
          at: 0.2,
          text: "Demande un code sur le Discord, dans le salon #invitation-codes.",
        },
        {
          at: 2.6,
          text: "Dans le launcher, choisis J’ai un code d’invitation. Un code crée un seul compte.",
        },
      ],
    },
    game: {
      title: "Ajoute Fortnite 13.40.",
      download: "Télécharger le jeu",
      easiest: "Le plus simple",
      downloadSub: "52 Go · Mac Apple Silicon et Intel",
      have: "J’ai déjà le jeu",
      haveSub: "Choisir le dossier 13.40-CL-14190742-Mac",
      fast: "accéléré",
      captions: [
        { at: 0.2, text: "Dans Bibliothèque, choisis Télécharger le jeu." },
        {
          at: 1.9,
          text: "Tu as déjà le build ? J’ai déjà le jeu, puis choisis ton dossier 13.40-CL-14190742-Mac.",
        },
        { at: 4.5, text: "Le launcher vérifie le build. Prêt à jouer." },
      ],
    },
    play: {
      line: ["Appuie", "sur", "Jouer."],
      modes: "Choisis ton mode.",
      modeNames: ["Solo", "Duo", "Arène", "LateGame"],
      drop: "Saute du bus.",
    },
    outro: {
      line: ["À", "toi", "de", "jouer."],
      help: "Bloqué ? On répond sur discord.invalid/invite/example",
      fine: "Projet de fans indépendant. Non affilié à Epic Games.",
    },
  },
  en: {
    intro: {
      a: ["Playing", "SaturnFN,"],
      b: ["from", "zero."],
      needs: [
        "An Apple Silicon or Intel Mac",
        "About 160 GB free",
        "An invitation code",
      ],
      once: "Six steps, done once.",
    },
    rail: ["Terminal", "Download", "Allow", "Account", "The game", "Play"],
    step: "STEP",
    prep: {
      title: "Get your Mac ready.",
      keys: ["⌘", "space"],
      spotlightHint: "Spotlight Search",
      result: "Application",
      captions: [
        {
          at: 0.2,
          text: "Open Terminal: ⌘ + space, type “Terminal”, then Return.",
        },
        {
          at: 2.9,
          text: "uname -m tells you which Mac you have. arm64: Apple Silicon. x86_64: Intel.",
        },
        {
          at: 4.4,
          text: "On Apple Silicon, install Rosetta: the game is an Intel app. On Intel, skip this line.",
        },
        {
          at: 8.7,
          text: "Check the Avail column: you need about 160 GB free to download the game.",
        },
      ],
    },
    download: {
      title: "Download the launcher.",
      button: "Download",
      tagline: "Fortnite Season 13, on your Mac.",
      copied: "Copied",
      captions: [
        { at: 0.3, text: "Go to saturnfn.invalid and click Download." },
        {
          at: 3.8,
          text: "Open the .dmg, then drag SaturnFN onto the Applications folder.",
        },
      ],
    },
    allow: {
      title: "Allow it once.",
      captions: [
        {
          at: 0.2,
          text: "macOS blocks apps that don’t come from the App Store. This command unblocks it.",
        },
        { at: 3.7, text: "No message? That’s a good sign." },
        { at: 4.6, text: "Open the launcher." },
        {
          at: 6.4,
          text: "Without Terminal: System Settings › Privacy & Security › Open Anyway.",
        },
      ],
    },
    account: {
      title: "Create your account.",
      dm: "Your invitation code",
      form: "I have an invitation code",
      fields: ["Invitation code", "Username", "Password"],
      submit: "Create my account",
      welcome: "Welcome, Nova",
      captions: [
        {
          at: 0.2,
          text: "Ask for a code on the Discord, in #invitation-codes.",
        },
        {
          at: 2.6,
          text: "In the launcher, choose I have an invitation code. Each code creates one account.",
        },
      ],
    },
    game: {
      title: "Add Fortnite 13.40.",
      download: "Download the game",
      easiest: "Easiest",
      downloadSub: "52 GB · Apple Silicon and Intel Macs",
      have: "I already have the game",
      haveSub: "Pick the 13.40-CL-14190742-Mac folder",
      fast: "sped up",
      captions: [
        { at: 0.2, text: "In Library, choose Download the game." },
        {
          at: 1.9,
          text: "Already have the build? Choose I already have the game, then your 13.40-CL-14190742-Mac folder.",
        },
        { at: 4.5, text: "The launcher checks the build. Ready to play." },
      ],
    },
    play: {
      line: ["Press", "Play."],
      modes: "Pick your mode.",
      modeNames: ["Solo", "Duo", "Arena", "LateGame"],
      drop: "Jump from the bus.",
    },
    outro: {
      line: ["Your", "turn."],
      help: "Stuck? We answer on discord.invalid/invite/example",
      fine: "Independent fan project. Not affiliated with Epic Games.",
    },
  },
};
