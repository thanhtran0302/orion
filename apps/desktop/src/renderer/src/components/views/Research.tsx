import { ArrowUpRight, BellRing, FileDown, Filter, Globe, Loader2, Microscope, Plus, X } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import type { ToolActivity } from "@shared/types";
import { openLink, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, hostOf } from "./Frame";
import { Table } from "./Compose";
import type { Body } from "./types";

type Source = { n: number; url: string; title: string; quote?: string };
type Point = { title?: string; text: string; sources: number[] };

/** Un texte avec ses renvois [1] [2] : chacun ouvre sa source et le passage cité. */
function Cited({ text, sources, onSource }: { text: string; sources: Source[]; onSource: (s: Source) => void }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[(\d+)\]/g)) {
    out.push(text.slice(last, m.index));
    const s = sources.find((x) => x.n === Number(m[1]));
    out.push(
      s ? (
        <button key={m.index} type="button" onClick={() => onSource(s)} title={s.title} className="mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-soft px-1 align-super text-[10px] font-semibold text-accent hover:bg-accent hover:text-accent-fg">
          {m[1]}
        </button>
      ) : (
        <Fragment key={m.index}>{m[0]}</Fragment>
      ),
    );
    last = (m.index ?? 0) + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/**
 * Vue Recherche (ticket 32) : le rapport, où chaque affirmation renvoie à sa source et à son passage. « Approfondir »,
 * « Ajouter une contrainte », « Écarter une source » demandent à l'agent, qui réécrit la même vue (une version de
 * plus) ; « Suivre ce sujet » crée une routine, « Exporter » un PDF.
 */
export function ResearchBody({ view, conversationId }: Body) {
  const versions = [...(view.history ?? []), view.spec];
  const [index, setIndex] = useState(versions.length - 1);
  const s = versions[Math.min(index, versions.length - 1)] ?? view.spec;
  const sources = (s.sources as Source[] | undefined) ?? [];
  const points = (s.points as Point[] | undefined) ?? [];
  const table = s.table as { columns: string[]; rows: string[][] } | undefined;
  const [source, setSource] = useState<Source | null>(null);
  const [constraint, setConstraint] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = (text: string) => void say(conversationId, text).catch((e) => setError(ipcError(e)));
  const name = `« ${view.title || "la recherche"} » (key ${view.key})`;

  return (
    <div className="flex flex-col gap-3">
      {versions.length > 1 && (
        <div className="flex gap-1">
          {versions.map((_, i) => (
            <button key={i} type="button" onClick={() => setIndex(i)} className={`rounded-full px-2.5 py-0.5 text-[12px] ${i === index ? "bg-accent text-accent-fg" : "bg-field text-muted"}`}>
              Version {i + 1}
            </button>
          ))}
        </div>
      )}
      {typeof s.summary === "string" && s.summary && (
        <div>
          <p className="mb-1 section-label">En bref</p>
          <p className="text-[14px] leading-relaxed">
            <Cited text={s.summary} sources={sources} onSource={setSource} />
          </p>
        </div>
      )}
      {source && (
        <div className="relative rounded-xl border border-accent bg-accent-soft/40 p-3 text-[13px]">
          <button type="button" onClick={() => setSource(null)} aria-label="Fermer la source" className="absolute top-2 right-2 rounded-md p-1 text-muted hover:bg-hover">
            <X size={13} />
          </button>
          <p className="pr-6 font-semibold">
            {source.n}. {source.title}
          </p>
          <p className="text-[12px] text-muted">{hostOf(source.url)}</p>
          {source.quote && <blockquote className="mt-1.5 border-l-2 border-accent pl-2 italic">« {source.quote} »</blockquote>}
          <button type="button" onClick={() => openLink(source.url)} className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-accent">
            Ouvrir la page <ArrowUpRight size={12} />
          </button>
        </div>
      )}
      {table && table.rows.length > 0 && <Table columns={table.columns} rows={table.rows} title={view.title} />}
      {points.map((p, i) => (
        <div key={i} className="group/point">
          {p.title && <p className="text-[14px] font-semibold">{p.title}</p>}
          <p className="text-[14px] leading-relaxed">
            <Cited text={p.text + (p.sources.length && !/\[\d+\]/.test(p.text) ? ` ${p.sources.map((n) => `[${n}]`).join("")}` : "")} sources={sources} onSource={setSource} />
          </p>
          <button type="button" onClick={() => ask(`Approfondis ce point de la recherche ${name} : « ${p.title ?? p.text.slice(0, 120)} ». Mets à jour la même vue.`)} className="mt-0.5 inline-flex items-center gap-1 text-[12px] text-accent">
            <Microscope size={12} /> Approfondir
          </button>
        </div>
      ))}
      {sources.length > 0 && (
        <div>
          <p className="mb-1 section-label">Sources</p>
          <ol className="flex flex-col gap-1 m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">
            {sources.map((src) => (
              <li key={src.n} className="group/source flex items-center gap-2 text-[13px]">
                <span className="w-5 shrink-0 text-right text-faint">{src.n}.</span>
                <button type="button" onClick={() => setSource(src)} className="min-w-0 flex-1 truncate text-left hover:text-accent">
                  {src.title} <span className="text-faint">· {hostOf(src.url)}</span>
                </button>
                <button type="button" onClick={() => ask(`Refais la recherche ${name} sans t'appuyer sur ${hostOf(src.url)}. Mets à jour la même vue.`)} title="Écarter cette source" aria-label={`Écarter ${hostOf(src.url)}`} className="rounded-md p-1 text-faint opacity-0 group-hover/source:opacity-100 hover:bg-hover ios:opacity-100">
                  <X size={12} />
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {adding ? (
        <div className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1">
          <Filter size={13} className="shrink-0 text-accent" />
          <input
            autoFocus
            value={constraint}
            onChange={(e) => setConstraint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && constraint.trim()) {
                ask(`Refais la recherche ${name} avec une contrainte de plus : ${constraint.trim()}. Mets à jour la même vue.`);
                setConstraint("");
                setAdding(false);
              }
              if (e.key === "Escape") setAdding(false);
            }}
            placeholder="Sans engagement, avec la TV…"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
          />
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <Action icon={Plus} onClick={() => setAdding(true)}>
            Ajouter une contrainte
          </Action>
          <Action icon={BellRing} onClick={() => ask(`Chaque lundi matin, refais la recherche ${name} et dis-moi seulement ce qui a changé.`)}>
            Suivre ce sujet
          </Action>
          <Action icon={FileDown} onClick={() => ask(`Fais-moi un PDF de la recherche ${name}, avec ses sources, et donne-le-moi.`)}>
            Exporter
          </Action>
        </div>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

const pathOf = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname).replace(/\/$/, "").slice(0, 80);
  } catch {
    return "";
  }
};

/** Les pages que l'agent lit pendant sa réponse : leur adresse, prise dans les étapes (Activity.tsx). */
export function pagesRead(tools: ToolActivity[] | undefined): { url: string; done: boolean }[] {
  const seen = new Set<string>();
  const out: { url: string; done: boolean }[] = [];
  for (const t of tools ?? []) {
    if (t.tool !== "web_extract" && !/^browser_(navigate|open|goto)/.test(t.tool)) continue;
    for (const m of String(t.preview ?? "").matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) {
      const url = m[0].replace(/[.,;]+$/, "");
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ url, done: t.status !== "running" });
    }
  }
  return out;
}

/**
 * Pendant une recherche (ticket 32) : les pages lues, une à une, au moment où l'agent les lit. Sans bloc de l'agent :
 * elles viennent de ses étapes. À partir de deux pages, pour ne pas encombrer une simple question.
 */
export function LiveSources({ tools, running }: { tools: ToolActivity[] | undefined; running: boolean }) {
  const pages = pagesRead(tools);
  const searches = (tools ?? []).filter((t) => t.tool === "web_search").length;
  if (!running || pages.length < 2) return null;
  return (
    <div className="not-prose my-2 rounded-2xl border border-border bg-surface px-3.5 py-2.5">
      <p className="mb-1.5 flex items-center gap-2 text-[12px] text-muted">
        <Loader2 size={13} className="animate-spin text-accent" />
        {searches ? `${searches} recherche${searches > 1 ? "s" : ""} · ` : ""}
        {pages.length} page{pages.length > 1 ? "s" : ""} lue{pages.length > 1 ? "s" : ""}
      </p>
      <ul className="flex flex-col gap-0.5 m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">
        {pages.slice(-8).map((p) => (
          <li key={p.url} className="flex items-center gap-2 text-[13px]">
            {p.done ? <Globe size={12} className="shrink-0 text-ok" /> : <Loader2 size={12} className="shrink-0 animate-spin text-faint" />}
            <span className="font-medium">{hostOf(p.url)}</span>
            <span className="truncate text-faint">{pathOf(p.url)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
