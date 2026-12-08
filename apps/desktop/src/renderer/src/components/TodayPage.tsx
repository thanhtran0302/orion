import { AlarmClock, AlertCircle, Brain, CalendarClock, Check, ChevronDown, ChevronRight, HelpCircle, Hourglass, Loader2, Mail, Moon, Pencil, Plug, RotateCw, Send, ShieldCheck, Sun, Video, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Brief, BriefDue, BriefLearned, BriefLine, BriefMail, BriefMeeting, BriefPrefs, BriefWait } from "@shared/types";
import { hourOf, setBriefPrefs } from "../lib/brief";
import { useRoutines } from "../lib/routines";
import { useLessons } from "../lib/lessons";
import { BackButton } from "./BackButton";
import { fieldClass, ipcError } from "./Modal";
import { Ideas } from "./RoutinesPage";
import { NightLessons } from "./Lessons";
import { brainNightLine, openBrainPage, shortDate, today as todayIso, useBrainPages } from "../lib/brain";
import type { BrainNightLine } from "@shared/brain";

type Props = {
  brief: Brief | null;
  prefs: BriefPrefs;
  onPrefs: (prefs: BriefPrefs) => void;
  onOpenConversation: (id: string) => void;
  onOpenApps: (query?: string) => void;
  onOpenSettings: () => void;
  onClose: () => void;
  /** iPhone : retour à la liste. */
  onBack?: () => void;
};

/**
 * La page « Aujourd'hui » : le brief du matin (apps/sync/src/brief.ts). Ce qui attend l'utilisateur dans Orion, les
 * promesses de ses agents restées sans suite, sa journée, ses mails importants, ce qui est en cours (ce que ses agents
 * attendent), ce que ses routines ont fait cette nuit et les idées. Tout ce qui vient d'un mail ou
 * d'un rendez-vous s'affiche en texte simple. Coupé, la page propose de l'allumer.
 */
