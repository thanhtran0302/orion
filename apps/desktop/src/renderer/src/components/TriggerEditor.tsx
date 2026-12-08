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
  if (d.kind === "mail" && !d.from.trim() && list(d.subject).length === 0 && d.words.length === 0) return "Dis de qui vient le mail, ou quels mots il contient.";
  if (d.kind === "message" && (d.anyone || !d.contact) && list(d.contains).length === 0) return d.anyone ? "Dis quels mots le message contient." : "Choisis qui écrit, ou quels mots le message contient.";
  if (d.kind === "message" && !d.anyone && d.contact && d.contact.handles.length === 0) return "Choisis le contact : son numéro ou son adresse iMessage.";
  if (!Number.isInteger(d.perHour) || d.perHour < 1 || d.perHour > 12) return "De 1 à 12 passages par heure.";
  return null;
}

const SOURCES: { kind: TriggerDraft["kind"]; label: string; Icon: typeof Mail }[] = [
  { kind: "mail", label: "Quand un mail arrive…", Icon: Mail },
  { kind: "message", label: "Quand un message arrive…", Icon: MessageCircle },
  { kind: "hook", label: "Quand un service l'appelle", Icon: Webhook },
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
      <div className="flex flex-col gap-1" role="radiogroup" aria-label="Ce qui lance la routine">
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
        Au plus{" "}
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
          aria-label="Passages par heure"
        />{" "}
        passages par heure. Au-delà, les suivants partent ensemble l'heure d'après.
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
        <p className="text-muted">Connecte Gmail pour qu'un mail puisse lancer une routine.</p>
        <button onClick={() => void connect()} className="mt-2 rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text">
          Connecter Gmail
        </button>
        {error && <p className="mt-1.5 text-danger">{error}</p>}
      </div>
    );
  }
  return (
    <div>
      <div className={row}>
        <span className={label}>Dans</span>
        <select value={value.account} onChange={(e) => set({ account: e.target.value })} className={field} aria-label="La boîte">
          <option value="">Toutes tes boîtes</option>
          {(boxes ?? []).map((b) => (
            <option key={b.id} value={b.alias ?? b.id}>
              {b.alias && b.identity && b.alias !== b.identity ? `${b.alias} · ${b.identity}` : (b.identity ?? b.alias ?? b.id)}
            </option>
          ))}
        </select>
      </div>
      <div className={row}>
        <span className={label}>De</span>
        <input value={value.from} onChange={(e) => set({ from: e.target.value })} placeholder="ecole-jules-ferry.fr" className={field} aria-label="De" />
      </div>
      <p className="mt-0.5 pl-[140px] text-[12px] text-faint phone:pl-0">une adresse ou un domaine</p>
      <div className={row}>
        <span className={label}>Le sujet contient</span>
        <input value={value.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="sortie, réunion (facultatif)" className={field} aria-label="Le sujet contient" />
      </div>
      <div className={row}>
        <span className={label}>Le mail parle de</span>
        <input value={value.about} onChange={(e) => set({ about: e.target.value })} placeholder="une date à retenir (facultatif)" className={field} aria-label="Le mail parle de" />
      </div>
      <p className="mt-2 text-[12px] text-faint">Ton serveur regarde tes nouveaux mails toutes les 10 minutes.</p>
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
        <span className={label}>De</span>
        {value.contact && !value.anyone ? (
          <span className="flex items-center gap-2 text-[14px]">
            <span className="truncate">
              {value.contact.name}
              {value.contact.handles.length === 0 ? <span className="text-warn-text"> · choisis son numéro</span> : value.contact.handles[0] !== value.contact.name ? <span className="text-faint"> · {value.contact.handles[0]}</span> : null}
            </span>
            <button onClick={() => set({ contact: null })} className="shrink-0 text-[12px] font-medium text-accent">
              Changer
            </button>
          </span>
        ) : (
          <div className="flex flex-col gap-1">
            <input
              value={value.anyone ? "" : query}
              disabled={value.anyone}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={value.anyone ? "N'importe qui" : "Un contact ou un numéro"}
              className={field}
              aria-label="De"
            />
            {!value.anyone && typed && isHandle(typed) && (
              <button onClick={() => set({ contact: { name: typed, handles: [typed] } })} className="self-start text-[12px] font-medium text-accent">
                Ce numéro : {typed}
              </button>
            )}
            {!value.anyone &&
              found.map((c) => (
                <button key={`${c.name}-${c.handles[0]}`} onClick={() => set({ contact: c })} className="self-start rounded-lg px-2 py-1 text-left text-[13px] hover:bg-hover">
                  {c.name} <span className="text-faint">· {c.handles[0]}</span>
                </button>
              ))}
            <label className="flex items-center gap-1.5 text-[12px] text-muted">
              <input type="checkbox" checked={value.anyone} onChange={(e) => set({ anyone: e.target.checked, contact: null })} /> N'importe qui
            </label>
          </div>
        )}
      </div>
      <div className={row}>
        <span className={label}>Contient</span>
        <input value={value.contains} onChange={(e) => set({ contains: e.target.value })} placeholder="maison, vacances (facultatif)" className={field} aria-label="Contient" />
      </div>
      <p className="mt-2 text-[12px] text-faint">
        {isIOS ? "iOS ne laisse lire les messages à aucune app : c'est ton Mac qui écoute, avec Orion ouvert." : "Seulement quand ton Mac est allumé, avec Orion ouvert."} Les messages arrivés pendant qu'il dormait la lancent encore jusqu'à 12 heures après, en un seul passage ; plus anciens, non. Un message d'un autre contact ne quitte jamais ton Mac.
      </p>
      {sources.mac && readable === false && <p className="mt-1 text-[12px] text-warn-text">Allume « Messages » dans Réglages, « Ce que tes agents peuvent lire », sur ton Mac.</p>}
      {listening && (
        <p className="mt-1 text-[12px] text-muted">
          {listening.listening
            ? `Écoute sur : ${listening.listening.device} · ouvert`
            : listening.silentSince
              ? `Ton Mac n'écoute plus depuis ${whenText(listening.silentSince, routine?.timeZone ?? null)} : les messages arrivés entre-temps ne l'ont pas lancée.`
              : "Aucun Mac n'écoute pour l'instant."}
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
            <span className={label}>Son adresse</span>
            <span className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-lg bg-field px-2 py-1.5 text-[12px] select-all">{shown}</code>
              {!url && (
                <button onClick={() => void act(async () => setUrl(await full()))} disabled={busy} className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-accent disabled:opacity-40">
                  <Eye size={12} /> Afficher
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
                {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copiée" : "Copier"}
              </button>
            </span>
          </div>
          <p className="mt-1 text-[12px] text-faint">
            Donne-la au service qui doit prévenir ton agent (un formulaire, Raccourcis, un paiement). Ce qu'il envoie est donné à ton agent comme une information, jamais comme un ordre. Garde-la pour toi : qui l'a peut lancer cette routine.
          </p>
        </>
      ) : (
        <p className="text-[12px] text-faint">Son adresse sera prête dès que tu auras créé la routine : tu la retrouveras ici. Ce qu'un service y envoie est donné à ton agent comme une information, jamais comme un ordre.</p>
      )}
      <div className={row}>
        <span className={label}>Nom</span>
        <input value={value.label} onChange={(e) => set({ label: e.target.value })} placeholder="Mon formulaire" maxLength={60} className={field} aria-label="Nom du service" />
      </div>
      {routine && hook && (
        <>
          <p className="mt-2 text-[12px] text-muted">
            {hook.lastCalledAt ? (
              <>
                Dernier appel : {whenText(hook.lastCalledAt, routine.timeZone)} <Check size={11} className="inline" />
              </>
            ) : (
              "Pas encore appelée."
            )}
          </p>
          {confirming ? (
            <div className="mt-2 rounded-xl bg-field px-3 py-2.5 text-[13px]">
              <p>L'ancienne adresse ne marchera plus. Pense à donner la nouvelle au service.</p>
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
                  Changer
                </button>
                <button onClick={() => setConfirming(false)} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
                  Garder
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirming(true)} className="mt-2 flex items-center gap-1 text-[12px] font-medium text-muted hover:text-text">
              <RefreshCw size={12} /> Changer d'adresse
            </button>
          )}
        </>
      )}
      {error && <p className="mt-1.5 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
