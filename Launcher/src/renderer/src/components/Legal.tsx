import { useState } from 'react';
import { usePreferences } from '@/lib/preferences';
import { Button, Modal } from '../ui';

export type DocumentId = 'privacy' | 'terms';
export type Acceptance = Record<DocumentId, boolean>;
type Translate = (fr: string, en: string) => string;
const contact = 'discord.invalid/invite/example';

export function legalDocument(id: DocumentId, t: Translate) {
  const help = [t('Contacter l’équipe', 'Contact the team'),
    t('Sur le Discord officiel de SaturnFN, demande à l’équipe un échange privé. Indique ton pseudo et ta demande. Ne publie jamais ton mot de passe, un code d’accès ou tes coordonnées bancaires.',
      'Ask the SaturnFN team for a private conversation on the official Discord. Include your username and request. Never post your password, an access code or payment details.') + '  ' + contact];
  return id === 'privacy' ? {
    title: t('Politique de confidentialité', 'Privacy Policy'),
    action: t('J’ai lu et j’accepte la politique de confidentialité.', 'I have read and accept the Privacy Policy.'),
    sections: [
      [t('Ton compte SaturnFN', 'Your SaturnFN account'),
        t('L’équipe SaturnFN utilise ton identifiant, ton pseudo et ton code d’invitation pour créer et gérer ton compte. Le serveur conserve une empreinte du mot de passe pour vérifier tes connexions. Le launcher chiffre ta session sur ton Mac pour te reconnecter.',
          'The SaturnFN team uses your username, display name and invitation code to create and manage your account. The server stores a password hash to check sign-ins. The launcher encrypts your session on your Mac to keep you signed in.')],
      [t('En ligne et en partie', 'Online and in matches'),
        t('Les serveurs utilisent ton adresse IP et les données de connexion pour acheminer les parties et limiter les abus. Ils enregistrent tes amis, réglages, objets, résultats, achats et solde pour retrouver ta progression. Ton pseudo est visible par défaut. Le mode anonyme limite son affichage en partie. Si Discord est ouvert, il peut afficher ton activité.',
          'Servers use your IP address and connection data to route matches and limit abuse. They save your friends, settings, items, results, purchases and balance to restore your progress. Your display name is visible by default. Anonymous Mode limits how it appears in matches. If Discord is running, it may display your activity.')],
      [t('Signalements et contrôles', 'Reports and fair play'),
        t('Les serveurs analysent notamment les mouvements et les actions de jeu pour repérer la triche. Les modérateurs peuvent examiner les identifiants, le motif du signalement, les commentaires et les relevés de partie dans un salon Discord privé.',
          'Servers analyse movement and gameplay to detect cheating. Moderators can review account IDs, report reasons, comments and match records in a private Discord channel.')],
      [t('Vidéo facultative', 'Optional video'),
        t('Cette acceptation n’active pas la vidéo. Si tu l’autorises séparément, le launcher enregistre la fenêtre du jeu sans son pendant la partie, au maximum une heure. En cas de signalement valide contre toi, il peut envoyer aux modérateurs la séquence du début de partie au signalement. Le serveur supprime les vidéos après 48 heures.',
          'Accepting this policy does not enable recording. With your separate permission, the launcher records the game window without sound during a match for up to one hour. If a valid report is filed against you, it may upload footage from the start of the match to the report for moderator review. The server deletes videos after 48 hours.')],
      [t('Boutique du site', 'Website shop'),
        t('Pour les achats en euros, Stripe traite le paiement. SaturnFN associe la référence, le montant et le statut du paiement au compte destinataire pour livrer les articles et vérifier les demandes d’aide.',
          'Stripe processes payments in euros. SaturnFN links the payment reference, amount and status to the recipient account to deliver items and investigate support requests.')],
      [t('Conservation et demandes', 'Retention and requests'),
        t('Le profil et l’historique des achats sont conservés pour maintenir ton compte et vérifier les transactions. Tu peux demander à l’équipe de consulter, corriger ou supprimer tes données et lui demander ce qui doit être conservé et pourquoi.',
          'Profile and purchase records are kept to maintain your account and verify transactions. You can ask the team to access, correct or delete your data and ask what needs to be kept and why.')],
      help
    ]
  } : {
    title: t('Conditions d’utilisation', 'Terms of Service'),
    action: t('J’ai lu et j’accepte les conditions d’utilisation.', 'I have read and accept the Terms of Service.'),
    sections: [
      [t('Un projet communautaire', 'A community project'),
        t('SaturnFN est un projet indépendant, sans affiliation avec Epic Games. Ton compte, tes objets et tes V-Bucks SaturnFN sont propres à ce service. Ils ne sont pas transférés sur un compte Epic. Utilise uniquement des fichiers de jeu auxquels tu as légalement accès.',
          'SaturnFN is an independent community project unaffiliated with Epic Games. Your SaturnFN account, items and V-Bucks are specific to this service. They do not transfer to an Epic account. Only use game files you are entitled to access.')],
      [t('Ton accès', 'Your access'),
        t('Une invitation permet de créer un compte. Utilise un mot de passe unique et garde tes accès privés. Ne te fais pas passer pour une autre personne. Si tu as besoin de l’autorisation d’un parent ou responsable légal, demande-la avant de créer ton compte ou de faire un achat.',
          'One invitation creates one account. Use a unique password and keep your login details private. Do not impersonate others. If you need permission from a parent or guardian, get it before creating an account or making a purchase.')],
      [t('Respect et jeu équitable', 'Respect and fair play'),
        t('Le harcèlement, les menaces, la divulgation de données privées, la triche et l’exploitation de bugs pour gagner des objets ou de la monnaie sont interdits. Signale les problèmes à l’équipe. Les infractions peuvent entraîner une suspension ou un bannissement. Tu peux demander un réexamen en privé.',
          'Harassment, threats, sharing private information, cheating and exploiting bugs for items or currency are prohibited. Report issues to the team. Violations can lead to suspension or a ban. You can request a private review.')],
      [t('Achats et codes créateur', 'Purchases and creator codes'),
        t('Vérifie le prix et le compte destinataire avant de confirmer. En jeu, un code créateur valide attribue à un autre joueur 20 % des V-Bucks dépensés sans surcoût. Un remboursement annule cette commission.',
          'Check the price and recipient before confirming. In game, a valid creator code gives another player 20% of the V-Bucks spent at no extra cost to you. A refund reverses that commission.')],
      [t('Demandes de remboursement', 'Refund requests'),
        t('Les tickets en jeu concernent uniquement les tenues achetées avec des V-Bucks en boutique. Un retour retire la tenue et restitue les V-Bucks. Le passe, les niveaux, récompenses, accessoires et cadeaux sont exclus. Pour un paiement en euros, contacte l’équipe. Ces règles de jeu ne limitent pas tes droits légaux.',
          'In-game tickets apply only to outfits bought with V-Bucks in the item shop. Returning an outfit removes it and restores your V-Bucks. Passes, levels, rewards, accessories and gifts are excluded. Contact the team about payments in euros. These game rules do not limit your legal rights.')],
      [t('Disponibilité', 'Availability'),
        t('Des mises à jour peuvent être nécessaires pour jouer. La maintenance peut interrompre les parties ou les connexions. Si tu constates un problème de solde ou d’accès, indique à l’équipe la date et le mode de jeu concernés.',
          'Updates may be required to play. Maintenance can interrupt matches or sign-ins. For balance or access issues, tell the team when it happened and which game mode you used.')],
      help
    ]
  };
}

