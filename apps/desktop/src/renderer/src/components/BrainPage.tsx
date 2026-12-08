import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Brain, Building2, Check, ChevronRight, Download, FolderKanban, Hourglass, Loader2, Mail, Moon, Pencil, Search, StickyNote, Trash2, UserRound, X } from "lucide-react";
import type { BrainEntry, BrainEntryAction, BrainPage as Page, BrainType } from "@shared/types";
import { useAgents } from "../lib/agents";
import { BRAIN_TYPES as TYPES, mailLink, matches, pendingOf, shortDate, today, TYPE_LABELS, useBrain, useBrainMail } from "../lib/brain";
import { useOpenConversation } from "../lib/open";
import { BackButton } from "./BackButton";
import { ipcError } from "./Modal";

const orion = window.orion;

type Props = {
  /**
   * « Voir », sous une réponse : la page à ouvrir (`at` : un nouveau clic sur la même page la rouvre). `night` : depuis le
   * brief, les pages que la nuit a mises à jour avec les mails, montrées en tête de la liste.
   */
  focus?: { id?: string; night?: string[]; at: number } | null;
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
};

const ICONS: Record<BrainType, typeof UserRound> = { person: UserRound, company: Building2, project: FolderKanban, note: StickyNote };

/**
 * Page « Cerveau » (ticket #25) : ce que tes agents apprennent sur les gens, les entreprises et les projets de ta vie,
 * une page pour chacun, avec la date et la source de chaque ligne. Quatre onglets et une recherche ; une page montre ce
 * qui est en attente (avec « Fait ») et son historique (avec « Oublier » et « Annuler »). Seul le service écrit : chaque
 * geste passe par lui (main/brain.ts), et revient sur tes autres appareils par la synchro.
 */
