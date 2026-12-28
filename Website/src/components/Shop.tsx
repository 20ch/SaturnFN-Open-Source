import { useRef, useState, type FormEvent } from 'react';
import { IdentificationCardIcon, ArrowLeftIcon, ArrowUpRightIcon, LockKeyIcon, XIcon } from '@phosphor-icons/react';
import { useLang } from '@/lib/lang';
import './shop.css';

const products = [
  { id: 'full-locker', name: 'Full Locker', price: 10 },
  { id: 'skeleton', name: 'Skeleton + Star Crown', price: 5 },
  { id: 'rename-pack', name: 'Name changes', price: 5 },
] as const;

function Lockers() {
  return <div className="lockers" aria-hidden>
    {['12', '13', '14'].map(n => <div key={n}>
      <i /><span>{n}</span><b />
      {n === '13' && <img src="/assets/saturn-logo.png" alt="" />}
    </div>)}
  </div>;
}

export function Shop() {
  const { lang, setLang, t } = useLang();
  const dialog = useRef<HTMLDialogElement>(null);
  const [item, select] = useState<typeof products[number]>(products[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = new URLSearchParams(location.search).get('checkout');
  const title = (product: typeof products[number]) => product.id === 'rename-pack'
    ? t('Pseudo ×3', 'Renames ×3') : product.name;
  const euro = (n: number) => lang === 'fr' ? n + ' €' : '€' + n;
  async function checkout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const username = String(new FormData(event.currentTarget).get('username')).trim();
    if (!username) return setError(t('Indique ton pseudo.', 'Enter your username.'));
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/shop/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product: item.id, username }), signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (response.ok && typeof data.url === 'string' && new URL(data.url).origin === 'https://checkout.stripe.com') {
        location.assign(data.url);
        return;
      }
      if (data.error === 'already_owned') return setError(t('Ce compte possède déjà cet article.', 'This account already owns this item.'));
      if (data.error === 'account_not_found') return setError(t('Compte introuvable. Vérifie le pseudo.', 'Account not found. Check the username.'));
      throw new Error();
    } catch {
      setError(t('Paiement indisponible pour le moment. Réessaie plus tard.', 'Checkout is currently unavailable. Try again later.'));
    } finally { setBusy(false); }
  }
  return <div className="shop">
    <header>
      <a href="/" className="brand"><img src="/assets/saturn-logo.png" alt="" /><span>SATURN<span className="text-seafoam">FN</span></span></a>
      <a className="quiet-link" href="/"><ArrowLeftIcon />{t('Accueil', 'Home')}</a>
      <button className="quiet-link" onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}>{t('EN', 'FR')}</button>
    </header>
    <main>
      <h1 className="season-title"><span className="season-air" aria-hidden>{t('Boutique','Shop')}</span>
        <span className="season-sea" aria-hidden>{t('Boutique','Shop')}</span><span className="sr-only">{t('Boutique','Shop')}</span></h1>
      <div className="waterline" aria-hidden />
      {status === 'success' && <p role="status">{t('Retour de Stripe. Ton achat sera attribué après confirmation du paiement.', 'Back from Stripe. Your purchase will be delivered once payment is confirmed.')}</p>}
      {status === 'cancel' && <p role="status">{t('Paiement annulé.', 'Checkout cancelled.')}</p>}
      <section aria-label={t('Articles','Items')}>
        {products.map(p => <article key={p.id}>
          <div className={'product-art '+p.id}>
            {p.id === 'skeleton' ? <>
              <img className="outfit" src="/assets/skeleton.png" alt="Skeleton" />
              <img className="crown" src="/assets/star-crown.png" alt="Star Crown" />
            </> : p.id === 'rename-pack' ? <div className="rename-card" aria-hidden>
              <IdentificationCardIcon weight="duotone" /><b>×3</b>
            </div> : <Lockers />}
          </div>
          <div className="product-copy">
            <h2>{p.id === 'skeleton' ? 'Skeleton' : title(p)} <span>{euro(p.price)}</span></h2>
            <p>{p.id === 'skeleton' ? t('Tenue Skeleton avec la pioche Star Crown incluse.', 'Skeleton outfit with the Star Crown pickaxe included.') :
              p.id === 'rename-pack' ? t('Premier changement gratuit par compte. Ce pack ajoute 3 changements de pseudo avec /pseudo sur Discord.', 'Your first change is free. This pack adds 3 more name changes with /pseudo on Discord.') :
              t('Débloque tous les cosmétiques du casier SaturnFN.', 'Unlock every cosmetic in the SaturnFN locker.')}</p>
            <button className="download-button" aria-label={t('Acheter ', 'Buy ')+title(p)} onClick={() => {
              select(p); setError(''); dialog.current?.showModal();
            }}>{t('Acheter', 'Buy')} <ArrowUpRightIcon weight="bold" /></button>
          </div>
        </article>)}
      </section>
      <footer><LockKeyIcon /> {t('Paiement unique via Stripe · Uniquement sur SaturnFN', 'One-time payment via Stripe · SaturnFN only')}</footer>
    </main>
    <dialog ref={dialog} aria-labelledby="order-title" onCancel={e => { if (busy) e.preventDefault(); }}>
      <form onSubmit={checkout}>
        <button className="quiet-link" type="button" aria-label={t('Fermer','Close')} disabled={busy} onClick={() => dialog.current?.close()}><XIcon /></button>
        <h2 id="order-title">{item.id === 'rename-pack' ? t('3 changements de pseudo', '3 name changes') : item.name}</h2>
        <label htmlFor="recipient">{t('Pseudo en jeu du destinataire','Recipient’s in-game display name')}</label>
        <input id="recipient" name="username" required maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} readOnly={busy} />
        <p>{t('Vérifie le pseudo. Cet article sera attribué à ce compte après confirmation du paiement.', 'Check the username. This account will receive the item after payment is confirmed.')}</p>
        {error && <p role="alert">{error}</p>}
        <button className="download-button" disabled={busy}>{busy ? t('Connexion…','Connecting…') : t('Payer ', 'Pay ')+euro(item.price)+t(' avec Stripe',' with Stripe')}</button>
      </form>
    </dialog>
  </div>;
}
