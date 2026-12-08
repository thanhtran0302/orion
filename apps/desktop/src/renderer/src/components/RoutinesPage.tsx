import { AlarmClock, AlertCircle, CalendarDays, Check, List, Pause, Plus, Sparkles, X, Zap } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Preferences, Routine, RoutineIdea } from "@shared/types";
import { WEEK, hourText, runsBetween, scheduleText, whenText } from "@shared/schedule";
import { useAgent } from "../lib/agents";
import { usePhoneLayout } from "../lib/platform";
import { needsLook, useRoutines } from "../lib/routines";
import { AgentAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { ipcError, Modal } from "./Modal";

type Props = {
  onClose: () => void;
  /** iPhone : retour à la liste. */
  onBack?: () => void;
};

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const city = (zone: string | null | undefined) => zone?.split("/").pop()?.replace(/_/g, " ") ?? "";

/**
 * La page Routines : ce que les agents font tout seuls, à heure fixe. À regarder (le dernier passage a échoué, ou des
 * passages ont été manqués), Actives (par prochain passage), En pause, Terminées (les rappels uniques de la semaine),
 * Autres tâches (créées ailleurs, reliées à aucune conversation). Une vue « Semaine » montre chaque passage à son heure.
 * Les routines qui partent quand quelque chose arrive (ticket 49) sont dans les mêmes groupes, sans heure : la semaine
 * ne les montre pas.
 */
export function RoutinesPage({ onClose, onBack }: Props) {
  const { list, ideas, edit, create, sources } = useRoutines();
  const events = Boolean(sources && (sources.mail || sources.message || sources.hook)) || list.some((r) => r.trigger);
  const [view, setView] = useState<"list" | "week">("list");
  const look = list.filter(needsLook);
  const others = list.filter((r) => !r.conversationId && r.state !== "completed" && !needsLook(r));
  const active = list.filter((r) => r.conversationId && r.state === "scheduled" && !needsLook(r));
  const paused = list.filter((r) => r.conversationId && r.state === "paused" && !needsLook(r));
  const done = list.filter((r) => r.state === "completed").sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0));

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Routines</h1>
        <div className="no-drag ml-auto flex items-center gap-1">
          <div className="flex rounded-full bg-field p-0.5" role="tablist" aria-label="Affichage">
            {(
              [
                ["list", "Liste", List],
                ["week", "Semaine", CalendarDays],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                role="tab"
                aria-selected={view === value}
                onClick={() => setView(value)}
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium ${view === value ? "bg-surface text-text shadow-soft" : "text-muted hover:text-text"}`}
              >
                <Icon size={13} /> <span className="phone:hidden">{label}</span>
              </button>
            ))}
          </div>
          <button onClick={() => create()} className="flex items-center gap-1 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90" title="Nouvelle routine">
            <Plus size={14} /> <span className="phone:hidden">Nouvelle</span>
          </button>
          {!onBack && (
            <button onClick={onClose} className="touch-target rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Fermer" title="Fermer (Échap)">
              <X size={18} />
            </button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`mx-auto w-full px-6 pb-12 phone:px-4 ${view === "week" ? "max-w-[1100px]" : "max-w-[680px]"}`}>
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            Ce que tes agents font tout seuls, {events ? "à heure fixe ou quand quelque chose arrive" : "à heure fixe"}. Ils t'écrivent dans la conversation où tu le leur as demandé, avec une notification.
          </p>
          <TravelBanner routines={list} />
          {view === "list" && <Ideas ideas={ideas} onOpen={edit} />}

          {list.length === 0 ? (
            <div className="mt-10 flex flex-col items-center px-6 text-center">
              <AlarmClock size={28} className="text-faint" />
              <p className="mt-3 text-[14px] font-medium">Aucune routine pour l'instant</p>
              <p className="mt-1 max-w-sm text-[13px] text-muted">Demande à un agent : « Chaque matin à 8 h, résume mes mails. » Ou crée-la toi-même.</p>
              <button onClick={() => create()} className="mt-4 flex items-center gap-1.5 rounded-full bg-button px-4 py-2 text-[13px] font-medium text-button-text">
                <Plus size={14} /> Nouvelle routine
              </button>
            </div>
          ) : view === "week" ? (
            <Week routines={list.filter((r) => r.state === "scheduled" && !r.trigger)} onOpen={edit} />
          ) : (
            <>
              <Group title="À regarder" routines={look} onOpen={edit} />
              <Group title="Actives" routines={active} onOpen={edit} />
              <Group title="En pause" routines={paused} onOpen={edit} />
              <Group title="Terminées" routines={done} onOpen={edit} />
              <Group title="Autres tâches" hint="Créées ailleurs (une messagerie) : leur résultat n'arrive pas dans Orion." routines={others} onOpen={edit} />
            </>
          )}
        </div>
      </div>
    </main>
  );
}

// ---------------------------------------------------------------- Les idées du rêve de nuit

/**
 * Ce que l'agent propose de faire tout seul, d'après ce que tu lui demandes souvent (apps/sync/src/ideas.ts) : « Oui »
 * crée la routine, « Non merci » l'écarte pour de bon. Une idée acceptée laisse une ligne « C'est programmé ».
 */
export function Ideas({ ideas, onOpen }: { ideas: RoutineIdea[]; onOpen: (key: string) => void }) {
  const [accepted, setAccepted] = useState<{ name: string; key?: string }[]>([]);
  if (ideas.length === 0 && accepted.length === 0) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 section-label">Idées</h2>
      <div className="space-y-2">
        {accepted.map((a) => (
          <p key={a.name} className="flex items-center gap-2 rounded-2xl border border-border px-4 py-3 text-[13px] text-muted">
            <Check size={15} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1">C'est programmé : {a.name}.</span>
            {a.key && (
              <button onClick={() => onOpen(a.key!)} className="shrink-0 text-[12px] font-medium text-muted hover:text-text">
                Voir
              </button>
            )}
          </p>
        ))}
        {ideas.map((idea) => (
          <IdeaCard key={idea.id} idea={idea} onAccepted={(routine) => setAccepted((list) => [...list, { name: idea.name, key: routine?.key }])} />
        ))}
      </div>
    </section>
  );
}

function IdeaCard({ idea, onAccepted }: { idea: RoutineIdea; onAccepted: (routine: Routine | null) => void }) {
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const when = scheduleText(idea.schedule, null);
  const act = async (which: "accept" | "decline") => {
    setBusy(which);
    setError(null);
    try {
      if (which === "accept") onAccepted(await window.orion.routines.acceptIdea(idea.id));
      else await window.orion.routines.declineIdea(idea.id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-2xl border border-border bg-surface px-4 py-3">
      <p className="flex items-start gap-2 text-[14px] leading-snug">
        <Sparkles size={15} className="mt-0.5 shrink-0 text-accent" />
        <span>{idea.why}</span>
      </p>
      <p className="mt-1 pl-[23px] text-[12px] text-muted">
        {idea.name} · {when}
        {idea.agentName ? ` · avec ${idea.agentName}` : ""}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-[23px]">
        <button onClick={() => void act("accept")} disabled={busy !== null} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
          {busy === "accept" ? "Un instant…" : `Oui, ${when.charAt(0).toLowerCase()}${when.slice(1)}`}
        </button>
        <button onClick={() => void act("decline")} disabled={busy !== null} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
          Non merci
        </button>
        <span className="ml-auto text-[11px] text-faint">
          Vu dans {idea.seen.messages} messages, sur {idea.seen.days} jours
        </span>
      </div>
      {error && <p className="mt-1.5 pl-[23px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function Group({ title, hint, routines, onOpen }: { title: string; hint?: string; routines: Routine[]; onOpen: (key: string) => void }) {
  if (routines.length === 0) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 section-label">{title}</h2>
      {hint && <p className="-mt-1 mb-2 px-1 text-[12px] text-faint">{hint}</p>}
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
        {routines.map((r) => (
          <Row key={r.key} routine={r} onOpen={() => onOpen(r.key)} />
        ))}
      </div>
    </section>
  );
}

/** Une ligne : l'agent, le nom, l'horaire en mots, et l'état. */
function Row({ routine: r, onOpen }: { routine: Routine; onOpen: () => void }) {
  const agent = useAgent(r.agentId);
  const status = statusOf(r);
  // Sur iPhone, l'état passe sous l'horaire : à droite, il ne laisserait que quelques lettres du nom.
  const phone = usePhoneLayout();
  const badge = status.text && (
    <span className={`flex shrink-0 items-center gap-1 text-[12px] ${status.tone} ${phone ? "mt-0.5" : "text-right"}`}>
      {status.icon}
      {status.text}
    </span>
  );
  return (
    <button onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
      {agent ? <AgentAvatar agent={agent} size={34} /> : <span className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-field text-muted">{r.trigger ? <Zap size={16} /> : <AlarmClock size={16} />}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{r.name}</span>
        <span className="block truncate text-[12px] text-muted">
          {r.trigger ? r.trigger.text : scheduleText(r.schedule, r.timeZone)}
          {r.reminder !== undefined ? " · rappel" : ""}
        </span>
        {phone && badge}
      </span>
      {!phone && badge}
    </button>
  );
}

function statusOf(r: Routine): { text: string; tone: string; icon?: ReactNode } {
  if (r.trigger) return triggerStatus(r);
  if (r.missed?.count) return { text: `manqué ×${r.missed.count}`, tone: "text-warn-text", icon: <AlertCircle size={13} /> };
  if (r.lastOutcome === "failed" && r.state !== "completed") return { text: "n'a pas abouti", tone: "text-danger", icon: <AlertCircle size={13} /> };
  if (r.state === "paused") return { text: "En pause", tone: "text-muted", icon: <Pause size={12} /> };
  if (r.state === "completed") return { text: r.lastRunAt ? `Fait ${whenText(r.lastRunAt, r.timeZone)}` : "Terminée", tone: "text-faint" };
  if (r.nextRunAt) return { text: `Prochain : ${whenText(r.nextRunAt, r.timeZone)}`, tone: "text-muted" };
  return { text: "", tone: "text-muted" };
}

/** L'état d'une routine sur événement : en pause (toute seule ?), le Mac qui n'écoute plus, l'échec, les passages du jour. */
function triggerStatus(r: Routine): { text: string; tone: string; icon?: ReactNode } {
  const t = r.trigger!;
  if (t.pausedReason === "loop") return { text: "En pause : partie 10 fois en 10 minutes", tone: "text-warn-text", icon: <AlertCircle size={13} /> };
  if (r.state === "paused") return { text: "En pause", tone: "text-muted", icon: <Pause size={12} /> };
  if (t.kind === "message" && t.silentSince) return { text: "Mac éteint : n'écoute pas", tone: "text-warn-text", icon: <AlertCircle size={13} /> };
  if (r.lastOutcome === "failed") return { text: "n'a pas abouti", tone: "text-danger", icon: <AlertCircle size={13} /> };
  if (t.firedToday > 0) return { text: `${t.firedToday} passage${t.firedToday > 1 ? "s" : ""} aujourd'hui`, tone: "text-muted", icon: <Check size={13} /> };
  return { text: "À l'écoute", tone: "text-muted", icon: <Zap size={12} /> };
}

// ---------------------------------------------------------------- La semaine

const NAMES = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];

/**
 * Minuit du jour de `at`, plus `days` jours, dans le fuseau de l'appareil. Au calendrier, pas par pas de 24 h : un
 * changement d'heure aurait décalé toute la semaine d'une heure (lundi 25 au lieu de lundi 26 octobre).
 */
function dayStart(at: number, days = 0): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/** Le lundi 00:00 de la semaine en cours, dans le fuseau de l'appareil. */
function mondayOf(now: number): number {
  return dayStart(now, -((new Date(now).getDay() + 6) % 7));
}

/** La semaine : chaque passage à son heure. Une routine fréquente devient une bande « toutes les 15 min ». */
function Week({ routines, onOpen }: { routines: Routine[]; onOpen: (key: string) => void }) {
  const [offset, setOffset] = useState(0);
  const start = dayStart(mondayOf(Date.now()), offset * 7);
  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const from = dayStart(start, i);
        const to = dayStart(start, i + 1);
        const items: { key: string; at: number; label: string; routine: Routine; band?: string }[] = [];
        for (const r of routines) {
          const runs = runsBetween(r.schedule, r.timeZone, from, to, r.nextRunAt, 100);
          if (runs.length > 12) items.push({ key: `${r.key}-band`, at: runs[0], label: r.name, routine: r, band: scheduleText(r.schedule, r.timeZone) });
          else for (const at of runs) items.push({ key: `${r.key}-${at}`, at, label: r.name, routine: r });
        }
        return { from, items: items.sort((a, b) => (a.band ? -1 : b.band ? 1 : a.at - b.at)) };
      }),
    [routines, start],
  );
  const today = dayStart(Date.now());
  const range = `${new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(start)} – ${new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(dayStart(start, 6))}`;
  return (
    <section className="mt-6">
      <div className="mb-3 flex items-center gap-2 px-1">
        <button onClick={() => setOffset((o) => o - 1)} className="rounded-full px-2 py-1 text-[13px] text-muted hover:bg-hover hover:text-text" aria-label="Semaine d'avant">
          ‹
        </button>
        <span className="text-[13px] font-medium">{offset === 0 ? "Cette semaine" : range}</span>
        <button onClick={() => setOffset((o) => o + 1)} className="rounded-full px-2 py-1 text-[13px] text-muted hover:bg-hover hover:text-text" aria-label="Semaine d'après">
          ›
        </button>
        {offset !== 0 && (
          <button onClick={() => setOffset(0)} className="ml-1 text-[12px] font-medium text-accent">
            Aujourd'hui
          </button>
        )}
      </div>
      <div className="grid grid-cols-7 gap-2 phone:grid-cols-1">
        {days.map(({ from, items }, i) => (
          <div key={from} className={`min-h-[140px] rounded-2xl border p-2 phone:min-h-0 ${from === today ? "border-accent/50 bg-accent-soft/40" : "border-border bg-surface"}`}>
            <p className={`mb-1.5 px-1 text-[12px] font-semibold ${from === today ? "text-accent" : "text-muted"}`}>
              {NAMES[WEEK[i]]} {new Date(from).getDate()}
            </p>
            {items.length === 0 ? (
              <p className="px-1 text-[11px] text-faint phone:hidden">—</p>
            ) : (
              <ul className="space-y-1">
                {items.map((item) => (
                  <li key={item.key}>
                    <button
                      onClick={() => onOpen(item.routine.key)}
                      className={`w-full rounded-lg px-1.5 py-1 text-left text-[11px] leading-tight hover:bg-hover ${item.band ? "bg-field" : ""}`}
                      title={`${item.label} · ${scheduleText(item.routine.schedule, item.routine.timeZone)}`}
                    >
                      <span className="font-semibold tabular-nums">{item.band ? item.band : clock(item.at)}</span> <span className="text-muted">{item.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function clock(at: number): string {
  const d = new Date(at);
  return hourText(d.getHours(), d.getMinutes());
}

// ---------------------------------------------------------------- Le voyage

/**
 * L'appareil n'est pas dans le fuseau de l'utilisateur (un voyage) et des routines sont à heure fixe : garder leur
 * heure (celle de chez lui), ou passer à l'heure d'ici (le service change le fuseau de Hermes, les heures murales
 * restent). Le même bandeau sert de question à l'ouverture (`TravelPrompt`).
 */
export function useTravel(routines: Routine[]): { show: boolean; home: string; here: string; fixed: number; keep: () => void; move: () => void } {
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  useEffect(() => {
    void window.orion.preferences.get().then(setPrefs);
  }, []);
  const here = deviceZone();
  const home = prefs?.timeZone ?? here;
  const fixed = routines.filter((r) => r.state === "scheduled" && r.schedule?.kind === "cron").length;
  const pair = `${home}>${here}`;
  const update = async (patch: Partial<Preferences>) => setPrefs(await window.orion.preferences.set(patch));
  return {
    show: Boolean(prefs) && home !== here && fixed > 0,
    home,
    here,
    fixed,
    keep: () => void update({ zoneAsked: [...(prefs?.zoneAsked ?? []), pair] }),
    move: () => void update({ timeZone: here }),
  };
}

function TravelBanner({ routines }: { routines: Routine[] }) {
  const travel = useTravel(routines);
  if (!travel.show) return null;
  return (
    <div className="mt-4 rounded-2xl border border-border bg-surface p-4 text-[13px]">
      <p>
        Tu es à l'heure de {city(travel.here)}. Tes {travel.fixed > 1 ? `${travel.fixed} routines restent` : "routines restent"} à l'heure de {city(travel.home)}.
      </p>
      <div className="mt-3 flex gap-2">
        <button onClick={travel.move} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text">
          Passer à l'heure de {city(travel.here)}
        </button>
      </div>
    </div>
  );
}

/** À l'ouverture d'Orion, une fois par voyage : garder l'heure de chez soi, ou passer à l'heure d'ici. */
export function TravelPrompt({ routines }: { routines: Routine[] }) {
  const travel = useTravel(routines);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    void window.orion.preferences.get().then(setPrefs);
  }, []);
  if (closed || !travel.show || !prefs || (prefs.zoneAsked ?? []).includes(`${travel.home}>${travel.here}`)) return null;
  const next = routines.filter((r) => r.state === "scheduled" && r.schedule?.kind === "cron" && r.nextRunAt).sort((a, b) => Number(!a.conversationId) - Number(!b.conversationId) || a.nextRunAt! - b.nextRunAt!)[0];
  const done = (action: () => void) => () => {
    action();
    setClosed(true);
  };
  return (
    <Modal title={`Tu es à l'heure de ${city(travel.here)}`} onClose={done(travel.keep)}>
      <p className="mt-2 text-[14px] text-muted">
        Tes {travel.fixed > 1 ? `${travel.fixed} routines restent` : "routines restent"} à l'heure de {city(travel.home)}
        {next ? ` : « ${next.name} » passera ${whenText(next.nextRunAt!, travel.here)} chez toi.` : "."}
      </p>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button onClick={done(travel.keep)} className="rounded-full bg-field px-4 py-2 text-[13px] font-medium hover:bg-hover">
          Garder l'heure de {city(travel.home)}
        </button>
        <button onClick={done(travel.move)} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
          Passer à l'heure d'ici
        </button>
      </div>
    </Modal>
  );
}

