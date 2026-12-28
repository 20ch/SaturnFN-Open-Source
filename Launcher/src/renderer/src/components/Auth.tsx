import { useState, type FormEvent } from 'react';
import { LegalLinks, type Acceptance } from './Legal';
import { errorText } from '@/lib/actions';
import { saturn, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { HideIcon, RefreshIcon, ShowIcon } from '../icons';
import { Button, Notice, Spinner } from '../ui';
import { SantaHat, isChristmasSeason } from './Christmas';
import { translate } from '@shared/i18n';

/** The locked launcher: nothing but this card until the SaturnFN server has checked the session. */
export function AuthScreen() {
  const { t, preferences, updatePreferences } = usePreferences();
  const { native, state, loading, error, refresh } = useLauncher();
  const [register, setRegister] = useState(false);
  const [acceptance, setAcceptance] = useState<Acceptance>({ privacy: false, terms: false });
  const blocked = register && !(acceptance.privacy && acceptance.terms);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const online = state?.online.mode === 'online' ? state.online : null;
  const checking = native && loading;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!saturn || busy || blocked) return;
    setFailure(null); setBusy(true);
    try {
      const result = register ? await saturn.register(username, password, invite, acceptance) : await saturn.login(username, password);
      if (!result.ok) throw new Error(result.reason);
      setPassword(''); setInvite('');
      await refresh();
    } catch (reason) { setFailure(errorText(reason)); }
    finally { setBusy(false); }
  }
  const switchMode = () => { setRegister(!register); setAcceptance({ privacy: false, terms: false }); setPassword(''); setReveal(false); setFailure(null); };

  return <main className="auth" aria-labelledby="auth-title">
    <section className="auth-card" aria-busy={checking}>
      {register && <button type="button" className="link legal-lang" disabled={busy}
        onClick={() => { setAcceptance({ privacy: false, terms: false }); updatePreferences({ language: preferences.language === 'fr' ? 'en' : 'fr' }); }}>
        {t('English', 'Français')}
      </button>}
      <span className="auth-logo-wrap">
        <img className="auth-logo" src="./assets/saturn-logo.png" alt="SaturnFN" draggable={false} />
        {preferences.christmas && isChristmasSeason() && <SantaHat className="santa-hat" />}
      </span>
      <h1 id="auth-title">{t(register ? 'Créer ton compte' : 'Bon retour', register ? 'Create your account' : 'Welcome back')}</h1>
      <p className="auth-lede">{t(register ? 'Ton code d’invitation ouvre un compte SaturnFN.' : 'Connecte-toi avec ton compte SaturnFN pour retrouver l’île.',
        register ? 'Your invitation code opens a SaturnFN account.' : 'Sign in with your SaturnFN account to get back to the island.')}</p>

      {checking ? <p className="auth-checking" role="status"><Spinner />{t('Vérification de ta session…', 'Checking your session…')}</p> : <>
        {!native && <Notice>{t('Aperçu navigateur : la connexion se fait dans l’application Mac.', 'Browser preview: sign in from the Mac app.')}</Notice>}
        {state?.online.mode === 'local' && <Notice>{t('Aucun serveur de comptes n’est configuré pour cette application.', 'No account server is configured for this application.')}</Notice>}
        {(error || online?.account || online?.offline) && <div className="auth-retry">
          <Notice tone="error">{error || t(online?.offline ? 'Le serveur SaturnFN ne répond pas. Il faut une connexion pour ouvrir le launcher.' : 'Ta session doit être vérifiée. Reconnecte-toi ou réessaie.',
            online?.offline ? 'The SaturnFN server is not answering. A connection is needed to open the launcher.' : 'Your session needs to be checked. Sign in again or retry.')}</Notice>
          <Button variant="ghost" onClick={() => void refresh()}><RefreshIcon />{t('Réessayer la connexion', 'Retry the connection')}</Button>
        </div>}

        <form className="auth-form" onSubmit={event => void submit(event)}>
          {register && <label className="field">
            <span>{t('Code d’invitation', 'Invitation code')}</span>
            <input className="input input-code" value={invite} onChange={event => setInvite(event.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="characters"
              required placeholder="XXXX-XXXX-XXXX-XXXX" disabled={busy} />
            <small>{t('Chaque code crée un seul compte.', 'Each code creates one account.')}</small>
          </label>}
          <label className="field">
            <span>{t('Identifiant', 'Username')}</span>
            <input className="input" value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" spellCheck={false}
              minLength={3} maxLength={16} pattern="[A-Za-z0-9_-]{3,16}" required disabled={busy} />
            {register && <small>{t('3 à 16 caractères : lettres, chiffres, - ou _.', '3 to 16 characters: letters, digits, - or _.')}</small>}
          </label>
          <label className="field">
            <span>{t('Mot de passe', 'Password')}</span>
            <span className="input-wrap">
              <input className="input" type={reveal ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)}
                autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 8 : 1} maxLength={128} required disabled={busy} />
              <button type="button" className="input-reveal" aria-label={t(reveal ? 'Masquer le mot de passe' : 'Afficher le mot de passe', reveal ? 'Hide password' : 'Show password')}
                aria-pressed={reveal} onClick={() => setReveal(!reveal)} disabled={busy}>{reveal ? <HideIcon /> : <ShowIcon />}</button>
            </span>
            {register && <small>{t('8 caractères minimum.', 'At least 8 characters.')}</small>}
          </label>
          {register && <fieldset className="legal-field">
            <legend>{t('Lis et accepte les deux documents pour continuer.', 'Read and accept both documents to continue.')}</legend>
            <LegalLinks acceptance={acceptance} onChange={setAcceptance} disabled={busy} />
          </fieldset>}
          {failure && <Notice tone="error">{translate(preferences.language, failure)}</Notice>}
          <Button type="submit" variant="light" className="auth-submit" disabled={!native || busy || blocked || state?.online.mode === 'local'}>
            {busy && <Spinner />}
            {t(busy ? register ? 'Création du compte…' : 'Connexion…' : register ? 'Créer mon compte' : 'Se connecter',
              busy ? register ? 'Creating account…' : 'Signing in…' : register ? 'Create my account' : 'Sign in')}
          </Button>
        </form>
        <p className="auth-switch">{t(register ? 'Déjà un compte ?' : 'Pas encore de compte ?', register ? 'Already have an account?' : 'No account yet?')}{' '}
          <button type="button" className="link" onClick={switchMode} disabled={busy}>{t(register ? 'Se connecter' : 'J’ai un code d’invitation', register ? 'Sign in' : 'I have an invitation code')}</button></p>
      </>}
    </section>
    <p className="auth-season">{t('Chapitre 2, saison 3', 'Chapter 2, Season 3')}</p>
  </main>;
}
