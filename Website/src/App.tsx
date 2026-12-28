import { TooltipProvider } from '@/components/ui/tooltip';
import { DepthGauge } from '@/components/DepthGauge';
import { Hero } from '@/components/Hero';
import { InstallGuide } from '@/components/InstallGuide';
import { LaunchHandoff } from '@/components/LaunchHandoff';
import { Questions } from '@/components/Questions';
import { Seabed } from '@/components/Seabed';
import { useLang } from '@/lib/lang';
import { useHealth, useRelease } from '@/lib/live';

// Everything under the hero is underwater: the page gets darker the deeper you scroll.
export function App() {
  const health = useHealth();
  const release = useRelease();
  const { t } = useLang();
  return <TooltipProvider delayDuration={120}>
    <a href="#installer" className="skip-link">{t('Aller au contenu', 'Skip to content')}</a>
    <DepthGauge />
    <Hero release={release} />
    <main className="underwater">
      <InstallGuide health={health} release={release} />
      <Questions />
    </main>
    <Seabed release={release} />
    <LaunchHandoff release={release} />
  </TooltipProvider>;
}
