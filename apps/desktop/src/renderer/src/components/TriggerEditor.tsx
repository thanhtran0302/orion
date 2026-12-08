import { Check, Copy, Eye, Mail, MessageCircle, RefreshCw, Webhook } from "lucide-react";
import { useEffect, useState } from "react";
import type { ConnectedApp, Routine, RoutineContact, RoutineSources, RoutineTrigger, RoutineTriggerInput } from "@shared/types";
import { whenText } from "@shared/schedule";
import { isHandle } from "@shared/triggers";
import { copy } from "../lib/copy";
import { isIOS } from "../lib/platform";
import { ipcError, inputClass } from "./Modal";

/**
 * « Quand quelque chose arrive » dans la fiche d'une routine (ticket 49) : un mail (la boîte, l'expéditeur, des mots du
 * sujet, ce dont il parle), un message sur le Mac (le contact, des mots), ou l'appel d'un autre service (son adresse,
 * montrée à la demande). Puis « Au plus N passages par heure ». Seulement les sources que le serveur sait écouter.
 */

/** Ce que la fiche règle, en champs de formulaire. */
export type TriggerDraft = {
  kind: "mail" | "message" | "hook";
  account: string;
  from: string;
  subject: string;
  about: string;
  /** Les mots du mail qu'un agent a donnés (pas de champ à eux : gardés tels quels). */
  words: string[];
  contact: RoutineContact | null;
  anyone: boolean;
  contains: string;
  label: string;
  perHour: number;
};

const list = (text: string) =>
  text
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);

/** La fiche d'une routine sur événement (ou les valeurs d'une nouvelle), en champs. */
export function draftOf(trigger: RoutineTrigger | undefined, sources: RoutineSources | null): TriggerDraft {
  const first = sources?.mail ? "mail" : sources?.message ? "message" : "hook";
  const kind = trigger && trigger.kind !== "app" ? trigger.kind : first;
  const from = trigger?.message?.from;
  return {
    kind,
    account: trigger?.mail?.account ?? "",
    from: trigger?.mail?.from ?? "",
    subject: (trigger?.mail?.subject ?? []).join(", "),
    about: trigger?.mail?.about ?? "",
    words: trigger?.mail?.words ?? [],
    contact: from ? { name: from.name, handles: from.handles } : null,
    anyone: Boolean(trigger?.message && !from),
    contains: (trigger?.message?.words ?? []).join(", "),
    label: trigger?.hook?.label ?? "",
    perHour: trigger?.perHour ?? 4,
  };
}

/** Ce que le service reçoit (`trigger`). */
export function inputOf(d: TriggerDraft): RoutineTriggerInput {
  if (d.kind === "mail") {
    return { kind: "mail", mail: { ...(d.account ? { account: d.account } : {}), ...(d.from.trim() ? { from: d.from.trim() } : {}), subject: list(d.subject), words: d.words, ...(d.about.trim() ? { about: d.about.trim() } : {}) } };
  }
  if (d.kind === "message") return { kind: "message", message: { ...(!d.anyone && d.contact ? { from: d.contact } : {}), words: list(d.contains) } };
  return { kind: "hook", hook: { ...(d.label.trim() ? { label: d.label.trim() } : {}) } };
}

/** Ce qui manque pour enregistrer, en une phrase ; null si rien. */
export function draftProblem(d: TriggerDraft): string | null {
  if (d.kind === "mail" && !d.from.trim() && list(d.subject).length === 0 && d.words.length === 0) return "Say who the email comes from, or which words it contains.";
  if (d.kind === "message" && (d.anyone || !d.contact) && list(d.contains).length === 0) return d.anyone ? "Say which words the message contains." : "Choose who's writing, or which words the message contains.";
  if (d.kind === "message" && !d.anyone && d.contact && d.contact.handles.length === 0) return "Choose the contact: their number or iMessage address.";
  if (!Number.isInteger(d.perHour) || d.perHour < 1 || d.perHour > 12) return "From 1 to 12 runs per hour.";
  return null;
}

