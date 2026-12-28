import { useState, type FormEvent } from 'react';
import { ArrowClockwiseIcon, ArrowRightIcon, CircleNotchIcon, LockKeyIcon, UserCircleIcon } from '@phosphor-icons/react';
import { Alert, Button, Modal } from './ui';
import { saturn, useLauncher } from '../lib/launcher';
import { usePreferences } from '../lib/preferences';
import { errorText } from '../lib/actions';
import { Brand } from './Brand';

type AuthFormProps = {
  register: boolean;
  onSuccess?(): void;
  onRegisterChange(register: boolean): void;
  onBusyChange?(busy: boolean): void;
};

/** The same account form serves the locked launcher and account dialogs. */
export function AuthForm({ register, onSuccess, onRegisterChange, onBusyChange }: AuthFormProps) {
  const { t } = usePreferences(); const { native, state, refresh } = useLauncher();
  const [username, setUsername] = useState(''); const [password, setPassword] = useState(''); const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!saturn || busy) return; setError(null); setBusy(true); onBusyChange?.(true);
    try {
      const result = register ? await saturn.register(username, password, invite) : await saturn.login(username, password);
      if (!result.ok) throw new Error(result.reason);
      setPassword(''); setInvite(''); await refresh(); onSuccess?.();
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); onBusyChange?.(false); }
  }
  return <>
    {!native && <Alert>{t('Aperçu navigateur. La connexion sécurisée est disponible dans l’application Electron.', 'Browser preview. Secure sign-in is available in the Electron app.')}</Alert>}
    {state?.online.mode === 'local' && <Alert>{t('Aucun serveur de comptes n’est configuré pour cette application.', 'No account server is configured for this application.')}</Alert>}
    <form onSubmit={event => void submit(event)} className="auth-form">
      <div className="field-group"><label htmlFor="username"><UserCircleIcon />{t('Identifiant', 'Username')}</label><input id="username" value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" minLength={3} maxLength={16} pattern="[A-Za-z0-9_-]{3,16}" required placeholder={t('Ton identifiant SaturnFN', 'Your SaturnFN username')} disabled={busy} /></div>
      <div className="field-group"><label htmlFor="password"><LockKeyIcon />{t('Mot de passe', 'Password')}</label><input id="password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 8 : 1} maxLength={128} required placeholder="••••••••" disabled={busy} /></div>
      {register && <div className="field-group"><label htmlFor="invite">{t('Code d’invitation', 'Invitation code')}</label><input id="invite" value={invite} onChange={event => setInvite(event.target.value)} autoComplete="off" required disabled={busy} /></div>}
      {error && <Alert tone="error">{error}</Alert>}
      <Button variant="primary" type="submit" disabled={!native || busy || state?.online.mode === 'local'}>{t(busy ? 'Connexion…' : register ? 'Créer mon compte' : 'Se connecter', busy ? 'Connecting…' : register ? 'Create my account' : 'Sign in')}<ArrowRightIcon /></Button>
      <Button variant="quiet" onClick={() => { const next = !register; onRegisterChange(next); setPassword(''); setError(null); }} disabled={busy}>{t(register ? 'J’ai déjà un compte' : 'J’ai un code d’invitation', register ? 'I already have an account' : 'I have an invitation code')}</Button>
    </form><p className="auth-privacy"><LockKeyIcon />{t('Session chiffrée avec le trousseau macOS.', 'Session encrypted with the macOS keychain.')}</p>
  </>;
}

/** No dialog, dismiss button, or Escape handler can bypass this screen. */
export function AuthScreen() {
  const { t } = usePreferences(); const { native, state, loading, error, refresh } = useLauncher();
  const [register, setRegister] = useState(false);
  const online = state?.online.mode === 'online' ? state.online : null;
  const checking = native && loading;
  return <main className="auth-screen" aria-labelledby="auth-title">
    <section className="auth-card" aria-busy={checking}>
      <div className="auth-brand"><Brand /><p>{t('Tes souvenirs commencent ici.', 'Your memories start here.')}</p></div>
      <header className="auth-heading"><h1 id="auth-title">{t(checking ? 'Vérification de ta session' : register ? 'Créer un compte' : 'Connexion', checking ? 'Checking your session' : register ? 'Create an account' : 'Sign in')}</h1><p>{t('Connecte-toi à ton compte SaturnFN pour accéder au launcher.', 'Sign in to your SaturnFN account to access the launcher.')}</p></header>
      {checking ? <div className="auth-loading" role="status"><CircleNotchIcon className="auth-loading-indicator" />{t('Connexion sécurisée en cours…', 'Connecting securely…')}</div> : <>
        {(error || online?.account || online?.offline) && <div className="auth-connection-status"><Alert tone="error">{error || t(online?.offline ? 'Le serveur est injoignable. Une connexion valide est nécessaire pour accéder au launcher.' : 'Ta session doit être vérifiée. Reconnecte-toi ou réessaie la connexion.', online?.offline ? 'The server is unreachable. A valid connection is required to access the launcher.' : 'Your session needs verification. Sign in again or retry the connection.')}</Alert><Button variant="quiet" onClick={() => void refresh()}><ArrowClockwiseIcon />{t('Réessayer la connexion', 'Retry connection')}</Button></div>}
        <AuthForm register={register} onRegisterChange={setRegister} />
      </>}
    </section>
  </main>;
}

export function AuthModal({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const { t } = usePreferences(); const [register, setRegister] = useState(false); const [busy, setBusy] = useState(false);
  return <Modal open={open} onOpenChange={value => { if (!busy) { onOpenChange(value); if (!value) setRegister(false); } }} title={t(register ? 'Créer un compte' : 'Connexion', register ? 'Create an account' : 'Sign in')} className="auth-modal">
    <div className="auth-brand"><Brand /><p>{t('Tes souvenirs commencent ici.', 'Your memories start here.')}</p></div>
    <AuthForm register={register} onSuccess={() => onOpenChange(false)} onRegisterChange={setRegister} onBusyChange={setBusy} />
  </Modal>;
}
