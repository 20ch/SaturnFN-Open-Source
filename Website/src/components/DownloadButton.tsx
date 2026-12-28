import { DiscordLogoIcon, DownloadSimpleIcon } from '@phosphor-icons/react';
import { useLang, type Lang } from '@/lib/lang';
import { DISCORD_URL, megabytes, type Release } from '@/lib/live';
import { cn } from '@/lib/utils';

export type ReleaseState = Release | null | 'unavailable';

/** The one orange thing on the page, like Jouer in the launcher. It links the .dmg the update channel serves today. */
export function DownloadButton({ release, className, label }: { release: ReleaseState; className?: string; label?: string }) {
  const { t } = useLang();
  if (release === 'unavailable') return <a className={cn('download-button', className)} href={DISCORD_URL} target="_blank" rel="noreferrer">
    <DiscordLogoIcon weight="fill" />{t('Lien sur Discord', 'Link on Discord')}
  </a>;
  return <a className={cn('download-button', className)} href={release?.dmgUrl ?? '#installer'} aria-busy={!release}>
    <DownloadSimpleIcon weight="bold" />{label ?? t('Télécharger pour Mac', 'Download for Mac')}
  </a>;
}

export function releaseSummary(release: ReleaseState, lang: Lang) {
  const fr = lang === 'fr';
  if (release === 'unavailable') return fr ? 'Le serveur de téléchargement ne répond pas. Le lien est aussi donné sur le Discord.' : 'The download server is not answering. The link is also on the Discord.';
  if (!release) return fr ? 'Recherche de la dernière version…' : 'Looking for the latest version…';
  return release.bytes ? `Version ${release.version}, ${megabytes(release.bytes, lang)}` : `Version ${release.version}`;
}