const SOURCES: { kind: TriggerDraft["kind"]; label: string; Icon: typeof Mail }[] = [
  { kind: "mail", label: "When an email arrives…", Icon: Mail },
  { kind: "message", label: "When a message arrives…", Icon: MessageCircle },
  { kind: "hook", label: "When a service calls it", Icon: Webhook },
];

const field = "rounded-xl border border-transparent bg-field px-3 py-2 text-[14px] outline-none focus:border-accent focus:bg-surface";
const row = "mt-2 grid grid-cols-[132px_1fr] items-center gap-2 phone:grid-cols-1 phone:gap-1";
const label = "text-[13px] text-muted";

export function TriggerEditor({ value, onChange, routine, sources }: { value: TriggerDraft; onChange: (next: TriggerDraft) => void; routine?: Routine; sources: RoutineSources }) {
  const set = (patch: Partial<TriggerDraft>) => onChange({ ...value, ...patch });
  // Le nombre de passages tel qu'on le tape, jusqu'à ce qu'on quitte le champ : vidé pour écrire « 6 », il redevenait
  // « 1 » sous les doigts, et l'on obtenait 16, ramené à 12. La fiche, elle, reçoit toujours un nombre de 1 à 12.
  const [typedPerHour, setTypedPerHour] = useState<string | null>(null);
  // Une routine existante garde sa source même si le serveur ne la propose plus : elle reste lisible.
  const offered = SOURCES.filter((s) => sources[s.kind] || routine?.trigger?.kind === s.kind);
  return (
    <div className="mt-2.5 space-y-2.5">
      <div className="flex flex-col gap-1" role="radiogroup" aria-label="What starts the routine">
        {offered.map(({ kind, label: text, Icon }) => (
          <button
            key={kind}
            role="radio"
            aria-checked={value.kind === kind}
            onClick={() => set({ kind })}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-left text-[14px] ${value.kind === kind ? "bg-accent-soft font-medium text-text" : "bg-field text-muted hover:text-text"}`}
          >
            <Icon size={15} className={value.kind === kind ? "text-accent" : ""} /> {text}
          </button>
        ))}
      </div>
      {value.kind === "mail" && <MailEditor value={value} set={set} />}
      {value.kind === "message" && <MessageEditor value={value} set={set} routine={routine} sources={sources} />}
      {value.kind === "hook" && <HookEditor value={value} set={set} routine={routine} />}
      <p className="text-[13px] leading-8 text-muted">
        At most{" "}
        <input
          type="number"
          min={1}
          max={12}
          value={typedPerHour ?? value.perHour}
          onChange={(e) => {
            setTypedPerHour(e.target.value);
            set({ perHour: Math.min(12, Math.max(1, Math.round(Number(e.target.value) || 1))) });
          }}
          onBlur={() => setTypedPerHour(null)}
          className="inline-block h-8 w-14 rounded-lg border border-transparent bg-field px-2 align-middle text-[14px] text-text outline-none focus:border-accent focus:bg-surface"
          aria-label="Runs per hour"
        />{" "}
        runs per hour. Beyond that, the next ones go together the following hour.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- Un mail

function MailEditor({ value, set }: { value: TriggerDraft; set: (patch: Partial<TriggerDraft>) => void }) {
  const [boxes, setBoxes] = useState<ConnectedApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    void window.orion.apps.accounts().then(
      (accounts) => setBoxes(accounts.filter((a) => a.toolkit === "gmail" && a.status === "active")),
      () => setBoxes([]),
    );
  useEffect(load, []);
  const connect = async () => {
    setError(null);
    try {
      await window.orion.apps.connect("gmail");
      setTimeout(load, 5000);
    } catch (e) {
      setError(ipcError(e));
    }
  };
  if (boxes && boxes.length === 0) {
    return (
      <div className="rounded-xl bg-field px-3 py-2.5 text-[13px]">
        <p className="text-muted">Connect Gmail so an email can start a routine.</p>
        <button onClick={() => void connect()} className="mt-2 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text">
          Connect Gmail
        </button>
        {error && <p className="mt-1.5 text-danger">{error}</p>}
      </div>
    );
  }
  return (
    <div>
      <div className={row}>
        <span className={label}>In</span>
        <select value={value.account} onChange={(e) => set({ account: e.target.value })} className={field} aria-label="The mailbox">
          <option value="">All your mailboxes</option>
          {(boxes ?? []).map((b) => (
            <option key={b.id} value={b.alias ?? b.id}>
              {b.alias && b.identity && b.alias !== b.identity ? `${b.alias} · ${b.identity}` : (b.identity ?? b.alias ?? b.id)}
            </option>
          ))}
        </select>
      </div>
      <div className={row}>
        <span className={label}>From</span>
        <input value={value.from} onChange={(e) => set({ from: e.target.value })} placeholder="lincoln-elementary.org" className={field} aria-label="From" />
      </div>
      <p className="mt-0.5 pl-[140px] text-[12px] text-faint phone:pl-0">an address or a domain</p>
      <div className={row}>
        <span className={label}>Subject contains</span>
        <input value={value.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="field trip, meeting (optional)" className={field} aria-label="Subject contains" />
      </div>
      <div className={row}>
        <span className={label}>The email is about</span>
        <input value={value.about} onChange={(e) => set({ about: e.target.value })} placeholder="a date to remember (optional)" className={field} aria-label="The email is about" />
      </div>
      <p className="mt-2 text-[12px] text-faint">Your server checks your new emails every 10 minutes.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Un message

function MessageEditor({ value, set, routine, sources }: { value: TriggerDraft; set: (patch: Partial<TriggerDraft>) => void; routine?: Routine; sources: RoutineSources }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<RoutineContact[]>([]);
  const [readable, setReadable] = useState<boolean | null>(null);
  useEffect(() => {
    if (!sources.mac) return;
    void window.orion.deviceAccess.state().then(
      (s) => setReadable(s.kinds.some((k) => k.kind === "messages" && k.enabled && (k.permission === "granted" || k.permission === "limited"))),
      () => setReadable(null),
    );
  }, [sources.mac]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || isHandle(q)) {
      setFound([]);
      return;
    }
    // La réponse d'une recherche dépassée ne remplace pas celle de la suivante (« Ma » arrivé après « Marie »).
    let live = true;
    const timer = setTimeout(
      () =>
        void window.orion.routines.contacts(q).then(
          (list) => live && setFound(list),
          () => live && setFound([]),
        ),
      300,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  const listening = routine?.trigger?.kind === "message" ? routine.trigger : undefined;
  const typed = query.trim();
  return (
    <div>
      <div className={row}>
        <span className={label}>From</span>
        {value.contact && !value.anyone ? (
          <span className="flex items-center gap-2 text-[14px]">
            <span className="truncate">
              {value.contact.name}
              {value.contact.handles.length === 0 ? <span className="text-warn-text"> · pick their number</span> : value.contact.handles[0] !== value.contact.name ? <span className="text-faint"> · {value.contact.handles[0]}</span> : null}
            </span>
            <button onClick={() => set({ contact: null })} className="shrink-0 text-[12px] font-medium text-accent">
              Change
            </button>
          </span>
        ) : (
          <div className="flex flex-col gap-1">
            <input
              value={value.anyone ? "" : query}
              disabled={value.anyone}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={value.anyone ? "Anyone" : "A contact or a number"}
              className={field}
              aria-label="From"
            />
            {!value.anyone && typed && isHandle(typed) && (
              <button onClick={() => set({ contact: { name: typed, handles: [typed] } })} className="self-start text-[12px] font-medium text-accent">
                This number: {typed}
              </button>
            )}
            {!value.anyone &&
              found.map((c) => (
                <button key={`${c.name}-${c.handles[0]}`} onClick={() => set({ contact: c })} className="self-start rounded-lg px-2 py-1 text-left text-[13px] hover:bg-hover">
                  {c.name} <span className="text-faint">· {c.handles[0]}</span>
                </button>
              ))}
            <label className="flex items-center gap-1.5 text-[12px] text-muted">
              <input type="checkbox" checked={value.anyone} onChange={(e) => set({ anyone: e.target.checked, contact: null })} /> Anyone
            </label>
          </div>
        )}
      </div>
      <div className={row}>
        <span className={label}>Contains</span>
        <input value={value.contains} onChange={(e) => set({ contains: e.target.value })} placeholder="house, vacation (optional)" className={field} aria-label="Contains" />
      </div>
      <p className="mt-2 text-[12px] text-faint">
        {isIOS ? "iOS doesn't let any app read messages: your Mac listens, with Orion open." : "Only when your Mac is on, with Orion open."} Messages that arrived while it was asleep still start it up to 12 hours later, in a single run; older ones don't. A message from another contact never leaves your Mac.
      </p>
      {sources.mac && readable === false && <p className="mt-1 text-[12px] text-warn-text">Turn on “Messages” in Settings, “What your agents can read”, on your Mac.</p>}
      {listening && (
        <p className="mt-1 text-[12px] text-muted">
          {listening.listening
            ? `Listening on: ${listening.listening.device} · open`
            : listening.silentSince
              ? `Your Mac hasn't been listening since ${whenText(listening.silentSince, routine?.timeZone ?? null)}: messages that arrived in the meantime didn't start it.`
              : "No Mac is listening for now."}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Un service

function HookEditor({ value, set, routine }: { value: TriggerDraft; set: (patch: Partial<TriggerDraft>) => void; routine?: Routine }) {
  const hook = routine?.trigger?.kind === "hook" ? routine.trigger.hook : undefined;
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const full = async () => url ?? (await window.orion.routines.hook(routine!.key));
  const shown = url ?? `…/h/••••••••${hook?.hint ?? ""}`;
  return (
    <div>
      {routine && hook ? (
        <>
          <div className={row}>
            <span className={label}>Its address</span>
            <span className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-lg bg-field px-2 py-1.5 text-[12px] select-all">{shown}</code>
              {!url && (
                <button onClick={() => void act(async () => setUrl(await full()))} disabled={busy} className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-accent disabled:opacity-40">
                  <Eye size={12} /> Show
                </button>
              )}
              <button
                onClick={() =>
                  void act(async () => {
                    const text = await full();
                    setCopied(await copy(text));
                    setTimeout(() => setCopied(false), 2000);
                  })
                }
                disabled={busy}
                className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-accent disabled:opacity-40"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
              </button>
            </span>
          </div>
          <p className="mt-1 text-[12px] text-faint">
            Give it to the service that should notify your agent (a form, Shortcuts, a payment). What it sends is given to your agent as information, never as an order. Keep it to yourself: whoever has it can start this routine.
          </p>
        </>
      ) : (
        <p className="text-[12px] text-faint">Its address will be ready as soon as you've created the routine: you'll find it here. What a service sends to it is given to your agent as information, never as an order.</p>
      )}
      <div className={row}>
        <span className={label}>Name</span>
        <input value={value.label} onChange={(e) => set({ label: e.target.value })} placeholder="My form" maxLength={60} className={field} aria-label="Service name" />
      </div>
      {routine && hook && (
        <>
          <p className="mt-2 text-[12px] text-muted">
            {hook.lastCalledAt ? (
              <>
                Last call: {whenText(hook.lastCalledAt, routine.timeZone)} <Check size={11} className="inline" />
              </>
            ) : (
              "Not called yet."
            )}
          </p>
          {confirming ? (
            <div className="mt-2 rounded-xl bg-field px-3 py-2.5 text-[13px]">
              <p>The old address will stop working. Remember to give the new one to the service.</p>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() =>
                    void act(async () => {
                      setUrl(await window.orion.routines.rotateHook(routine.key));
                      setConfirming(false);
                    })
                  }
                  disabled={busy}
                  className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text disabled:opacity-40"
                >
                  Change
                </button>
                <button onClick={() => setConfirming(false)} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
                  Keep
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirming(true)} className="mt-2 flex items-center gap-1 text-[12px] font-medium text-muted hover:text-text">
              <RefreshCw size={12} /> Change address
            </button>
          )}
        </>
      )}
      {error && <p className="mt-1.5 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
