import { useEffect, useRef, useState } from 'react';
import { ArrowSquareOutIcon } from '@phosphor-icons/react';
import { DownloadButton, type ReleaseState } from '@/components/DownloadButton';
import { useLang, type Lang } from '@/lib/lang';

// The Discord presence's "Lancer SaturnFN" button lands here (/?lancer): Discord buttons only take https links, so the page
// hands the visit to the installed launcher through its saturnfn:// link (Launcher/electron-builder.yml, protocols).
export const LAUNCH_LINK = 'saturnfn://launch';
type Handoff = 'opening' | 'opened' | 'missing';

const COPY: Record<Lang, Record<Handoff, { title: string; text: string }>> = {
  fr: {
    opening: { title: 'Ouverture de SaturnFN…', text: 'Ton navigateur va te demander d’ouvrir SaturnFN : accepte, et le launcher passe au premier plan.' },
    opened: { title: 'SaturnFN s’ouvre', text: 'Le launcher arrive sur ton Mac. Tu peux fermer cette page.' },
    missing: { title: 'SaturnFN ne s’est pas ouvert', text: 'Il n’est sans doute pas encore installé sur ce Mac. Télécharge-le, installe-le, puis relance depuis Discord.' },
  },
  en: {
    opening: { title: 'Opening SaturnFN…', text: 'Your browser will ask to open SaturnFN: accept, and the launcher comes to the front.' },
    opened: { title: 'SaturnFN is opening', text: 'The launcher is coming up on your Mac. You can close this page.' },
    missing: { title: 'SaturnFN didn’t open', text: 'It is probably not installed on this Mac yet. Download it, install it, then launch again from Discord.' },
  },
};

export function LaunchHandoff({ release }: { release: ReleaseState }) {
  const sheet = useRef<HTMLDialogElement>(null);
  const [handoff, setHandoff] = useState<Handoff>('opening');
  const { lang, t } = useLang();
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('lancer')) return;
    if (!sheet.current?.open) sheet.current?.showModal();
    // The browser loses focus when it hands the link to the launcher; still focused after a few seconds, nothing took it.
    const opened = () => setHandoff('opened');
    window.addEventListener('blur', opened, { once: true });
    const open = setTimeout(() => { location.href = LAUNCH_LINK; }, 400);
    const missing = setTimeout(() => setHandoff(current => current === 'opening' ? 'missing' : current), 3000);
    return () => { clearTimeout(open); clearTimeout(missing); window.removeEventListener('blur', opened); };
  }, []);
  const { title, text } = COPY[lang][handoff];
  const openButton = <a key="open" className="launch-open" href={LAUNCH_LINK}><ArrowSquareOutIcon weight="bold" />{t('Ouvrir SaturnFN', 'Open SaturnFN')}</a>;
  const download = <DownloadButton key="download" release={release} />;

  return <dialog ref={sheet} className="launch-sheet" aria-labelledby="launch-title" aria-describedby="launch-text"
    onClose={() => history.replaceState(null, '', location.pathname + location.hash)}>
    <span className="waterline" aria-hidden />
    <p className="status" data-health={handoff === 'missing' ? 'maintenance' : 'online'}>
      <span className="ripple" aria-hidden><i /><i /><i /></span>{handoff === 'missing' ? t('Launcher introuvable', 'Launcher not found') : t('Depuis Discord', 'From Discord')}
    </p>
    <h2 id="launch-title">{title}</h2>
    <p id="launch-text" className="launch-text" aria-live="polite">{text}</p>
    <div className="launch-actions">{handoff === 'missing' ? [download, openButton] : [openButton, download]}</div>
    <button type="button" className="quiet-link" onClick={() => sheet.current?.close()}>{t('Continuer sur le site', 'Continue to the site')}</button>
  </dialog>;
}
