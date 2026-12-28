import { useId, type ReactNode } from 'react';
import {
  AppStoreLogoIcon, CaretLeftIcon, CaretRightIcon, DesktopIcon, DownloadSimpleIcon, FileIcon, FileTextIcon, FolderSimpleIcon,
  GearSixIcon, HandIcon, HouseIcon, MagnifyingGlassIcon, PlayIcon, ShoppingCartIcon,
} from '@phosphor-icons/react';
import { useLang } from '@/lib/lang';

// What the player actually sees at each install step, drawn in the site's water palette. Each scene is a Mac window
// whose type is set in em on the window's width, so it scales as one picture from the phone to the desktop stage.
// Motion only runs while the step is the one being read (data-play), and ends on the state to reach.
// The wording follows macOS and the launcher (Launcher/src/renderer, AuthModal and HomePage) in each language.

export type SceneProps = { play: boolean };

function Screen({ title, play, children }: { title?: string; play: boolean; children: ReactNode }) {
  return <div className="screen-wrap">
    <div className="screen" data-play={play || undefined}>
      <div className="screen-bar"><i /><i /><i />{title && <span>{title}</span>}</div>
      <div className="screen-body">{children}</div>
    </div>
  </div>;
}

/** The macOS arrow: its tip is the top-left corner, where the click lands. */
function Pointer() {
  return <svg className="sc-pointer" viewBox="0 0 16 24">
    <path d="M1 1v18.5l4.6-4.4 3.1 7.2 3.2-1.4-3-7h6.4z" fill="#000" stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>;
}

function ApplicationsFolder() {
  // The scene is drawn twice (stage and inline), so the gradient needs its own id each time.
  const face = useId();
  return <span className="sc-folder">
    <svg viewBox="0 0 64 50">
      <path d="M3 8.5A4.5 4.5 0 0 1 7.5 4h14.7l4.8 5h29.5A4.5 4.5 0 0 1 61 13.5V20H3z" fill="#3c8f84" />
      <rect x="3" y="12" width="58" height="36" rx="4.5" fill={`url(#${face})`} />
      <defs><linearGradient id={face} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8ee0cd" /><stop offset="1" stopColor="#5bb8a7" /></linearGradient></defs>
    </svg>
    <AppStoreLogoIcon weight="bold" />
  </span>;
}

export function DragToApplications({ play }: SceneProps) {
  return <Screen title="SaturnFN" play={play}>
    <div className="sc-dmg">
      <figure><img src="/assets/saturn-logo.png" alt="" /><figcaption>SaturnFN</figcaption></figure>
      <svg className="sc-arrow" viewBox="0 0 200 44"><path d="M8 34C64 6 136 6 188 30" /><path className="sc-arrow-head" d="M175 19l13 11-16 5" /></svg>
      <figure><ApplicationsFolder /><figcaption>Applications</figcaption></figure>
      <div className="sc-drag"><div><img src="/assets/saturn-logo.png" alt="" /><Pointer /></div></div>
    </div>
  </Screen>;
}

const SETTINGS = [
  [['Général', 'General'], '#7d8a90'], [['Apparence', 'Appearance'], '#3d4a52'], [['Accessibilité', 'Accessibility'], '#3f7fc4'],
  [['Centre de contrôle', 'Control Centre'], '#7d8a90'], [['Siri et Spotlight', 'Siri & Spotlight'], '#8a5fc4'],
] as const;

export function OpenAnyway({ play }: SceneProps) {
  const { t } = useLang();
  const privacy = t('Confidentialité et sécurité', 'Privacy & Security');
  return <Screen title={privacy} play={play}>
    <div className="sc-prefs">
      <div className="sc-side">
        <span className="sc-search"><MagnifyingGlassIcon />{t('Rechercher', 'Search')}</span>
        {SETTINGS.map(([name, color]) => <span key={name[0]}><b style={{ background: color }} />{t<string>(name[0], name[1])}</span>)}
        <span data-on><b style={{ background: '#3f7fc4' }}><HandIcon weight="fill" /></b>{privacy}</span>
        <span><b style={{ background: '#3d4a52' }} />{t('Bureau et Dock', 'Desktop & Dock')}</span>
      </div>
      <div className="sc-pane">
        <div className="sc-pane-title">{t('Sécurité', 'Security')}</div>
        <div className="sc-group">
          <div><span>{t('Autoriser les applications téléchargées depuis', 'Allow applications from')}</span><span className="sc-muted">App Store</span></div>
          <div><span>{t('« SaturnFN » a été bloqué pour protéger votre Mac.', '“SaturnFN” was blocked to protect your Mac.')}</span><span className="sc-anyway">{t('Ouvrir quand même', 'Open Anyway')}<Pointer /></span></div>
        </div>
      </div>
    </div>
  </Screen>;
}

export function SignUp({ play }: SceneProps) {
  const { t } = useLang();
  return <Screen play={play}>
    <div className="sc-auth">
      <div className="sc-season"><span className="tide">{t('Saison', 'Season')}</span><span className="tide">13</span></div>
      <div className="sc-card">
        <span className="sc-brand"><img src="/assets/saturn-logo.png" alt="" />SATURN<b>FN</b></span>
        <div className="sc-card-title">{t('Nouveau compte', 'New account')}</div>
        <div className="sc-field" data-focus><span>{t('Code d’invitation', 'Invitation code')}</span><span><i />XXXX-XXXX-XXXX-XXXX</span></div>
        <div className="sc-field"><span>{t('Identifiant', 'Username')}</span><span /></div>
        <div className="sc-field"><span>{t('Mot de passe', 'Password')}</span><span /></div>
        <span className="sc-submit">{t('Créer mon compte', 'Create my account')}</span>
      </div>
    </div>
  </Screen>;
}

export function PickFolder({ play }: SceneProps) {
  const { t } = useLang();
  const downloads = t('Téléchargements', 'Downloads');
  return <Screen play={play}>
    <div className="sc-open">
      <div className="sc-side">
        <small>{t('Favoris', 'Favourites')}</small>
        <span><AppStoreLogoIcon />Applications</span>
        <span><DesktopIcon />{t('Bureau', 'Desktop')}</span>
        <span><FileTextIcon />Documents</span>
        <span data-on><DownloadSimpleIcon />{downloads}</span>
      </div>
      <div className="sc-pane">
        <div className="sc-path"><CaretLeftIcon /><CaretRightIcon /><b>{downloads}</b></div>
        <div className="sc-files">
          <span className="sc-pick"><FolderSimpleIcon weight="fill" />13.40-CL-14190742-Mac<Pointer /></span>
          <span data-dim><FileIcon />SaturnFN.dmg</span>
        </div>
        <div className="sc-actions"><span>{t('Annuler', 'Cancel')}</span><span data-primary>{t('Ouvrir', 'Open')}</span></div>
      </div>
    </div>
  </Screen>;
}

export function PressPlay({ play }: SceneProps) {
  const { t } = useLang();
  return <Screen play={play}>
    <div className="sc-home">
      <span className="sc-rail"><HouseIcon weight="fill" data-on /><FolderSimpleIcon /><DownloadSimpleIcon /><ShoppingCartIcon /><GearSixIcon /></span>
      <div className="sc-season"><span className="tide">{t('Saison 13', 'Season 13')}</span></div>
      <div className="sc-launch"><span className="sc-play"><PlayIcon weight="fill" />{t('Jouer', 'Play')}<Pointer /></span><small>Fortnite 13.40</small></div>
    </div>
  </Screen>;
}