export function BrainPage({ focus, onClose, onBack }: Props) {
  const { list, available, ready } = useBrain();
  const [tab, setTab] = useState<BrainType>("person");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Les pages que la nuit a mises à jour avec les mails (« Voir » dans le brief), en tête de la liste. */
  const [night, setNight] = useState<string[]>([]);
  const current = openId ? list.find((p) => p.id === openId) : undefined;

  // « Voir », sous une réponse : cette page, dans son onglet (une fois la liste lue). Depuis le brief : la liste, avec
  // les pages de la nuit en tête.
  useEffect(() => {
    if (!focus || !ready) return;
    if (focus.night) {
      setQuery("");
      setOpenId(null);
      setNight(focus.night);
      return;
    }
    const page = list.find((p) => p.id === focus.id);
    if (!page) return;
    setQuery("");
    setTab(page.type);
    setOpenId(page.id);
    // Seulement à chaque nouveau « Voir » (et quand la liste arrive), pas à chaque changement de la liste.
  }, [focus?.at, ready, list.length > 0]);
  const nightPages = night.flatMap((id) => list.filter((p) => p.id === id));

  // La page ouverte a été supprimée (ici ou sur un autre appareil) : retour à la liste.
  useEffect(() => {
    if (openId && !current) setOpenId(null);
  }, [openId, current]);

  const found = useMemo(() => list.filter((p) => matches(p, query)), [list, query]);
  const counts = useMemo(() => Object.fromEntries(TYPES.map((t) => [t, found.filter((p) => p.type === t).length])) as Record<BrainType, number>, [found]);
  const shown = found.filter((p) => p.type === tab);

  // Une recherche qui ne trouve rien dans cet onglet, mais ailleurs : on y va.
  useEffect(() => {
    if (query.trim() && counts[tab] === 0) {
      const other = TYPES.find((t) => counts[t] > 0);
      if (other) setTab(other);
    }
  }, [query, counts, tab]);

  const exportAll = async () => {
    setExporting(true);
    setError(null);
    try {
      const { saved } = await orion.brain.export();
      if (saved) setNotice(`Exported to Downloads: ${saved}`);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {(onBack || current) && <BackButton onClick={() => (current ? setOpenId(null) : onBack?.())} />}
        <h1 className="display text-[17px] font-semibold">Brain</h1>
        {available && list.length > 0 && !current && (
          <button
            onClick={() => void exportAll()}
            disabled={exporting}
            className="no-drag ml-auto flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-60"
            title="A Markdown folder, one page per file: what your brain knows belongs to you"
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            Export
          </button>
        )}
        {!onBack && (
          <button
            onClick={onClose}
            className={`touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text ${available && list.length > 0 && !current ? "" : "ml-auto"}`}
            aria-label="Close"
            title="Close (Esc)"
          >
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          {error && <p className="mt-3 px-1 text-[13px] text-danger">{error}</p>}
          {notice && <p className="mt-3 px-1 text-[13px] text-ok">{notice}</p>}
          {!ready ? null : !available ? (
            <p className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
              Your server doesn't have a brain yet. Its Orion service needs to be updated.
            </p>
          ) : current ? (
            <PageView key={current.id} page={current} onError={setError} />
          ) : (
            <>
              <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
                What your agents learn about the people, companies and projects in your life: one page for each, with the date and source of every line. They read it before answering you, and you can correct, forget or export everything.
              </p>
              <MailNights onError={setError} />
              {nightPages.length > 0 && !query.trim() && (
                <section className="mt-5">
                  <h2 className="mb-2 flex items-center gap-1.5 px-1 section-label">
                    <Moon size={12} /> Updated last night, with your emails
                  </h2>
                  <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
                    {nightPages.map((page) => (
                      <Row key={page.id} page={page} onOpen={() => (setNotice(null), setTab(page.type), setOpenId(page.id))} />
                    ))}
                  </div>
                </section>
              )}
              {list.length === 0 ? (
                <div className="mt-10 flex flex-col items-center px-6 text-center">
                  <Brain size={28} className="text-faint" />
                  <p className="mt-3 text-[14px] font-medium">Your brain is still empty</p>
                  <p className="mt-1 max-w-[420px] text-[13px] text-muted">
                    Tell Orion “Remember that Claire Martin runs the Pixel agency”: her page is created on its own, and all your agents will remember it.
                  </p>
                </div>
              ) : (
                <>
                  <div className="relative mt-5">
                    <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search the brain"
                      className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
                    />
                  </div>
                  <div className="no-scrollbar mt-3 flex gap-1 overflow-x-auto border-b border-border" role="tablist">
                    {TYPES.map((t) => (
                      <button
                        key={t}
                        role="tab"
                        aria-selected={tab === t}
                        onClick={() => setTab(t)}
                        className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium ${tab === t ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
                      >
                        {TYPE_LABELS[t].tab} <span className="tabular-nums text-faint">{counts[t]}</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
                    {shown.length === 0 ? (
                      <p className="px-4 py-6 text-center text-[13px] text-muted">{query.trim() ? "Nothing matches." : `No pages here yet.`}</p>
                    ) : (
                      shown.map((page) => <Row key={page.id} page={page} onOpen={() => (setNotice(null), setOpenId(page.id))} />)
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * « Remplir le cerveau avec tes mails » (ticket #25, phase 2), si le serveur sait le faire : coupé, la proposition (avec
 * le brief du matin, qui trie les mails, s'il ne l'est pas déjà) ; allumé, une ligne qui le dit, avec « Couper ».
 */
function MailNights({ onError }: { onError: (message: string | null) => void }) {
  const mail = useBrainMail();
  const [busy, setBusy] = useState(false);
  if (!mail.available) return null;
  const set = async (on: boolean) => {
    setBusy(true);
    onError(null);
    try {
      await mail.set(on, on && !mail.briefOn);
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  if (mail.on && mail.briefOn) {
    return (
      <p className="mt-2 flex items-start gap-1.5 px-1 text-[12px] text-faint">
        <Mail size={13} className="mt-px shrink-0" />
        <span>
          Every night, I also reread your emails of the day to fill it.{" "}
          <button onClick={() => void set(false)} disabled={busy} className="font-medium text-muted underline-offset-2 hover:text-text hover:underline disabled:opacity-50">
            Turn off
          </button>
        </span>
      </p>
    );
  }
  return (
    <div className="mt-5 rounded-2xl border border-border bg-surface p-4">
      <p className="flex items-start gap-2.5 text-[14px] leading-snug font-medium">
        <Mail size={17} className="mt-0.5 shrink-0 text-accent" />
        Fill the brain with your emails
      </p>
      <p className="mt-1.5 pl-[27px] text-[13px] leading-relaxed text-muted">
        Every night, I reread your important emails of the day and the ones you sent. I note on each person's page the appointments, amounts, deadlines and promises. Newsletters and notifications are left aside.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 pl-[27px]">
        <button onClick={() => void set(true)} disabled={busy} className="rounded-full bg-button px-3.5 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
          {busy ? "One moment…" : mail.briefOn ? "Turn on" : "Turn on, with the morning brief"}
        </button>
      </div>
      <p className="mt-2.5 pl-[27px] text-[12px] text-faint">
        {mail.briefOn ? "" : "The morning brief is what sorts your emails: it turns on too. "}The text of these emails goes through your agent, at night. You see in the morning what changed, and you forget a line with a click.
      </p>
    </div>
  );
}

/** Une page dans la liste : son nom, son résumé (ou sa dernière ligne), ce qui est en attente. */
function Row({ page, onOpen }: { page: Page; onOpen: () => void }) {
  const Icon = ICONS[page.type] ?? StickyNote;
  const pending = pendingOf(page);
  const late = pending.some((e) => e.date && e.date < today());
  const about = page.summary || page.entries.find((e) => !e.struckAt)?.text || "";
  return (
    <button onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-hover" aria-label={`Open ${page.title}`}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{page.title}</span>
        {about && <span className="block truncate text-[12px] text-muted">{about}</span>}
      </span>
      {pending.length > 0 && (
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${late ? "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger" : "bg-accent-soft text-accent"}`}>
          {pending.length} en attente
        </span>
      )}
      <ChevronRight size={15} className="shrink-0 text-faint" />
    </button>
  );
}

/** Une page : son nom, son résumé, ce qui est en attente, et son historique daté. */
function PageView({ page, onError }: { page: Page; onError: (message: string | null) => void }) {
  const agents = useAgents();
  const openConversation = useOpenConversation();
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(page.summary);
  const [busy, setBusy] = useState<string | null>(null);
  /** La dernière promesse marquée comme faite ici : « Annuler » la rouvre. */
  const [doneNow, setDoneNow] = useState<BrainEntry | null>(null);
  const Icon = ICONS[page.type] ?? StickyNote;
  const pending = pendingOf(page);
  const now = today();

  const act = async (key: string, task: () => Promise<unknown>) => {
    setBusy(key);
    onError(null);
    try {
      await task();
      return true;
    } catch (e) {
      onError(ipcError(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const entry = (e: BrainEntry, action: BrainEntryAction) => act(`${e.id}:${action}`, () => orion.brain.entry(page.id, e.id, action));
  const saveSummary = async () => {
    if (await act("summary", () => orion.brain.summary(page.id, summary))) setEditing(false);
  };
  const remove = async () => {
    if (!confirm(`Delete the page “${page.title}”? It disappears from the brain and from your devices, for good.`)) return;
    await act("remove", () => orion.brain.remove(page.id));
  };
  /** Qui l'a notée : l'agent tel qu'il s'appelle aujourd'hui, ou son nom d'alors. */
  const by = (e: BrainEntry) => (e.by.kind === "user" ? "you" : e.by.kind === "night" ? "overnight" : (e.by.agentId && agents.find((a) => a.id === e.by.agentId)?.name) || e.by.name || "an agent");

  return (
    <div className="mt-2">
      <div className="flex items-start gap-3 px-1">
        <span className="mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Icon size={20} />
        </span>
        <div className="min-w-0">
          <h2 className="display text-[20px] leading-tight font-semibold">{page.title}</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {TYPE_LABELS[page.type]?.one ?? "Note"}
            {page.aliases.length > 0 && ` · also: ${page.aliases.join(", ")}`}
          </p>
        </div>
      </div>

      <div className="mt-4 px-1">
        {editing ? (
          <>
            <textarea
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              rows={3}
              maxLength={400}
              autoFocus
              className="selectable w-full resize-none rounded-xl border border-border bg-surface px-3 py-2 text-[14px] outline-none focus:border-accent"
              placeholder="One or two sentences: who it is, what matters."
            />
            <div className="mt-2 flex gap-1.5">
              <button onClick={() => void saveSummary()} disabled={busy !== null} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
                {busy === "summary" ? "One moment…" : "Save"}
              </button>
              <button onClick={() => (setEditing(false), setSummary(page.summary))} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <p className={`text-[14px] leading-relaxed ${page.summary ? "" : "text-faint"}`}>{page.summary || "No summary yet."}</p>
            <button onClick={() => (setSummary(page.summary), setEditing(true))} className="mt-1.5 flex items-center gap-1 text-[12px] font-medium text-muted hover:text-text">
              <Pencil size={12} /> Edit the summary
            </button>
          </>
        )}
      </div>

      {doneNow && (
        <p className="mt-4 flex items-center gap-2 px-1 text-[13px] text-ok">
          <Check size={14} /> “{doneNow.text}”: done.
          <button
            onClick={() => void entry(doneNow, "undone").then((ok) => ok && setDoneNow(null))}
            className="font-medium text-muted underline-offset-2 hover:text-text hover:underline"
          >
            Undo
          </button>
        </p>
      )}

      {pending.length > 0 && (
        <Section title="Pending">
          {pending.map((e) => {
            const late = Boolean(e.date && e.date < now);
            return (
              <div key={e.id} className="flex items-start gap-3 px-4 py-3">
                <Hourglass size={15} className={`mt-0.5 shrink-0 ${late ? "text-danger" : "text-accent"}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-medium">{e.text}</span>
                  <span className="mt-0.5 block text-[12px] text-muted">
                    {e.kind === "promise" ? "You promised" : "You're owed"}
                    {e.date && <span className={late ? "text-danger" : ""}>{` · ${late ? "late, it was due" : "before"} ${shortDate(e.date)}`}</span>}
                  </span>
                </span>
                <button
                  onClick={() => void entry(e, "done").then((ok) => ok && setDoneNow(e))}
                  disabled={busy !== null}
                  className="flex shrink-0 items-center gap-1 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50"
                >
                  <Check size={13} /> {busy === `${e.id}:done` ? "One moment…" : "Done"}
                </button>
              </div>
            );
          })}
        </Section>
      )}

      <Section title="History">
        {page.entries.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-muted">No lines yet.</p>
        ) : (
          page.entries.map((e) => (
            <HistoryLine
              key={e.id}
              entry={e}
              by={by(e)}
              busy={busy !== null}
              onStrike={() => void entry(e, "strike")}
              onRestore={() => void entry(e, "restore")}
              onReopen={() => void entry(e, "undone")}
              onOpenSource={e.source.kind === "conversation" && e.source.ref && openConversation ? () => openConversation(e.source.ref!) : undefined}
            />
          ))
        )}
      </Section>

      <div className="mt-8 flex justify-center">
        <button onClick={() => void remove()} disabled={busy !== null} className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-danger hover:bg-hover disabled:opacity-50">
          <Trash2 size={14} /> Delete the page
        </button>
      </div>
    </div>
  );
}

const KIND_PREFIX: Record<BrainEntry["kind"], string> = { fact: "", promise: "You promised: ", owed: "You're owed: ", exchange: "" };

/**
 * Une ligne de l'historique : sa date, ce qu'elle dit, d'où elle vient et qui l'a notée ; « Oublier », ou barrée avec
 * « Annuler ». Une ligne tirée d'un mail la nuit le montre (son mail, qu'un clic ouvre dans Gmail, « notée la nuit ») ; une
 * promesse tenue a « Rouvrir ».
 */
function HistoryLine({
  entry: e,
  by,
  busy,
  onStrike,
  onRestore,
  onReopen,
  onOpenSource,
}: {
  entry: BrainEntry;
  by: string;
  busy: boolean;
  onStrike: () => void;
  onRestore: () => void;
  onReopen: () => void;
  onOpenSource?: () => void;
}) {
  const struck = Boolean(e.struckAt);
  const corrected = struck && e.struckBy === "agent";
  const reopenable = (e.kind === "promise" || e.kind === "owed") && Boolean(e.done) && !struck;
  // La date d'une promesse est son échéance : la ligne, elle, date du jour où elle a été notée.
  const when = e.kind === "promise" || e.kind === "owed" || !e.date ? new Date(e.createdAt).toLocaleDateString("en-US", { day: "numeric", month: "short" }) : shortDate(e.date);
  const mail = e.source.kind === "mail" ? mailLink(e.source.ref) : undefined;
  const source = mail ? (
    <a href={mail} target="_blank" rel="noreferrer" className="inline-flex items-baseline gap-1 underline-offset-2 hover:text-text hover:underline" title="Open the email in Gmail">
      <Mail size={11} className="shrink-0 self-center" />
      {e.source.label}
    </a>
  ) : e.source.kind === "mail" ? (
    <span className="inline-flex items-baseline gap-1">
      <Mail size={11} className="shrink-0 self-center" />
      {e.source.label}
    </span>
  ) : e.source.kind === "web" && e.source.ref?.startsWith("https://") ? (
    <a href={e.source.ref} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-text hover:underline">
      {e.source.label}
    </a>
  ) : onOpenSource ? (
    <button onClick={onOpenSource} className="text-left underline-offset-2 hover:text-text hover:underline">
      {e.source.label}
    </button>
  ) : (
    <span>{e.source.label}</span>
  );
  return (
    <div className="flex items-start gap-3 px-4 py-3 phone:flex-wrap phone:gap-y-0.5">
      <span className="w-[58px] shrink-0 pt-px text-[12px] text-muted tabular-nums phone:w-full">{when}</span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[14px] ${struck ? "text-faint line-through" : ""}`}>
          {KIND_PREFIX[e.kind]}
          {e.text}
        </span>
        <span className="mt-0.5 block text-[12px] text-muted">
          {(e.kind === "promise" || e.kind === "owed") &&
            (e.done
              ? `Done on ${new Date(e.done).toLocaleDateString("en-US", { day: "numeric", month: "short" })}${e.doneSource ? `, according to ${e.doneSource.label}` : ""} · `
              : e.date
                ? `Due: ${shortDate(e.date)} · `
                : "")}
          {source} · {e.by.kind === "night" ? "noted overnight" : `noted by ${by}`}
          {corrected && " · corrected"}
        </span>
      </span>
      {!corrected && (
        <span className="flex shrink-0 items-center">
          {reopenable && (
            <button
              onClick={onReopen}
              disabled={busy}
              className="rounded-full px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50"
              title="It's not done: it goes back to “Pending”"
            >
              Reopen
            </button>
          )}
          <button
            onClick={struck ? onRestore : onStrike}
            disabled={busy}
            className="rounded-full px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50"
            title={struck ? "Give it back to the brain" : "Your agents won't see it anymore"}
          >
            {struck ? "Undo" : "Forget"}
          </button>
        </span>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2 px-1 section-label">{title}</h3>
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}
