import { useLang } from '@/lib/lang';
import type { Health } from '@/lib/live';
import { cn } from '@/lib/utils';

const COPY: Record<Health, [string, string]> = {
  checking: ['Connexion au serveur…', 'Connecting to the server…'],
  online: ['Serveurs en ligne', 'Servers online'],
  maintenance: ['Jeu en maintenance', 'Game under maintenance'],
  offline: ['Serveurs injoignables', 'Servers unreachable'],
};

/** The VPS health check as a drop in still water: rings keep spreading while the servers answer. */
export function StatusRipple({ health, className }: { health: Health; className?: string }) {
  const { t } = useLang();
  return <p className={cn('status', className)} data-health={health} role="status">
    <span className="ripple" aria-hidden><i /><i /><i /></span>
    {t(...COPY[health])}
  </p>;
}
