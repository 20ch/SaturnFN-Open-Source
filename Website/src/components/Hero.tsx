import { useEffect, useState } from 'react';
import { DownloadButton, releaseSummary, type ReleaseState } from '@/components/DownloadButton';
import { useLang } from '@/lib/lang';

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return reduced;
}

// The launcher's home screen, opened up: the season title straddles the waterline, and its
// submerged half is seen through moving water.
export function Hero({ release }: { release: ReleaseState }) {
  const reduced = useReducedMotion();
  const { lang, t } = useLang();
  const season = t('Saison 13', 'Season 13');
  return <header id="surface" className="hero">
    <div className="hero-art" aria-hidden />
    <svg className="absolute size-0" aria-hidden>
      <filter id="refraction" x="-4%" y="-10%" width="108%" height="120%">
        <feTurbulence type="fractalNoise" baseFrequency="0.008 0.05" numOctaves={2} seed={4}>
          {!reduced && <animate attributeName="baseFrequency" dur="16s" values="0.008 0.05;0.011 0.07;0.008 0.05" repeatCount="indefinite" />}
        </feTurbulence>
        <feDisplacementMap in="SourceGraphic" scale={12} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>

    <div className="hero-deck">
      <span className="waterline" aria-hidden />
      <h1 className="season-title">
        <span className="sr-only">{season}</span>
        <span className="season-air" aria-hidden>{season}</span>
        <span className="season-sea" aria-hidden>{season}</span>
      </h1>
      <div className="hero-copy">
        <p className="hero-tagline">{t('À la flotte.', 'Into the water.')}</p>
        <p className="hero-description">{t('Le chapitre 2, saison 3 de Fortnite revient sur Mac. L’île inondée, la boutique, l’Arène et des parties entre amis, avec un launcher qui installe et met tout à jour pour toi.',
          'Fortnite Chapter 2, Season 3 is back on the Mac. The flooded island, the shop, Arena and matches with friends, with a launcher that installs and updates everything for you.')}</p>
      </div>
      <div className="hero-launch">
        <DownloadButton release={release} />
        <p className="hero-meta">{releaseSummary(release, lang)}<br />{t('Mac Apple Silicon et Intel', 'Apple Silicon and Intel Macs')}</p>
      </div>
    </div>
  </header>;
}
