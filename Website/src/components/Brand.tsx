import { useLang } from '@/lib/lang';

export function Brand() {
  const { t } = useLang();
  return <a href="#surface" className="brand" aria-label={t('SaturnFN, retour en haut', 'SaturnFN, back to top')}>
    <img src="/assets/saturn-logo.png" alt="" width={34} height={34} />
    <span aria-hidden>SATURN<span className="text-seafoam">FN</span></span>
  </a>;
}
