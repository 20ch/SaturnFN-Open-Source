import { DiscordLogoIcon, DownloadSimpleIcon, GlobeSimpleIcon } from '@phosphor-icons/react';
import { Brand } from '@/components/Brand';
import type { ReleaseState } from '@/components/DownloadButton';
import { useLang } from '@/lib/lang';
import { DISCORD_URL } from '@/lib/live';

export function Seabed({ release }: { release: ReleaseState }) {
  const { lang, setLang, t } = useLang();
  const dmg = release && release !== 'unavailable' ? release.dmgUrl : '#installer';
  return <footer className="seabed">
    <div className="shell seabed-inner">
      <div>
        <Brand />
        <p className="seabed-note">{t('Fait par des fans, pour rejouer à la saison 13 entre amis.', 'Made by fans, to play Season 13 again with friends.')}</p>
      </div>
      <nav className="seabed-links" aria-label={t('Liens', 'Links')}>
        <a className="quiet-link" href={dmg}><DownloadSimpleIcon weight="bold" />{t('Télécharger', 'Download')}</a>
        <a className="quiet-link" href={DISCORD_URL} target="_blank" rel="noreferrer"><DiscordLogoIcon weight="fill" />Discord</a>
        <button type="button" className="quiet-link" lang={lang === 'fr' ? 'en' : 'fr'} onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}>
          <GlobeSimpleIcon weight="bold" />{lang === 'fr' ? 'English' : 'Français'}
        </button>
      </nav>
      <p className="seabed-legal">{t('SaturnFN est un projet indépendant, sans lien avec Epic Games. Fortnite est une marque déposée d’Epic Games, Inc.', 'SaturnFN is an independent project, not affiliated with Epic Games. Fortnite is a registered trademark of Epic Games, Inc.')}</p>
    </div>
  </footer>;
}