export function TodayPage({ brief, prefs, onPrefs, onOpenConversation, onOpenApps, onOpenSettings, onClose, onBack }: Props) {
  const { ideas, edit, openPage } = useRoutines();
  const lessons = useLessons();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Les attentes que l'utilisateur vient d'arrêter : elles partent tout de suite, sans attendre la fiche suivante. */
  const [stopped, setStopped] = useState<Set<string>>(new Set());
  const asked = useRef(false);

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await window.orion.brief.refresh();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setRefreshing(false);
    }
  };
  // Allumé mais pas encore de fiche aujourd'hui (le premier brief, ou un jour nouveau) : on la demande tout de suite.
  useEffect(() => {
    if (prefs.enabled && !brief && !asked.current) {
      asked.current = true;
      void refresh();
    }
  }, [prefs.enabled, brief]);

  const enable = async () => {
    setError(null);
    try {
      onPrefs(await setBriefPrefs(prefs, { enabled: true }));
      asked.current = true;
      // Le service relit la fiche « me » à la synchro suivante : on laisse le temps à l'envoi de partir.
      setTimeout(() => void refresh(), 3000);
    } catch (e) {
      setError(ipcError(e));
    }
  };

  const today = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" }).format(Date.now());
  const noSources = brief && brief.sources.gmail === 0 && brief.sources.calendar === 0;
  const promises = brief?.promises ?? [];
  // Les promesses du cerveau qui arrivent à échéance (ticket #25) : « Fait » les sort tout de suite d'ici.
  const [kept, setKept] = useState<Set<string>>(new Set());
  const due = (brief?.due ?? []).filter((d) => !kept.has(d.id));
  const ongoing = (brief?.ongoing ?? []).filter((w) => !stopped.has(w.id));
  const learned = brief?.learned ?? [];
  // Les pages du cerveau que les mails ont mises à jour cette nuit (ticket #25, phase 2), celles qui existent encore.
  const brainPages = useBrainPages();
  const brainNight = brainNightLine(brief?.brain, brainPages);
  const empty =
    brief &&
    !brief.needsYou.length &&
    !promises.length &&
    !due.length &&
    !brief.meetings.length &&
    !brief.mail.length &&
    !brief.routines.length &&
    !ideas.length &&
    !learned.length &&
    !brainNight &&
    !(lessons.available && lessons.list.some((l) => l.state === "proposed"));

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Aujourd'hui</h1>
        <div className="no-drag ml-auto flex items-center gap-1">
          {prefs.enabled && (
            <button
              onClick={() => void refresh()}
              disabled={refreshing}
              className="touch-target rounded-full p-2 text-muted hover:bg-hover hover:text-text disabled:opacity-50"
              aria-label="Mettre à jour"
              title="Relire mes mails et mon agenda maintenant"
            >
              <RotateCw size={16} className={refreshing ? "animate-spin" : ""} />
            </button>
          )}
          {!onBack && (
            <button onClick={onClose} className="touch-target rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Fermer" title="Fermer (Échap)">
              <X size={18} />
            </button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] text-muted">
            <span className="font-medium text-text">{today.charAt(0).toUpperCase() + today.slice(1)}</span>
            {prefs.enabled && brief?.checkedAt ? ` · mis à jour à ${hourOf(brief.checkedAt)}` : ""}
          </p>
          {error && <p className="mt-3 px-1 text-[13px] text-danger">{error}</p>}

          {!prefs.enabled ? (
            <>
              <Offer onEnable={() => void enable()} onConnect={() => onOpenApps("gmail")} />
              <NightLessons onOpenConversation={onOpenConversation} />
            </>
          ) : !brief ? (
            <p className="mt-10 flex items-center justify-center gap-2 text-[13px] text-muted">
              <Loader2 size={15} className="animate-spin" /> Je prépare ton brief…
            </p>
          ) : (
            <>
              {noSources && (
                <div className="mt-5 rounded-2xl border border-border bg-surface p-4 text-[13px]">
                  <p>Connecte Gmail et Google Agenda : je mettrai ici tes mails importants et tes rendez-vous du jour.</p>
                  <button onClick={() => onOpenApps("gmail")} className="mt-3 flex items-center gap-1.5 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text">
                    <Plug size={13} /> Connecter
                  </button>
                </div>
              )}

              {brief.needsYou.length > 0 && (
                <Section title="À toi de voir">
                  {brief.needsYou.map((line) => (
                    <Line key={line.id} line={line} onOpen={() => openLine(line, { onOpenConversation, onOpenApps, edit, openPage })} />
                  ))}
                </Section>
              )}

              {promises.length > 0 && (
                <Section title="Promesses à suivre">
                  {promises.map((p) => (
                    <PromiseRow key={p.id} promise={p} onOpen={() => onOpenConversation(p.conversationId)} onError={setError} />
                  ))}
                </Section>
              )}

              {due.length > 0 && (
                <Section title="Promesses à tenir">
                  {due.map((d) => (
                    <DueRow key={d.id} due={d} onDone={() => setKept((s) => new Set(s).add(d.id))} onError={setError} />
                  ))}
                </Section>
              )}

              {brief.meetings.length > 0 && (
                <Section title="Ta journée">
                  {brief.meetings.map((m) => (
                    <Meeting key={m.id} meeting={m} />
                  ))}
                </Section>
              )}

              {brief.mail.length > 0 && (
                <Section title="Mails importants">
                  {brief.mail.map((m) => (
                    <MailRow key={m.id} mail={m} onReplied={onOpenConversation} onError={setError} />
                  ))}
                </Section>
              )}

              {ongoing.length > 0 && (
                <Section title="En cours">
                  {ongoing.map((w) => (
                    <OngoingRow key={w.id} wait={w} onOpen={() => onOpenConversation(w.conversationId)} onStopped={() => setStopped((s) => new Set(s).add(w.id))} onError={setError} />
                  ))}
                </Section>
              )}

              {brief.routines.length > 0 && (
                <Section title="Routines depuis hier soir">
                  {brief.routines.map((r) => (
                    <button key={`${r.key}:${r.at}`} onClick={() => (r.conversationId ? onOpenConversation(r.conversationId) : edit(r.key))} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
                      <AlarmClock size={16} className="shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate text-[14px]">{r.name}</span>
                      <span className={`flex shrink-0 items-center gap-1 text-[12px] ${r.outcome === "failed" || r.outcome === "missed" ? "text-danger" : "text-muted"}`}>
                        {r.outcome === "failed" ? "n'a pas abouti" : r.outcome === "missed" ? "manquée" : r.outcome === "quiet" ? "rien à signaler" : <><Check size={13} /> {hourOf(r.at)}</>}
                      </span>
                    </button>
                  ))}
                </Section>
              )}

              <Ideas ideas={ideas} onOpen={edit} />
              {brainNight && <BrainNight line={brainNight} />}
              <NightFacts learned={learned} onError={setError} onOpenSettings={onOpenSettings} />
              <NightLessons onOpenConversation={onOpenConversation} />

              {empty && (
                <div className="mt-12 flex flex-col items-center px-6 text-center">
                  <Sun size={28} className="text-faint" />
                  <p className="mt-3 text-[14px] font-medium">Rien qui ait besoin de toi pour l'instant</p>
                  {brief.checkedAt && <p className="mt-1 text-[13px] text-muted">Dernière vérification à {hourOf(brief.checkedAt)}.</p>}
                </div>
              )}

              <p className="mt-8 px-1 text-center text-[12px] text-faint">
                Je lis tes nouveaux mails et ton agenda toutes les 30 minutes, sans faire travailler tes agents
                {brief.mail.some((m) => m.draft) ? " (sauf pour les brouillons)." : "."}{" "}
                <button onClick={onOpenSettings} className="font-medium text-muted underline-offset-2 hover:text-text hover:underline">
                  Régler le brief
                </button>
              </p>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/** Où emmène une ligne de « À toi de voir ». */
function openLine(line: BriefLine, go: { onOpenConversation: (id: string) => void; onOpenApps: (query?: string) => void; edit: (key: string) => void; openPage: (key?: string) => void }): void {
  if (line.open?.conversationId) go.onOpenConversation(line.open.conversationId);
  else if (line.open?.routine) go.openPage(line.open.routine);
  else if (line.open?.apps) go.onOpenApps(line.open.apps);
}

/** La première fois : ce que fait le brief, et rien n'est lu avant le « Oui ». */
function Offer({ onEnable, onConnect }: { onEnable: () => void; onConnect: () => void }) {
  // Le serveur retient la nuit ce qui revient dans les conversations (ticket #11) : allumé avec le brief, on le dit.
  const [learns, setLearns] = useState(false);
  useEffect(() => {
    void window.orion.brief.learns().then(setLearns, () => {});
  }, []);
  return (
    <div className="mt-6 rounded-2xl border border-border bg-surface p-5">
      <p className="flex items-start gap-2.5 text-[15px] leading-snug font-medium">
        <Sun size={18} className="mt-0.5 shrink-0 text-accent" />
        Je peux garder un œil sur ton agenda et tes mails, et te préparer chaque matin ce qui a besoin de toi.
      </p>
      <ul className="mt-3 space-y-1.5 pl-[28px] text-[13px] text-muted">
        <li>Tes rendez-vous du jour, et ceux qui se chevauchent.</li>
        <li>Les mails qui te demandent quelque chose, triés sans faire travailler tes agents.</li>
        <li>Les feux verts et les questions qui t'attendent, ce que tes routines ont fait cette nuit.</li>
        <li>Ce que tes agents attendent ou ont promis de reprendre, pour que rien ne se perde.</li>
        {learns && <li>Ce qui revient dans tes conversations, que je retiens la nuit : tu le vois ici, et tu le retires d'un clic.</li>}
        <li>Une notification à 8 h, seulement s'il y a quelque chose.</li>
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2 pl-[28px]">
        <button onClick={onEnable} className="rounded-full bg-button px-4 py-2 text-[13px] font-medium text-button-text hover:opacity-90">
          Oui, fais-moi un brief
        </button>
        <button onClick={onConnect} className="rounded-full px-3 py-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-text">
          Connecter Gmail et Agenda
        </button>
      </div>
      <p className="mt-3 pl-[28px] text-[12px] text-faint">L'expéditeur, le sujet et le début de tes nouveaux mails passent par le modèle qui les trie. Rien ne part en ton nom.</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 section-label">{title}</h2>
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}

const LINE_ICONS: Record<BriefLine["kind"], typeof Mail> = {
  approval: ShieldCheck,
  question: HelpCircle,
  send: Send,
  routine: AlarmClock,
  wait: Hourglass,
  clash: CalendarClock,
  reconnect: AlertCircle,
};

function Line({ line, onOpen }: { line: BriefLine; onOpen: () => void }) {
  const Icon = LINE_ICONS[line.kind] ?? AlertCircle;
  const content = (
    <>
      <Icon size={16} className={`mt-0.5 shrink-0 ${line.kind === "reconnect" || line.kind === "routine" ? "text-danger" : "text-accent"}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{line.text}</span>
        {line.detail && <span className="mt-0.5 line-clamp-2 block text-[13px] text-muted">{line.detail}</span>}
      </span>
      {line.open && (
        <span className="flex shrink-0 items-center gap-0.5 self-center text-[12px] font-medium text-muted">
          <span className="phone:hidden">{line.kind === "reconnect" ? "Reconnecter" : line.kind === "question" ? "Répondre" : "Ouvrir"}</span>
          <ChevronRight size={14} />
        </span>
      )}
    </>
  );
  return line.open ? (
    <button onClick={onOpen} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover">
      {content}
    </button>
  ) : (
    <div className="flex items-start gap-3 px-4 py-3">{content}</div>
  );
}

const shortDay = (at: number) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(at);

/** « un mail de basikon.io · jusqu'au 30 nov. », ou « le 10 nov. » pour une date dite. */
function whenOf(w: BriefWait): string {
  if (w.from) return `un mail de ${w.from}${w.until ? ` · jusqu'au ${shortDay(w.until)}` : ""}`;
  return w.until ? `le ${shortDay(w.until)}` : "";
}

/** Une promesse d'agent restée sans attente, trouvée la nuit : « Le suivre » en fait une attente, dans sa conversation. */
function PromiseRow({ promise: p, onOpen, onError }: { promise: BriefWait; onOpen: () => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState<"follow" | "decline" | null>(null);
  const act = async (which: "follow" | "decline") => {
    setBusy(which);
    try {
      if (which === "follow") await window.orion.brief.follow(p.id);
      else await window.orion.brief.decline(p.id);
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  const when = whenOf(p);
  return (
    <div className="px-4 py-3">
      <p className="flex items-start gap-2">
        <Hourglass size={14} className="mt-[3px] shrink-0 text-accent" />
        <span className="text-[14px] font-medium">{p.what}</span>
      </p>
      <p className="mt-0.5 pl-[22px] text-[13px] text-muted">
        {p.agent} l'a promis{p.title ? ` dans « ${p.title} »` : ""} sans le noter{when ? ` · ${when}` : ""}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[22px]">
        <button onClick={() => void act("follow")} disabled={busy !== null} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
          {busy === "follow" ? "Un instant…" : "Le suivre"}
        </button>
        <button onClick={onOpen} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
          Voir la conversation
        </button>
        <button onClick={() => void act("decline")} disabled={busy !== null} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
          Non merci
        </button>
      </div>
    </div>
  );
}

/**
 * « Appris cette nuit » (ticket #11) : ce que le rêve de nuit a retenu dans la mémoire d'Orion, replié. « Retirer » un
 * fait appris, « Annuler » une correction : la mémoire change tout de suite, et aucun agent ne le remet.
 */
function NightFacts({ learned, onError, onOpenSettings }: { learned: BriefLearned[]; onError: (message: string) => void; onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  if (!learned.length) return null;
  const undo = async (id: string) => {
    setBusy(id);
    try {
      await window.orion.brief.undoLearned(id);
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 section-label">
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 hover:text-text">
          <ChevronDown size={13} className={`shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
          Appris cette nuit ({learned.length})
        </button>
      </h2>
      {open && (
        <>
          <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
            {learned.map((l) => (
              <div key={l.id} className="flex items-start gap-3 px-4 py-3">
                <Moon size={15} className="mt-0.5 shrink-0 text-faint" />
                <span className={`min-w-0 flex-1 text-[14px] ${l.undone ? "text-faint line-through" : ""}`}>
                  {l.kind === "corrected" ? `Corrigé : ${l.text}` : l.text}
                  {l.kind === "corrected" && l.before && <span className={`block text-[12px] ${l.undone ? "" : "text-muted"}`}>avant : {l.before}</span>}
                </span>
                {l.undone ? (
                  <span className="shrink-0 self-center px-2.5 text-[12px] text-faint">{l.kind === "corrected" ? "Annulé" : "Retiré"}</span>
                ) : (
                  <button
                    onClick={() => void undo(l.id)}
                    disabled={busy !== null}
                    className="shrink-0 self-center rounded-full px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50"
                  >
                    {busy === l.id ? "Un instant…" : l.kind === "corrected" ? "Annuler" : "Retirer"}
                  </button>
                )}
              </div>
            ))}
          </div>
          <p className="mt-2 px-1 text-[12px] text-faint">
            Chaque nuit, je relis tes conversations récentes et je retiens ce qui revient, dans ma mémoire.{" "}
            <button onClick={onOpenSettings} className="font-medium text-muted underline-offset-2 hover:text-text hover:underline">
              Régler
            </button>
          </p>
        </>
      )}
    </section>
  );
}

/**
 * « Cerveau : 3 pages mises à jour cette nuit » (ticket #25, phase 2) : les mails du jour ont rempli le cerveau. « Voir »
 * ouvre la page Cerveau, sur la page s'il n'y en a qu'une, sinon avec elles en tête. Jamais de notification.
 */
function BrainNight({ line }: { line: BrainNightLine }) {
  return (
    <section className="mt-6">
      <div className="flex items-start gap-3 rounded-2xl border border-border bg-surface px-4 py-3">
        <Brain size={16} className="mt-0.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium">{line.text}</span>
          <span className="mt-0.5 block truncate text-[12px] text-muted">{line.names} · d'après tes mails</span>
        </span>
        <button onClick={() => openBrainPage(line.ids)} className="flex shrink-0 items-center gap-0.5 self-center text-[12px] font-medium text-muted hover:text-text">
          Voir <ChevronRight size={14} />
        </button>
      </div>
    </section>
  );
}

/** Une promesse du cerveau qui arrive à échéance (ce que tu as promis, ou ce qu'on te doit) : « Fait » la sort du cerveau et d'ici. */
function DueRow({ due: d, onDone, onError }: { due: BriefDue; onDone: () => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const done = async () => {
    setBusy(true);
    try {
      await window.orion.brain.entry(d.pageId, d.id, "done");
      onDone();
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const now = todayIso();
  // Demain au calendrier, pas dans 24 h : la veille du passage à l'heure d'été, entre 23 h et minuit, + 24 h tombait le
  // surlendemain.
  const at = new Date();
  const tomorrow = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).toLocaleDateString("en-CA");
  const when = d.late ? `en retard, c'était le ${shortDate(d.date)}` : d.date === now ? "aujourd'hui" : d.date === tomorrow ? "demain" : `avant le ${shortDate(d.date)}`;
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <Hourglass size={16} className={`mt-0.5 shrink-0 ${d.late ? "text-danger" : "text-accent"}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{d.text}</span>
        <span className="mt-0.5 block text-[12px] text-muted">
          {d.page} · {d.kind === "promise" ? "tu l'as promis" : "on te le doit"} · <span className={d.late ? "text-danger" : ""}>{when}</span>
        </span>
      </span>
      <button onClick={() => void done()} disabled={busy} className="flex shrink-0 items-center gap-1 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
        <Check size={13} /> {busy ? "Un instant…" : "Fait"}
      </button>
    </div>
  );
}

/** Une attente ouverte : ce qu'un agent attend, ou reprendra à une date. La croix l'arrête, comme « Annuler » sous sa réponse. */
function OngoingRow({ wait: w, onOpen, onStopped, onError }: { wait: BriefWait; onOpen: () => void; onStopped: () => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    try {
      await window.orion.chat.cancelWait(w.id, w.conversationId);
      onStopped();
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const when = whenOf(w);
  return (
    <div className="flex items-start gap-1 pr-2 hover:bg-hover">
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-3 py-3 pl-4 text-left">
        <Hourglass size={16} className="mt-0.5 shrink-0 text-faint" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px]">{w.what}</span>
          <span className="mt-0.5 block truncate text-[12px] text-muted">{[w.agent, when, w.title && `« ${w.title} »`].filter(Boolean).join(" · ")}</span>
        </span>
      </button>
      <button
        onClick={() => void stop()}
        disabled={busy}
        className="touch-target mt-2 shrink-0 rounded-full p-1.5 text-faint hover:bg-surface hover:text-text disabled:opacity-40"
        aria-label="Ne plus attendre"
        title="Ne plus attendre"
      >
        <X size={14} />
      </button>
    </div>
  );
}

/**
 * Un rendez-vous de la journée. Dans moins de 4 heures, il a sa préparation (le serveur l'écrit, sans IA) : repliée
 * sous « Pour préparer », en texte simple.
 */
function Meeting({ meeting: m }: { meeting: BriefMeeting }) {
  const [open, setOpen] = useState(false);
  const now = Date.now();
  const current = m.start <= now && now < m.end && !m.allDay;
  const prep = m.prep?.filter((line) => typeof line === "string" && line) ?? [];
  return (
    <div className="flex items-start gap-3 px-4 py-3 phone:flex-wrap phone:gap-y-0.5">
      <span className={`w-[112px] shrink-0 text-[13px] whitespace-nowrap tabular-nums phone:w-full ${current ? "font-semibold text-accent" : "text-muted"}`}>
        {m.allDay ? "Toute la journée" : `${hourOf(m.start)} – ${hourOf(m.end)}`}
      </span>
      <div className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{m.title}</span>
        {(m.people || m.where) && <span className="mt-0.5 block truncate text-[12px] text-muted">{[m.people && `avec ${m.people}`, m.where].filter(Boolean).join(" · ")}</span>}
        {prep.length > 0 && (
          <>
            <button
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="-ml-1 mt-1 flex items-center gap-0.5 rounded-full px-1 py-0.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text"
            >
              <ChevronRight size={13} className={`transition-transform ${open ? "rotate-90" : ""}`} /> Pour préparer
            </button>
            {open && (
              <ul className="mt-1 space-y-1 border-l-2 border-border pl-3 text-[13px] leading-snug text-muted">
                {prep.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {m.join && (
        <a href={m.join} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[12px] font-medium hover:bg-hover">
          <Video size={13} /> Rejoindre
        </a>
      )}
    </div>
  );
}

/**
 * Un mail important : l'expéditeur, le sujet, pourquoi il compte. Avec un brouillon de réponse prêt (fonction
 * « brief-drafts », ticket #10), « Brouillon prêt », replié : le texte, que l'utilisateur peut modifier, puis « Répondre
 * avec ce brouillon » (une conversation avec Orion, et le feu vert avant que ça parte) ou « Jeter ».
 */
function MailRow({ mail: m, onReplied, onError }: { mail: BriefMail; onReplied: (conversationId: string) => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState<"reply" | "draft" | "discard" | "dismiss" | null>(null);
  const draft = typeof m.draft === "string" && m.draft.trim() ? m.draft : null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(draft ?? "");
  const edited = useRef(false);
  // Le brouillon arrive avec une fiche plus récente : il remplit le champ tant que l'utilisateur n'y a pas touché.
  useEffect(() => {
    if (draft && !edited.current) setText(draft);
  }, [draft]);
  const act = async (which: "reply" | "draft" | "discard" | "dismiss") => {
    setBusy(which);
    try {
      if (which === "reply") onReplied(await window.orion.brief.reply(m.id));
      else if (which === "draft") onReplied(await window.orion.brief.reply(m.id, text));
      else if (which === "discard") await window.orion.brief.discardDraft(m.id);
      else await window.orion.brief.dismiss(m.id);
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="px-4 py-3">
      <p className="flex items-baseline gap-1.5 phone:flex-wrap phone:gap-y-0">
        <Mail size={14} className="shrink-0 translate-y-0.5 text-faint" />
        <span className="shrink-0 text-[14px] font-medium">{m.from}</span>
        <span className="min-w-0 truncate text-[13px] text-muted phone:w-full phone:pl-[20px] phone:whitespace-normal">
          <span className="phone:hidden">· </span>
          {m.subject}
        </span>
      </p>
      <p className="mt-0.5 pl-[20px] text-[13px] text-muted">{m.why}</p>
      {draft && (
        <div className="pl-[20px]">
          <button
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="-ml-1 mt-1 flex items-center gap-1 rounded-full px-1 py-0.5 text-[12px] font-medium text-accent hover:bg-hover"
          >
            <ChevronRight size={13} className={`transition-transform ${open ? "rotate-90" : ""}`} />
            <Pencil size={12} /> Brouillon prêt
          </button>
          {open && (
            <div className="mt-1 border-l-2 border-border pl-3">
              <textarea
                value={text}
                onChange={(e) => {
                  edited.current = true;
                  setText(e.target.value);
                }}
                rows={Math.min(12, Math.max(4, text.split("\n").length + 1))}
                maxLength={5000}
                aria-label="Brouillon de réponse"
                className={fieldClass("mt-1 resize-y text-[13px] leading-relaxed")}
              />
              <p className="mt-1 text-[12px] text-faint">Préparé par Orion, rien n'est parti. Change ce que tu veux : l'envoi passera par ton feu vert.</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => void act("draft")}
                  disabled={busy !== null || !text.trim()}
                  className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50"
                >
                  {busy === "draft" ? "Un instant…" : "Répondre avec ce brouillon"}
                </button>
                <button onClick={() => void act("discard")} disabled={busy !== null} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
                  {busy === "discard" ? "Un instant…" : "Jeter"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[20px]">
        {!draft && (
          <button onClick={() => void act("reply")} disabled={busy !== null} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
            {busy === "reply" ? "Un instant…" : "Préparer une réponse"}
          </button>
        )}
        {m.link && (
          <a href={m.link} target="_blank" rel="noreferrer" className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
            Ouvrir dans Gmail
          </a>
        )}
        <button onClick={() => void act("dismiss")} disabled={busy !== null} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
          Ignorer
        </button>
      </div>
    </div>
  );
}
