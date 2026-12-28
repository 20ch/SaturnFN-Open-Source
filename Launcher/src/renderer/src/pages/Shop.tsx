import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { translate } from '@shared/i18n';
import { LOCALES } from '@shared/i18n';
import type { Language, ShopCatalog, ShopOffer } from '@shared/types';
import { cosmeticIconUrl, shopItemName } from '@/lib/cosmetics';
import { saturn, sessionIdentity, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { CheckIcon, ClockIcon, ErrorIcon, RefreshIcon, SearchIcon, ShopIcon, SuccessIcon } from '../icons';
import { Button, Chips, IconButton, Modal, Notice, Spinner, Vbucks, cx } from '../ui';

type Translate = (fr: string, en: string) => string;
type Filter = 'all' | 'featured' | 'daily';

const KINDS: Record<string, [string, string]> = {
  AthenaCharacter: ['Tenue', 'Outfit'], AthenaBackpack: ['Sac à dos', 'Back bling'], AthenaPickaxe: ['Pioche', 'Pickaxe'],
  AthenaGlider: ['Planeur', 'Glider'], AthenaDance: ['Emote', 'Emote'], AthenaItemWrap: ['Revêtement', 'Wrap'],
  AthenaSkyDiveContrail: ['Traînée', 'Contrail'], AthenaLoadingScreen: ['Écran de chargement', 'Loading screen'], AthenaMusicPack: ['Musique', 'Music'],
};

function offerKind(offer: ShopOffer, t: Translate) {
  if (offer.items.length > 1) return t(`Lot de ${offer.items.length}`, `Bundle of ${offer.items.length}`);
  const template = offer.items[0]?.templateId ?? '';
  const kind = KINDS[template.slice(0, template.indexOf(':'))];
  return kind ? t(...kind) : t('Cosmétique', 'Cosmetic');
}

function Artwork({ templateId }: { templateId: string | null }) {
  const [failed, setFailed] = useState(false);
  const source = cosmeticIconUrl(templateId);
  return source && !failed ? <img src={source} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    : <span className="tile-fallback"><ShopIcon /></span>;
}

export function ShopTile({ offer, language, t, disabled, onSelect }: { offer: ShopOffer; language: Language; t: Translate; disabled: boolean; onSelect(offer: ShopOffer): void }) {
  const templateId = offer.items[0]?.templateId ?? null;
  const body = <>
    <span className={cx('tile-art', templateId?.startsWith('AthenaCharacter:') && 'is-outfit')}><Artwork key={templateId} templateId={templateId} />{offer.items.length > 1 && <span className="tile-count">×{offer.items.length}</span>}</span>
    <span className="tile-name">{shopItemName(offer.items[0], language)}</span>
    <span className="tile-sub">
      <span>{offerKind(offer, t)}</span>
      {offer.owned ? <span className="tile-owned"><CheckIcon />{t('Au casier', 'Owned')}</span>
        : <span className="tile-price">{offer.regularPrice > offer.price && <del>{offer.regularPrice.toLocaleString(LOCALES[language])}</del>}<Vbucks amount={offer.price} language={LOCALES[language]} /></span>}
    </span>
  </>;
  return offer.owned ? <div className="tile is-owned">{body}</div>
    : <button type="button" className="tile" aria-disabled={disabled || undefined} onClick={() => !disabled && onSelect(offer)}>{body}</button>;
}

/** Liner's library grid: filter chips, a search field, and the rotation as square covers with their name and price under them. */
export function ShopPage() {
  const { state, native, sessionVerified, refresh } = useLauncher();
  const { t, preferences } = usePreferences();
  const language = preferences.language;
  const locale = LOCALES[language];
  const identity = state ? sessionIdentity(state.online) : null;
  const connected = native && sessionVerified && identity !== null && state?.online.mode === 'online' && !state.online.offline;
  const activeIdentity = connected ? identity : null;
  const [entry, setEntry] = useState<{ identity: string; catalog: ShopCatalog } | null>(null);
  const [feedback, setFeedback] = useState<{ identity: string; tone: 'error' | 'success'; message: string } | null>(null);
  const [selection, setSelection] = useState<{ identity: string; offer: ShopOffer } | null>(null);
  const [loadingIdentity, setLoadingIdentity] = useState<string | null>(null);
  const [purchasingIdentity, setPurchasingIdentity] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [now, setNow] = useState(Date.now);
  const latest = useRef(activeIdentity);
  const revision = useRef(0);
  const purchaseLock = useRef<string | null>(null);
  latest.current = activeIdentity;

  const catalog = activeIdentity && entry?.identity === activeIdentity ? entry.catalog : null;
  const selected = activeIdentity && selection?.identity === activeIdentity ? selection.offer : null;
  const shown = activeIdentity && feedback?.identity === activeIdentity ? feedback : null;
  const loading = activeIdentity !== null && loadingIdentity === activeIdentity;
  const purchasing = activeIdentity !== null && purchasingIdentity === activeIdentity;
  const expiresAt = catalog ? Date.parse(catalog.expiresAt) : NaN;
  const expired = Number.isFinite(expiresAt) && now >= expiresAt;

  const load = useCallback(async (key: string, clear = true) => {
    if (!saturn || latest.current !== key || purchaseLock.current === key) return;
    const asked = ++revision.current;
    setLoadingIdentity(key);
    if (clear) { setSelection(null); setFeedback(null); }
    try {
      const next = await saturn.getShop();
      if (asked !== revision.current || latest.current !== key) return;
      setEntry({ identity: key, catalog: next });
      // A changed price or a gone offer needs a new choice; a lower balance keeps the dialog with what is missing.
      setSelection(current => {
        if (!current || current.identity !== key) return null;
        const offer = next.offers.find(candidate => candidate.offerId === current.offer.offerId);
        return offer && !offer.owned && offer.price === current.offer.price && Date.now() < Date.parse(next.expiresAt) ? { identity: key, offer } : null;
      });
      setNow(Date.now());
    } catch (failure) {
      if (asked !== revision.current || latest.current !== key) return;
      setFeedback({ identity: key, tone: 'error', message: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      if (asked === revision.current && latest.current === key) setLoadingIdentity(null);
    }
  }, []);

  useEffect(() => {
    revision.current += 1;
    setEntry(null); setSelection(null); setFeedback(null); setLoadingIdentity(null); setPurchasingIdentity(null);
    purchaseLock.current = null;
    if (activeIdentity) void load(activeIdentity);
    return () => { revision.current += 1; };
  }, [activeIdentity, load]);

  useEffect(() => {
    if (!activeIdentity || !catalog) return;
    const onFocus = () => { if (document.visibilityState !== 'hidden') void load(activeIdentity, false); };
    const ticker = window.setInterval(() => setNow(Date.now()), 30_000);
    const delay = Date.parse(catalog.expiresAt) - Date.now();
    const rotation = delay > 0 && delay < 2_147_483_000 ? window.setTimeout(() => { setNow(Date.now()); void load(activeIdentity, false); }, delay + 100) : undefined;
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(ticker);
      if (rotation !== undefined) window.clearTimeout(rotation);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [activeIdentity, catalog, load]);

  const purchase = async () => {
    const key = activeIdentity, offer = selected;
    if (!saturn || !key || !offer || !catalog || loading || purchaseLock.current !== null || offer.owned || offer.price > catalog.vbucks || Date.now() >= Date.parse(catalog.expiresAt)) return;
    purchaseLock.current = key;
    setPurchasingIdentity(key);
    setFeedback(null);
    const asked = ++revision.current;
    try {
      const next = await saturn.purchaseShopOffer(offer.offerId, offer.price);
      if (asked !== revision.current || latest.current !== key) return;
      setEntry({ identity: key, catalog: next });
      setNow(Date.now());
      setSelection(null);
      setFeedback({ identity: key, tone: 'success', message: t(`${shopItemName(offer.items[0], language)} est dans ton casier.`, `${shopItemName(offer.items[0], language)} is in your locker.`) });
      await refresh();
    } catch (failure) {
      if (asked !== revision.current || latest.current !== key) return;
      setSelection(null);
      setFeedback({ identity: key, tone: 'error', message: failure instanceof Error ? failure.message : String(failure) });
      purchaseLock.current = null;
      await load(key, false);
    } finally {
      if (latest.current === key) { purchaseLock.current = null; setPurchasingIdentity(null); }
    }
  };

  const select = (offer: ShopOffer) => { if (activeIdentity && !loading && !purchasing && !expired) setSelection({ identity: activeIdentity, offer }); };
  const minutes = Math.max(0, Math.ceil((expiresAt - now) / 60_000));
  const remaining = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
  const shortfall = selected && catalog ? selected.price - catalog.vbucks : 0;

  const needle = query.trim().toLocaleLowerCase(locale);
  const visible = useMemo(() => (catalog?.offers ?? []).filter(offer => (filter === 'all' || offer.section === filter)
    && (!needle || offer.items.some(item => [item.name?.fr, item.name?.en, shopItemName(item, language)].some(name => name?.toLocaleLowerCase(locale).includes(needle)))
      || offerKind(offer, t).toLocaleLowerCase(locale).includes(needle))), [catalog, filter, needle, language, locale, t]);
  const sections = filter === 'all' ? (['featured', 'daily'] as const) : [filter];
  const sectionTitle = (section: 'featured' | 'daily') => section === 'featured' ? t('À la une', 'Featured') : t('Quotidien', 'Daily');

  return <div className="page shop">
    <header className="page-head">
      <h1 className="title">{t('Boutique', 'Item shop')}</h1>
      {catalog && Number.isFinite(expiresAt) && <p className="page-note"><ClockIcon />{expired ? t('Nouvelle boutique disponible', 'New shop available') : t(`Nouvelle boutique dans ${remaining}`, `New shop in ${remaining}`)}</p>}
    </header>

    <div className="toolbar">
      <Chips<Filter> label={t('Sections de la boutique', 'Shop sections')} value={filter} onChange={setFilter}
        options={[{ value: 'all', label: t('Tout', 'All') }, { value: 'featured', label: t('À la une', 'Featured') }, { value: 'daily', label: t('Quotidien', 'Daily') }]} />
      <span className="grow" />
      <label className="search"><SearchIcon /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('Rechercher un objet', 'Search items')} aria-label={t('Rechercher dans la boutique', 'Search the shop')} /></label>
      <span className="wallet" aria-live="polite"><span className="sr-only">{t('Ton solde :', 'Your balance:')} </span>{catalog ? <Vbucks amount={catalog.vbucks} language={locale} /> : '—'}</span>
      <IconButton tipSide="left" tip={t('Actualiser', 'Refresh')} onClick={() => activeIdentity && void load(activeIdentity)} disabled={!activeIdentity || loading || purchasing}>
        <RefreshIcon className={cx(loading && 'spin')} />
      </IconButton>
    </div>

    {!activeIdentity && <Notice icon={ErrorIcon}>{t('Connecte-toi au serveur SaturnFN pour voir ton solde et la boutique.', 'Connect to the SaturnFN server to see your balance and the shop.')}</Notice>}
    {shown && <Notice tone={shown.tone} icon={shown.tone === 'success' ? SuccessIcon : ErrorIcon}>{translate(language, shown.message)}</Notice>}

    {!catalog && loading && <div className="grid" role="status" aria-label={t('Chargement de la boutique…', 'Loading the shop…')}>
      {Array.from({ length: 10 }, (_, index) => <span key={index} className="tile-skeleton" aria-hidden><span /><i /><i /></span>)}
    </div>}

    {catalog && sections.map(section => {
      const offers = visible.filter(offer => offer.section === section);
      if (filter === 'all' && needle && offers.length === 0) return null;
      return <section key={section} className="shop-section" aria-labelledby={`shop-${section}`}>
        {filter === 'all' ? <h2 className="shelf-title" id={`shop-${section}`}>{sectionTitle(section)}</h2> : <h2 className="sr-only" id={`shop-${section}`}>{sectionTitle(section)}</h2>}
        {offers.length ? <div className="grid">{offers.map(offer => <ShopTile key={offer.offerId} offer={offer} language={language} t={t} disabled={loading || purchasing || expired} onSelect={select} />)}</div>
          : <p className="empty">{needle ? t(`Rien ne correspond à « ${query.trim()} ».`, `Nothing matches “${query.trim()}”.`) : t('Aucune offre dans cette section aujourd’hui.', 'No offers in this section today.')}</p>}
      </section>;
    })}
    {catalog && filter === 'all' && needle && visible.length === 0 && <p className="empty">{t(`Rien ne correspond à « ${query.trim()} ».`, `Nothing matches “${query.trim()}”.`)}</p>}

    <Modal open={selected !== null} onOpenChange={open => { if (!open && !purchasing) setSelection(null); }} closeLabel={t('Fermer', 'Close')} title={t('Acheter cet objet', 'Buy this item')}
      description={t('Les V-Bucks sont débités de ton compte SaturnFN. L’objet t’attend en jeu au prochain lancement.', 'The V-Bucks come off your SaturnFN account. The item is waiting in game the next time you launch.')} className="buy">
      {selected && catalog && <>
        <div className="buy-body">
          <div className="buy-art"><Artwork key={selected.offerId} templateId={selected.items[0]?.templateId ?? null} /></div>
          <div className="buy-copy">
            <p className="buy-kind">{offerKind(selected, t)}</p>
            <h3>{shopItemName(selected.items[0], language)}</h3>
            {selected.items.length > 1 && <ul>{selected.items.map((item, index) => <li key={`${item.templateId}:${index}`}>{shopItemName(item, language)}{item.quantity > 1 && ` × ${item.quantity}`}</li>)}</ul>}
            <dl className="ledger">
              <div><dt>{t('Prix', 'Price')}</dt><dd><Vbucks amount={selected.price} language={locale} /></dd></div>
              <div><dt>{t('Ton solde', 'Your balance')}</dt><dd><Vbucks amount={catalog.vbucks} language={locale} /></dd></div>
              {shortfall > 0
                ? <div className="ledger-total is-short"><dt>{t('Il te manque', 'You need')}</dt><dd><Vbucks amount={shortfall} language={locale} /></dd></div>
                : <div className="ledger-total"><dt>{t('Après l’achat', 'After buying')}</dt><dd><Vbucks amount={catalog.vbucks - selected.price} language={locale} /></dd></div>}
            </dl>
          </div>
        </div>
        <div className="modal-actions">
          <Button variant="ghost" onClick={() => setSelection(null)} disabled={purchasing}>{t('Annuler', 'Cancel')}</Button>
          <Button variant="light" onClick={() => void purchase()} disabled={purchasing || loading || expired || selected.owned || shortfall > 0}>
            {purchasing && <Spinner />}
            {purchasing ? t('Achat…', 'Buying…') : shortfall > 0 ? t('V-Bucks insuffisants', 'Not enough V-Bucks') : <>{t('Acheter pour', 'Buy for')} <Vbucks amount={selected.price} language={locale} /></>}
          </Button>
        </div>
      </>}
    </Modal>
  </div>;
}