export function LegalLinks({ acceptance, onChange, disabled }: {
  acceptance?: Acceptance; onChange?: (value: Acceptance) => void; disabled?: boolean;
}) {
  const { t } = usePreferences();
  const [active, setActive] = useState<DocumentId | null>(null);
  const [read, setRead] = useState(false);
  const doc = active && legalDocument(active, t);
  return <div className="legal-links">
    {(['privacy', 'terms'] as const).map(id => <button className="legal-link" type="button" key={id}
      disabled={disabled} onClick={() => { setRead(false); setActive(id); }}>
      <span>{legalDocument(id, t).title}</span>
      <strong>{acceptance?.[id] ? t('✓ Accepté', '✓ Accepted') : t('Lire', 'Read')}</strong>
    </button>)}
    {active && doc && <Modal open onOpenChange={open => { if (!open) setActive(null); }} className="legal-modal"
      title={doc.title} closeLabel={t('Fermer', 'Close')} description={t('SaturnFN · 17 décembre 2026', 'SaturnFN · 17 December 2026')}>
      <article className="legal-text" tabIndex={0} aria-label={doc.title}
        ref={node => { if (node && node.clientHeight > 0 && node.scrollHeight <= node.clientHeight + 1) setRead(true); }}
        onScroll={e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) setRead(true); }}>
        {doc.sections.map(([title, body]) => <section key={title}><h3>{title}</h3><p>{body}</p></section>)}
      </article>
      {acceptance && onChange && <div className="legal-consent">
        {!read && <p role="status">{t('Fais défiler le texte jusqu’à la fin pour activer la case.', 'Scroll to the end to enable the checkbox.')}</p>}
        <label><input type="checkbox" disabled={!read && !acceptance[active]} checked={acceptance[active]}
          onChange={event => onChange({ ...acceptance, [active]: event.currentTarget.checked })} />{doc.action}</label>
      </div>}
      <div className="modal-actions"><Button variant="light" onClick={() => setActive(null)}>
        {acceptance ? t('Retour à l’inscription', 'Back to sign-up') : t('Fermer', 'Close')}
      </Button></div>
    </Modal>}
  </div>;
}
