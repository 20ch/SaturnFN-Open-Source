import type { ReactNode } from 'react';
import { Faq, type FaqItem } from '@/components/ui/faq';
import { useLang, type Lang } from '@/lib/lang';
import { DISCORD_URL } from '@/lib/live';

const discord = (label: string) => <a href={DISCORD_URL} target="_blank" rel="noreferrer">{label}</a>;

// French puts a narrow no-break space ( ) before ? and :. Ids stay the same in both languages so the open answer survives a switch.
const QUESTIONS: Record<Lang, FaqItem[]> = {
  fr: [
    { id: 'gratuit', question: 'Est-ce que c’est gratuit ?',
      answer: 'Oui. Le launcher est gratuit et les V-⁠Bucks se gagnent en jouant, jusqu’à 10 000 par jour. Rien ne s’achète avec de l’argent réel.' },
    { id: 'windows', question: 'Ça marche sur Windows ?',
      answer: 'Non. SaturnFN fait tourner la version Mac de Fortnite 13.40, il faut donc un Mac. Les Mac Apple Silicon et Intel sont tous les deux pris en charge.' },
    { id: 'amis', question: 'Je peux jouer avec mes amis ?',
      answer: 'Oui. Ajoute-les, vois qui est en ligne et monte un groupe depuis le jeu. Au lancement, le Mac le mieux connecté du groupe héberge la partie.' },
    { id: 'seul', question: 'Et si je joue seul ?',
      answer: 'Les places libres sont prises par 15 bots. Ils sautent du bus, ramassent du butin et se battent.' },
    { id: 'invitation', question: 'Pourquoi un code d’invitation ?',
      answer: <>Pour garder des parties entre gens qui se connaissent. Les codes se demandent sur {discord('le Discord')}, et chacun ne sert qu’une fois.</> },
    { id: 'casier', question: 'Où sont gardés mon casier et mes V-⁠Bucks ?',
      answer: 'Sur ton compte SaturnFN, pas sur ton Mac. Connecte-toi depuis un autre Mac et tu retrouves ton niveau, ton casier et tes V-⁠Bucks.' },
    { id: 'triche', question: 'Et les tricheurs ?',
      answer: 'L’hôte de chaque partie surveille le vol, la vitesse et la téléportation. Un tricheur pris sur le fait est renvoyé au lobby, puis banni pendant 30 jours.' },
    { id: 'launcher', question: 'Je dois laisser le launcher ouvert ?',
      answer: 'Oui, c’est lui qui relie ta partie au serveur. Tu peux le réduire ou le masquer, sa fenêtre revient à la fin de la partie.' },
    { id: 'epic', question: 'SaturnFN est-il lié à Epic Games ?',
      answer: 'Non. C’est un projet de fans indépendant. Fortnite est une marque d’Epic Games, qui ne soutient pas SaturnFN et ne s’en occupe pas.' },
  ],
  en: [
    { id: 'gratuit', question: 'Is it free?',
      answer: 'Yes. The launcher is free and V-⁠Bucks are earned by playing, up to 10,000 a day. Nothing can be bought with real money.' },
    { id: 'windows', question: 'Does it work on Windows?',
      answer: 'No. SaturnFN runs the Mac version of Fortnite 13.40, so you need a Mac. Apple Silicon and Intel Macs are both supported.' },
    { id: 'amis', question: 'Can I play with my friends?',
      answer: 'Yes. Add them, see who’s online and form a party from the game. When the match starts, the best-connected Mac in the party hosts it.' },
    { id: 'seul', question: 'What if I play alone?',
      answer: 'The empty spots are taken by 15 bots. They jump from the bus, pick up loot and fight.' },
    { id: 'invitation', question: 'Why an invitation code?',
      answer: <>To keep matches between people who know each other. Ask for a code on {discord('the Discord')}; each one works only once.</> },
    { id: 'casier', question: 'Where are my locker and V-⁠Bucks kept?',
      answer: 'On your SaturnFN account, not on your Mac. Sign in from another Mac and you get your level, locker and V-⁠Bucks back.' },
    { id: 'triche', question: 'What about cheaters?',
      answer: 'The host of each match watches for flying, speed and teleporting. A cheater caught in the act is sent back to the lobby, then banned for 30 days.' },
    { id: 'launcher', question: 'Do I need to keep the launcher open?',
      answer: 'Yes, it connects your match to the server. You can minimise or hide it; its window comes back when the match ends.' },
    { id: 'epic', question: 'Is SaturnFN linked to Epic Games?',
      answer: 'No. It’s an independent fan project. Fortnite is a trademark of Epic Games, which does not endorse or run SaturnFN.' },
  ],
};

export function Questions() {
  const { lang, t } = useLang();
  return <section id="questions" className="shell section questions" aria-labelledby="questions-title">
    <div className="section-head">
      <h2 id="questions-title">Questions</h2>
      <p>{t<ReactNode>(<>Une autre question{' '}? On répond sur {discord('le Discord')}.</>, <>Another question? We answer on {discord('the Discord')}.</>)}</p>
    </div>
    <Faq items={QUESTIONS[lang]} defaultValue="gratuit" />
  </section>;
}
