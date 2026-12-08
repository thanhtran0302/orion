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
  { origin: "learned", label: "Written for you" },
  { origin: "added", label: "Added" },
  { origin: "base", label: "Built-in" },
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
        <h1 className="display text-[17px] font-semibold">Skills</h1>
        {available && (
          <button onClick={() => setWriting(true)} className="send-button no-drag ml-auto flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium">
            <Plus size={15} />
            New
          </button>
        )}
        {!onBack && (
          <button onClick={onClose} className={`touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text ${available ? "" : "ml-auto"}`} aria-label="Close" title="Close (Esc)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            The methods your agents follow for a recurring task: booking a train, canceling a subscription, making an appointment. Add some, write your own, and choose who uses them.
          </p>

          {!ready ? null : !available ? (
            <p className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
              Your server doesn't have a skills library yet. Its Orion service needs to be updated.
            </p>
          ) : (
            <>
              <div className="mt-4 flex gap-1 border-b border-border" role="tablist">
                {(
                  [
                    ["mine", `Installed${list.length ? ` (${list.length})` : ""}`],
                    ["find", "Find"],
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
  if (who.length === 0) return `“${skill.title}” is in your library.`;
  const names = who.length === 1 ? who[0].name : `${who.slice(0, -1).map((a) => a.name).join(", ")} and ${who.at(-1)!.name}`;
  return `${names} now ${who.length === 1 ? "knows" : "know"}: ${skill.title}.`;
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
            Update available for <span className="font-medium">{outdated[0].title}</span>.
          </>
        ) : (
          <>Updates available for {outdated.length} skills.</>
        )}
      </p>
      <button onClick={onOpen} className="send-button shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium">
        Update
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

  if (list.length === 0) return <p className="mt-6 px-1 text-center text-[13px] text-muted">No skills yet. Look for some in “Find”, or write your own.</p>;

  return (
    <>
      {list.length >= 8 && (
        <div className="relative mt-4">
          <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search skills"
            className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
      )}
      {shown.length === 0 && <p className="mt-6 px-1 text-center text-[13px] text-muted">No matching skills.</p>}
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
    <button onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-hover" aria-label={`Open ${skill.title}`}>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <BookOpen size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[14px] font-medium">{skill.title}</span>
          {skill.update ? (
            <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent" title="Update available">
              Update
            </span>
          ) : (
            isFresh(skill) && <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">New</span>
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
  { id: "everyday", label: "Everyday", hint: "The official catalog: what's useful day to day." },
  { id: "technical", label: "Technical", hint: "The rest of the official catalog: code, servers, artificial intelligence." },
  { id: "base", label: "Built into your server", hint: "Already installed with your server: choose who uses them." },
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
                {r.installed && <span className="shrink-0 text-[11px] font-medium text-ok">Already there</span>}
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
    return [...groups].sort(([a], [b]) => a.localeCompare(b, "en"));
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
          placeholder="What do you want it to know how to do? (invoice, travel, recipe…)"
          className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
          autoFocus
        />
      </form>

      {asked ? (
        <p className="mt-3 px-1 text-[12px] text-faint">Results for “{asked}”, in the official catalog and the community ones.</p>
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
            {shelf !== "base" && " For the community catalogs, search for a word."}
          </p>
        </>
      )}

      {!asked && shelf === "base" ? (
        base.length === 0 ? (
          <p className="mt-4 px-1 text-center text-[13px] text-muted">Your server doesn't provide any.</p>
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
          <Loader2 size={14} className="animate-spin" /> {asked ? "Searching the catalogs…" : "Loading…"}
        </p>
      ) : asked ? (
        results.length === 0 ? (
          <p className="mt-4 px-1 text-center text-[13px] text-muted">Nothing found. Try another word, or write your own skill.</p>
        ) : (
          <HubList items={results} onOpen={setOpen} sources />
        )
      ) : shelved.length === 0 ? (
        <p className="mt-4 px-1 text-center text-[13px] text-muted">Nothing on this shelf for now.</p>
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
