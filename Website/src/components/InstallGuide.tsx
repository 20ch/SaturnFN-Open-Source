import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { DownloadButton, releaseSummary, type ReleaseState } from '@/components/DownloadButton';
import { DragToApplications, OpenAnyway, PickFolder, PressPlay, SignUp, type SceneProps } from '@/components/InstallScenes';
import { StatusRipple } from '@/components/StatusRipple';
import { useLang, type Lang } from '@/lib/lang';
import { DISCORD_URL, type Health } from '@/lib/live';

type Step = { key: string; title: string; body: ReactNode; Scene: ComponentType<SceneProps>; extra?: 'download' | 'status' };

const discord = (label: string) => <a href={DISCORD_URL} target="_blank" rel="noreferrer">{label}</a>;

const STEPS: Record<Lang, Step[]> = {
  fr: [
    { key: 'download', title: 'Télécharge SaturnFN', Scene: DragToApplications, extra: 'download',
      body: <>Ouvre le fichier .dmg, puis glisse l’icône SaturnFN sur le dossier Applications.</> },
    { key: 'allow', title: 'Autorise-le une fois', Scene: OpenAnyway,
      body: <>macOS bloque les apps qui ne viennent pas de l’App Store. Lance SaturnFN une première fois, puis ouvre Réglages Système, Confidentialité et sécurité, et clique sur Ouvrir quand même.</> },
    { key: 'account', title: 'Crée ton compte', Scene: SignUp,
      body: <>Dans le launcher, choisis J’ai un code d’invitation. Le code se demande sur {discord('le Discord')}, et chaque code crée un seul compte.</> },
    { key: 'import', title: 'Importe Fortnite 13.40', Scene: PickFolder,
      body: <>Clique sur Importer le build et choisis ton dossier 13.40-CL-14190742-Mac, sur ton Mac ou un disque externe. Le launcher prépare sa propre copie et laisse tes fichiers d’origine intacts.</> },
    { key: 'play', title: 'Appuie sur Jouer', Scene: PressPlay, extra: 'status',
      body: <>Le launcher se met à jour tout seul et reste en arrière-plan pendant la partie.</> },
  ],
  en: [
    { key: 'download', title: 'Download SaturnFN', Scene: DragToApplications, extra: 'download',
      body: <>Open the .dmg file, then drag the SaturnFN icon onto the Applications folder.</> },
    { key: 'allow', title: 'Allow it once', Scene: OpenAnyway,
      body: <>macOS blocks apps that don’t come from the App Store. Open SaturnFN once, then go to System Settings, Privacy & Security, and click Open Anyway.</> },
    { key: 'account', title: 'Create your account', Scene: SignUp,
      body: <>In the launcher, choose I have an invitation code. Ask for a code on {discord('the Discord')}; each code creates a single account.</> },
    { key: 'import', title: 'Import Fortnite 13.40', Scene: PickFolder,
      body: <>Click Import a build and pick your 13.40-CL-14190742-Mac folder, on your Mac or an external drive. The launcher makes its own copy and leaves your original files untouched.</> },
    { key: 'play', title: 'Press Play', Scene: PressPlay, extra: 'status',
      body: <>The launcher updates itself and stays in the background while you play.</> },
  ],
};

/** The step crossing the middle of the viewport is the one being read. */
function useCurrentStep() {
  const items = useRef<Array<HTMLLIElement | null>>([]);
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) setCurrent(items.current.indexOf(entry.target as HTMLLIElement));
    }, { rootMargin: '-55% 0px -44% 0px' });
    for (const item of items.current) if (item) observer.observe(item);
    return () => observer.disconnect();
  }, []);
  return { items, current };
}

// Installation shown rather than told: the steps on the left, and a Mac window floating on the waterline that shows
// the screen of the step being read. Below 1080 px each step carries its own window instead.
export function InstallGuide({ health, release }: { health: Health; release: ReleaseState }) {
  const { items, current } = useCurrentStep();
  const { lang, t } = useLang();
  const steps = STEPS[lang];
  return <section id="installer" className="shell section install" aria-labelledby="installer-title">
    <div className="section-head">
      <h2 id="installer-title">{t('Installer SaturnFN', 'Install SaturnFN')}</h2>
      <p>{t('Cinq étapes, à faire une seule fois. Ensuite, tout part du bouton Jouer.', 'Five steps, done once. After that, everything starts from the Play button.')}</p>
    </div>

    <ol className="install-steps" role="list">
      {steps.map(({ key, title, body, Scene, extra }, i) => <li key={key} ref={item => { items.current[i] = item; }} className="install-step" data-current={i === current || undefined}>
        <span className="step-number tide" aria-hidden>{i + 1}</span>
        <div>
          <h3>{title}</h3>
          <p>{body}</p>
          {extra === 'download' && <div className="step-download">
            <DownloadButton release={release} label={t('Télécharger', 'Download')} />
            <p>{releaseSummary(release, lang)}<br />{t('Mac Apple Silicon et Intel', 'Apple Silicon and Intel Macs')}</p>
          </div>}
          {extra === 'status' && <StatusRipple health={health} className="step-status" />}
        </div>
        <div className="step-screen" aria-hidden><Scene play={i === current} /></div>
      </li>)}
    </ol>

    <div className="install-stage" aria-hidden>
      {steps.map(({ key, Scene }, i) => <div key={key} className="stage-scene" data-current={i === current || undefined}>
        <Scene play={i === current} />
      </div>)}
      <span className="stage-water" />
    </div>
  </section>;
}
