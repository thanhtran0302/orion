import { useEffect, useMemo, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, Loader2, Plus, RefreshCw, Search, X } from "lucide-react";
import type { Agent, HubSkill, Skill } from "@shared/types";
import { useAgents } from "../lib/agents";
import { categoryLabel, EVERYDAY, holdersOf, isFresh, readableName, sourceLabel, useSkills, whoKnows } from "../lib/skills";
import { AgentAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { ipcError } from "./Modal";
import { HubPreview, SkillDetail, SkillEditor, SkillUpdates } from "./SkillDialogs";

const orion = window.orion;

type Props = {
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
};

type Tab = "mine" | "find";

const GROUPS: { origin: Skill["origin"]; label: string }[] = [
  { origin: "learned", label: "Écrits pour toi" },
  { origin: "added", label: "Ajoutés" },
  { origin: "base", label: "De base" },
];

/**
 * Page « Savoir-faire » : les méthodes que tes agents suivent pour une tâche (réserver un train, résilier un
 * abonnement…), gardées sur ton serveur. Tu choisis qui s'en sert, tu en ajoutes depuis les catalogues, tu écris les
 * tiennes. Les agents en proposent aussi (bloc ```orion-skill```, une carte dans la conversation).
 */
export function SkillsPage({ onClose, onBack }: Props) {
  const { list, available, ready } = useSkills();
  const agents = useAgents();
  const [tab, setTab] = useState<Tab>("mine");
  const [open, setOpen] = useState<Skill | null>(null);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // « Mettre à jour » (ticket #22) : la fenêtre des nouvelles versions.
  const [updating, setUpdating] = useState(false);
  const outdated = list.filter((s) => s.update);

  // La page ouverte : le serveur relit sa bibliothèque (un savoir-faire appris ailleurs arrive par la synchro).
  useEffect(() => {
    if (available) void orion.skills.refresh().catch(() => {});
  }, [available]);

  // Le détail suit la fiche (un titre changé, ou supprimée ailleurs).
  const current = open && list.find((s) => s.name === open.name);

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Savoir-faire</h1>
        {available && (
          <button onClick={() => setWriting(true)} className="send-button no-drag ml-auto flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium">
            <Plus size={15} />
            Nouveau
          </button>
        )}
        {!onBack && (
          <button onClick={onClose} className={`touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text ${available ? "" : "ml-auto"}`} aria-label="Fermer" title="Fermer (Échap)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            Les méthodes que tes agents suivent pour une tâche qui revient : réserver un train, résilier un abonnement, prendre un rendez-vous. Ajoute-en, écris les tiennes, et choisis qui s'en sert.
          </p>

          {!ready ? null : !available ? (
            <p className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
              Ton serveur n'a pas encore de bibliothèque de savoir-faire. Il faut mettre à jour son service Orion.
            </p>
          ) : (
            <>
              <div className="mt-4 flex gap-1 border-b border-border" role="tablist">
                {(
                  [
                    ["mine", `Installés${list.length ? ` (${list.length})` : ""}`],
                    ["find", "Trouver"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${tab === id ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {notice && <p className="mt-3 px-1 text-[13px] text-ok">{notice}</p>}
              {tab === "mine" && outdated.length > 0 && <UpdatesBanner outdated={outdated} onOpen={() => setUpdating(true)} />}
              {tab === "mine" ? (
                <Installed list={list} onOpen={setOpen} />
              ) : (
                <Find base={list.filter((s) => s.origin === "base")} onOpenSkill={setOpen} onInstalled={(skill, who) => (setNotice(learnedNotice(skill, who)), setTab("mine"))} />
              )}
            </>
          )}
        </div>
      </div>

      {current && !updating && (
        <SkillDetail
          skill={current}
          onClose={() => setOpen(null)}
          onUpdate={() => {
            setOpen(null);
            setUpdating(true);
          }}
        />
      )}
      {updating && (
        <SkillUpdates
          onClose={() => setUpdating(false)}
          onDone={(text) => {
            setUpdating(false);
            setTab("mine");
            setNotice(text);
          }}
        />
      )}
      {writing && (
        <SkillEditor
          onCancel={() => setWriting(false)}
          onSave={async (draft, agentIds) => {
            const skill = await orion.skills.create(draft, agentIds);
            setWriting(false);
            setTab("mine");
            setNotice(learnedNotice(skill, agents.filter((a) => agentIds.includes(a.id))));
          }}
        />
      )}
    </main>
  );
}

/** « Léa sait maintenant : Réserver un train. » */
function learnedNotice(skill: Skill, who: Agent[]): string {
  if (who.length === 0) return `« ${skill.title} » est dans ta bibliothèque.`;
  const names = who.length === 1 ? who[0].name : `${who.slice(0, -1).map((a) => a.name).join(", ")} et ${who.at(-1)!.name}`;
  return `${names} ${who.length === 1 ? "sait" : "savent"} maintenant : ${skill.title}.`;
}

/** En tête des savoir-faire installés : ceux dont le catalogue a une nouvelle version, et « Mettre à jour ». */
function UpdatesBanner({ outdated, onOpen }: { outdated: Skill[]; onOpen: () => void }) {
  return (
    <div className="mt-4 flex items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <RefreshCw size={16} />
      </span>
      <p className="min-w-0 flex-1 text-[13px]">
        {outdated.length === 1 ? (
          <>
            Mise à jour disponible pour <span className="font-medium">{outdated[0].title}</span>.
          </>
        ) : (
          <>Mises à jour disponibles pour {outdated.length} savoir-faire.</>
        )}
      </p>
      <button onClick={onOpen} className="send-button shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium">
        Mettre à jour
      </button>
    </div>
  );
}

/** Ce qui est sur ton serveur, par origine ; ceux de base repliés. */
function Installed({ list, onOpen }: { list: Skill[]; onOpen: (skill: Skill) => void }) {
  const agents = useAgents();
  const [query, setQuery] = useState("");
  const [showBase, setShowBase] = useState(false);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => list.filter((s) => !needle || `${s.title} ${s.summary}`.toLowerCase().includes(needle)), [list, needle]);

  if (list.length === 0) return <p className="mt-6 px-1 text-center text-[13px] text-muted">Aucun savoir-faire pour l'instant. Cherche-en dans « Trouver », ou écris le tien.</p>;

  return (
    <>
      {list.length >= 8 && (
        <div className="relative mt-4">
          <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher un savoir-faire"
            className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
      )}
      {shown.length === 0 && <p className="mt-6 px-1 text-center text-[13px] text-muted">Aucun savoir-faire ne correspond.</p>}
      {GROUPS.map(({ origin, label }) => {
        const items = shown.filter((s) => s.origin === origin);
        if (!items.length) return null;
        const folded = origin === "base" && !showBase && !needle;
        return (
          <section key={origin} className="mt-5">
            <button
              onClick={() => origin === "base" && setShowBase((v) => !v)}
              className={`flex items-center gap-1 px-1 text-[12px] font-semibold tracking-wide text-faint uppercase ${origin === "base" ? "hover:text-muted" : "cursor-default"}`}
            >
              {origin === "base" && (folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />)}
              {label} · {items.length}
            </button>
            {!folded && (
              <div className="mt-2 divide-y divide-border rounded-2xl border border-border bg-surface">
                {items.map((s) => (
                  <Row key={s.name} skill={s} holders={holdersOf(s.name, agents)} onOpen={() => onOpen(s)} />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

function Row({ skill, holders, onOpen }: { skill: Skill; holders: Agent[]; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-hover" aria-label={`Ouvrir ${skill.title}`}>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <BookOpen size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[14px] font-medium">{skill.title}</span>
          {skill.update ? (
            <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent" title="Mise à jour disponible">
              Mise à jour
            </span>
          ) : (
            isFresh(skill) && <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">Nouveau</span>
          )}
        </span>
        <span className="block truncate text-[12px] text-muted">{skill.summary}</span>
        <span className="block truncate text-[11px] text-faint">{whoKnows(holders)}</span>
      </span>
      {holders.length > 0 && (
        <span className="flex shrink-0 -space-x-1.5">
          {holders.slice(0, 4).map((a) => (
            <AgentAvatar key={a.id} agent={a} size={22} />
          ))}
        </span>
      )}
      <ChevronRight size={16} className="shrink-0 text-faint" />
    </button>
  );
}

type Shelf = "everyday" | "technical" | "base";

const SHELVES: { id: Shelf; label: string; hint: string }[] = [
  { id: "everyday", label: "Tous les jours", hint: "Le catalogue officiel : ce qui sert au quotidien." },
  { id: "technical", label: "Technique", hint: "Le reste du catalogue officiel : code, serveurs, intelligence artificielle." },
  { id: "base", label: "Fournis avec ton serveur", hint: "Déjà installés avec ton serveur : choisis qui s'en sert." },
];

/** Une liste de savoir-faire d'un catalogue, sous un titre. `sources` : d'où vient chacun (dans une recherche). */
function HubList({ title, items, onOpen, sources = false }: { title?: string; items: HubSkill[]; onOpen: (item: HubSkill) => void; sources?: boolean }) {
  return (
    <section className="mt-4">
      {title && (
        <p className="px-1 text-[12px] font-semibold tracking-wide text-faint uppercase">
          {title} · {items.length}
        </p>
      )}
      <div className="mt-2 divide-y divide-border rounded-2xl border border-border bg-surface">
        {items.map((r) => (
          <button key={r.id} onClick={() => onOpen(r)} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-hover">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-[14px] font-medium">{readableName(r.name)}</span>
                {sources && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${r.official ? "bg-accent-soft text-accent" : "bg-field text-muted"}`}>{sourceLabel(r.source, r.official)}</span>}
                {r.installed && <span className="shrink-0 text-[11px] font-medium text-ok">Déjà là</span>}
              </span>
              {r.summary && <span className="block truncate text-[12px] text-muted">{r.summary}</span>}
            </span>
            <ChevronRight size={16} className="shrink-0 text-faint" />
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * Les catalogues. Sans recherche, une vitrine en rayons : le catalogue officiel (tous les jours, ou technique), rangé
 * par catégorie, et ceux fournis avec le serveur. Une recherche fouille aussi les catalogues de la communauté.
 */
function Find({ base, onOpenSkill, onInstalled }: { base: Skill[]; onOpenSkill: (skill: Skill) => void; onInstalled: (skill: Skill, agents: Agent[]) => void }) {
  const agents = useAgents();
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [shelf, setShelf] = useState<Shelf>("everyday");
  const [results, setResults] = useState<HubSkill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<HubSkill | null>(null);

  useEffect(() => {
    let live = true;
    setResults(null);
    setError(null);
    void orion.skills.hub(asked).then(
      (r) => live && setResults(r),
      (e) => live && setError(ipcError(e)),
    );
    return () => {
      live = false;
    };
  }, [asked]);

  // Le rayon choisi, par catégorie (en français, dans l'ordre alphabétique).
  const shelved = useMemo(() => {
    const items = (results ?? []).filter((r) => (shelf === "everyday") === EVERYDAY.has(r.category ?? ""));
    const groups = new Map<string, HubSkill[]>();
    for (const r of items) groups.set(categoryLabel(r.category), [...(groups.get(categoryLabel(r.category)) ?? []), r]);
    return [...groups].sort(([a], [b]) => a.localeCompare(b, "fr"));
  }, [results, shelf]);

  return (
    <>
      <form
        className="relative mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          setAsked(query.trim());
        }}
      >
        <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value.trim()) setAsked("");
          }}
          placeholder="Que veux-tu qu'il sache faire ? (en anglais : invoice, travel, recipe…)"
          className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
          autoFocus
        />
      </form>

      {asked ? (
        <p className="mt-3 px-1 text-[12px] text-faint">Résultats pour « {asked} », dans le catalogue officiel et ceux de la communauté.</p>
      ) : (
        <>
          <div className="no-scrollbar mt-3 flex gap-1.5 overflow-x-auto">
            {SHELVES.map((s) => (
              <button
                key={s.id}
                onClick={() => setShelf(s.id)}
                className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-medium ${shelf === s.id ? "border-transparent bg-button text-button-text" : "border-border bg-surface text-muted hover:text-text"}`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="mt-2 px-1 text-[12px] text-faint">
            {SHELVES.find((s) => s.id === shelf)!.hint}
            {shelf !== "base" && " Pour les catalogues de la communauté, cherche un mot."}
          </p>
        </>
      )}

      {!asked && shelf === "base" ? (
        base.length === 0 ? (
          <p className="mt-4 px-1 text-center text-[13px] text-muted">Ton serveur n'en fournit aucun.</p>
        ) : (
          <div className="mt-3 divide-y divide-border rounded-2xl border border-border bg-surface">
            {base.map((s) => (
              <Row key={s.name} skill={s} holders={holdersOf(s.name, agents)} onOpen={() => onOpenSkill(s)} />
            ))}
          </div>
        )
      ) : error ? (
        <p className="mt-3 px-1 text-[13px] text-danger">{error}</p>
      ) : !results ? (
        <p className="mt-4 flex items-center justify-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> {asked ? "Recherche dans les catalogues…" : "Chargement…"}
        </p>
      ) : asked ? (
        results.length === 0 ? (
          <p className="mt-4 px-1 text-center text-[13px] text-muted">Rien trouvé. Essaie un autre mot, en anglais, ou écris ton propre savoir-faire.</p>
        ) : (
          <HubList items={results} onOpen={setOpen} sources />
        )
      ) : shelved.length === 0 ? (
        <p className="mt-4 px-1 text-center text-[13px] text-muted">Rien dans ce rayon pour l'instant.</p>
      ) : (
        shelved.map(([label, items]) => <HubList key={label} title={label} items={items} onOpen={setOpen} />)
      )}
      {open && (
        <HubPreview
          item={open}
          onClose={() => setOpen(null)}
          onInstalled={(skill, agents) => {
            setOpen(null);
            onInstalled(skill, agents);
          }}
        />
      )}
    </>
  );
}
