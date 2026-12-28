import { useEffect, useRef, useState } from 'react';
import { DownloadSimpleIcon, QuestionIcon, StorefrontIcon, WavesIcon } from '@phosphor-icons/react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLang } from '@/lib/lang';

const SECTIONS = [
  { id: 'surface', label: ['Surface', 'Surface'], Icon: WavesIcon },
  { id: 'installer', label: ['Installer', 'Install'], Icon: DownloadSimpleIcon },
  { id: 'questions', label: ['Questions', 'Questions'], Icon: QuestionIcon },
] as const;

function useWide() {
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const query = matchMedia('(min-width: 1024px)');
    const change = () => setWide(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return wide;
}

/** The launcher's glass capsule, turned into a depth gauge: it fills with water as you scroll down. */
export function DepthGauge() {
  const gauge = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState('surface');
  const wide = useWide();
  const { lang, setLang, t } = useLang();
  const tooltipSide = { side: wide ? 'right' : 'top', sideOffset: wide ? 18 : 12 } as const;

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const room = document.documentElement.scrollHeight - innerHeight;
      gauge.current?.style.setProperty('--depth', String(room > 0 ? Math.min(1, scrollY / room) : 0));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule);
    return () => { removeEventListener('scroll', schedule); removeEventListener('resize', schedule); cancelAnimationFrame(frame); };
  }, []);

  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) setCurrent(entry.target.id);
    }, { rootMargin: '-45% 0px -50% 0px' });
    for (const { id } of SECTIONS) { const section = document.getElementById(id); if (section) observer.observe(section); }
    return () => observer.disconnect();
  }, []);

  return <nav ref={gauge} className="gauge" aria-label={t('Sections de la page', 'Page sections')}>
    <span className="gauge-tank" aria-hidden><span className="gauge-water" /></span>
    {SECTIONS.map(({ id, label, Icon }) => <Tooltip key={id}>
      <TooltipTrigger asChild>
        <a href={`#${id}`} aria-current={current === id ? 'location' : undefined} aria-label={t(label[0], label[1])}><Icon weight={current === id ? 'fill' : 'regular'} /></a>
      </TooltipTrigger>
      <TooltipContent {...tooltipSide}>{t(label[0], label[1])}</TooltipContent>
    </Tooltip>)}
    <Tooltip>
      <TooltipTrigger asChild><a href="/shop" aria-label={t('Boutique', 'Shop')}><StorefrontIcon /></a></TooltipTrigger>
      <TooltipContent {...tooltipSide}>{t('Boutique', 'Shop')}</TooltipContent>
    </Tooltip>
    {/* The other language, named in itself. */}
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="gauge-lang" lang={lang === 'fr' ? 'en' : 'fr'} onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}
          aria-label={lang === 'fr' ? 'Read in English' : 'Lire en français'}>{lang === 'fr' ? 'EN' : 'FR'}</button>
      </TooltipTrigger>
      <TooltipContent {...tooltipSide}>{lang === 'fr' ? 'English' : 'Français'}</TooltipContent>
    </Tooltip>
  </nav>;
}
