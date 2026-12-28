import { ArrowRightIcon, ShoppingBagIcon, GameControllerIcon } from '@phosphor-icons/react';
import { Button, GlassPanel } from '../components/ui';
import { usePreferences } from '../lib/preferences';

export function StorePage({ onHome }: { onHome(): void }) {
  const { t } = usePreferences();
  return <section className="store-page content-page page-enter"><header className="page-heading"><div><p className="eyebrow">SATURNFN</p><h1>{t('Boutique', 'Item shop')}</h1><p>{t('Ton prochain style t’attend en jeu.', 'Your next look is waiting in game.')}</p></div></header>
    <GlassPanel className="store-panel"><div className="store-art"><img src="./assets/season-keyart.jpg" alt="" /><div /></div><div className="store-copy"><ShoppingBagIcon className="store-icon" /><p className="eyebrow">{t('RENDEZ-VOUS DANS LE LOBBY', 'MEET YOU IN THE LOBBY')}</p><h2>{t('Équipe-toi pour l’aventure.', 'Gear up for the adventure.')}</h2><p>{t('La boutique et le casier sont accessibles directement dans Fortnite. Le serveur ne propose pas de catalogue pour le launcher.', 'The item shop and locker are available directly in Fortnite. The server does not expose a catalogue for the launcher.')}</p><Button onClick={onHome}><GameControllerIcon />{t('Retour au jeu', 'Back to the game')}<ArrowRightIcon /></Button></div></GlassPanel>
  </section>;
}
