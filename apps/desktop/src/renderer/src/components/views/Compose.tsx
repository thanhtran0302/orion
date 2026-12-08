import { ChevronDown, ChevronRight, Copy, ExternalLink, Star } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Brick } from "@shared/views";
import { copy } from "../../lib/copy";
import { openLink, putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { TableTools } from "../TableTools";
import { Badge, iconFor, StarCheck, TONE_TEXT } from "./Frame";
import type { Body } from "./types";

type Values = Record<string, unknown>;
type Ctx = { values: Values; set: (id: string, v: unknown) => void; typing: (id: string, v: unknown) => void; act: (b: Brick) => void; large: boolean; title: string };

/** Les couleurs des séries d'un graphique : celles de l'app, puis celles des mascottes. */
const SERIES = ["var(--accent)", "var(--accent-2)", "var(--warm)", "var(--ok)", "#f43f6b", "#7b61ff"];

/**
 * Vue composée (ticket 33) : pour tout ce qui n'a pas de vue dédiée, l'agent assemble des briques sûres que l'app
 * dessine avec son design. Les valeurs saisies (cases, choix, champs) sont gardées et synchronisées ; un bouton envoie
 * un message visible dans la conversation (`say`), ouvre un lien https (`open`) ou copie un texte (`copy`).
 */
export function ComposeBody({ view, items, live, large, conversationId }: Body) {
  const stored = (items.find((x) => x.id === `${view.id}_values`)?.data?.values as Values | undefined) ?? {};
  const [local, setLocal] = useState<Values>({});
  const [error, setError] = useState<string | null>(null);
  const values = { ...stored, ...local };
  /** Ce qu'un champ a reçu au clavier, pas encore gardé (il l'est en le quittant). */
  const typed = useRef<Values>({});
  const keep = (next: Values) => {
    setLocal(next);
    if (live) void putItem(view.id, `${view.id}_values`, { values: next }).catch((e) => setError(ipcError(e)));
  };
  const set = (id: string, v: unknown) => {
    delete typed.current[id];
    keep({ ...values, [id]: v });
  };
  const typing = (id: string, v: unknown) => {
    typed.current[id] = v;
  };
  const act = (b: Brick) => {
    if (typeof b.copy === "string") void copy(b.copy);
    if (typeof b.open === "string") openLink(b.open);
    if (typeof b.say === "string") {
      // Sur iPhone, toucher un bouton ne fait pas quitter le champ : ce qui vient d'y être tapé part quand même.
      const all = Object.keys(typed.current).length ? { ...values, ...typed.current } : values;
      if (all !== values) {
        typed.current = {};
        keep(all);
      }
      const chosen = Object.entries(all).filter(([, v]) => v !== "" && v !== undefined && v !== false);
      const extra = chosen.length ? `\n(${chosen.map(([k, v]) => `${k} : ${Array.isArray(v) ? v.join(", ") : v === true ? "oui" : String(v)}`).join(" ; ")})` : "";
      void say(conversationId, b.say + extra).catch((e) => setError(ipcError(e)));
    }
  };
  const body = view.spec.body as Brick | undefined;
  return (
    <div className="flex flex-col gap-2">
      {body ? <Render brick={body} ctx={{ values, set, typing, act, large, title: view.title }} /> : <p className="text-[13px] text-muted">{String(view.spec.summary ?? "")}</p>}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function Children({ list, ctx }: { list: unknown; ctx: Ctx }) {
  return <>{(Array.isArray(list) ? (list as Brick[]) : []).map((b, i) => <Render key={i} brick={b} ctx={ctx} />)}</>;
}

function Render({ brick: b, ctx }: { brick: Brick; ctx: Ctx }): ReactNode {
  const id = typeof b.id === "string" ? b.id : undefined;
  switch (b.kind) {
    case "stack":
      return (
        <div className="flex flex-col gap-2.5">
          <Children list={b.children} ctx={ctx} />
        </div>
      );
    case "row":
      return (
        <div className="flex flex-wrap items-stretch gap-2.5 [&>*]:min-w-[120px] [&>*]:flex-1">
          <Children list={b.children} ctx={ctx} />
        </div>
      );
    case "grid":
      return (
        <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${ctx.large ? 160 : 130}px, 1fr))` }}>
          <Children list={b.children} ctx={ctx} />
        </div>
      );
    case "section":
      return (
        <section className="flex flex-col gap-2">
          {typeof b.title === "string" && <p className="section-label">{b.title}</p>}
          <Children list={b.children} ctx={ctx} />
        </section>
      );
    case "disclosure":
      return <Disclosure brick={b} ctx={ctx} />;
    case "tabs":
      return <Tabs brick={b} ctx={ctx} />;
    case "divider":
      return <hr className="border-border" />;
    case "text":
      return (
        <div className={`prose prose-sm max-w-none text-[14px] leading-relaxed dark:prose-invert ${TONE_TEXT[String(b.tone)] ?? ""}`}>
          <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a onClick={(e) => (e.preventDefault(), openLink(href))} href={href} className="text-accent underline">{children}</a>, img: () => null }}>
            {String(b.text ?? "")}
          </Markdown>
        </div>
      );
    case "quote":
      return (
        <blockquote className="border-l-2 border-accent pl-3 text-[14px] italic">
          {String(b.text ?? "")}
          {typeof b.source === "string" && <span className="mt-1 block text-[12px] text-muted not-italic">— {b.source}</span>}
        </blockquote>
      );
    case "code":
      return <pre className="overflow-x-auto rounded-xl bg-code p-3 font-mono text-[12px]">{String(b.text ?? "")}</pre>;
    case "stat":
      return (
        <div className="rounded-xl bg-field px-3 py-2.5">
          <p className={`text-[22px] leading-tight font-semibold tracking-tight ${TONE_TEXT[String(b.tone)] ?? ""}`}>{String(b.value ?? "")}</p>
          {(typeof b.label === "string" || typeof b.change === "string") && (
            <p className="mt-0.5 text-[12px] text-muted">
              {typeof b.label === "string" && b.label}
              {typeof b.change === "string" && <span className={`ml-1.5 font-medium ${/^[-−]/.test(b.change) ? "text-danger" : "text-ok"}`}>{b.change}</span>}
            </p>
          )}
        </div>
      );
    case "badge":
      return (
        <span>
          <Badge text={String(b.text ?? "")} tone={typeof b.tone === "string" ? b.tone : undefined} />
        </span>
      );
    case "icon": {
      const Icon = iconFor(b.name);
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px]">
          <Icon size={16} className="text-accent" />
          {typeof b.label === "string" && b.label}
        </span>
      );
    }
    case "image":
      return <img src={String(b.src)} alt={String(b.alt ?? "")} loading="lazy" referrerPolicy="no-referrer" onClick={() => openLink(typeof b.link === "string" ? b.link : String(b.src))} className="max-h-72 w-full cursor-pointer rounded-xl border border-border object-cover" />;
    case "progress": {
      const v = Number(b.value ?? 0);
      return (
        <div className="flex flex-col gap-1">
          {typeof b.label === "string" && (
            <p className="flex justify-between text-[12px] text-muted">
              <span>{b.label}</span>
              <span>{Math.round(v * 100)} %</span>
            </p>
          )}
          <div className="h-2 overflow-hidden rounded-full bg-field">
            <div className={`h-full rounded-full ${b.tone === "bad" ? "bg-danger" : b.tone === "warn" ? "bg-warm" : b.tone === "good" ? "bg-ok" : "bg-accent"}`} style={{ width: `${Math.round(v * 100)}%` }} />
          </div>
        </div>
      );
    }
    case "list": {
      const items = (b.items as string[]) ?? [];
      const Tag = b.ordered ? "ol" : "ul";
      return (
        <Tag className={`view-bullets flex flex-col gap-1 text-[14px] marker:text-faint`}>
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </Tag>
      );
    }
    case "table":
      return <Table columns={(b.columns as string[]) ?? []} rows={(b.rows as string[][]) ?? []} title={ctx.title} />;
    case "chart":
      return <Chart brick={b} large={ctx.large} />;
    case "timeline": {
      const items = (b.items as { title: string; when?: string; text?: string; done?: boolean }[]) ?? [];
      return (
        <ol className="relative m-0 flex list-none flex-col gap-3 border-l border-border py-0 pr-0 pl-4 [&>li]:m-0 [&>li]:p-0">
          {items.map((t, i) => (
            <li key={i} className="relative">
              <span className={`absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-surface ${t.done ? "bg-ok" : "bg-accent"}`} />
              {t.when && <p className="text-[12px] font-medium text-muted">{t.when}</p>}
              <p className="text-[14px] font-medium">{t.title}</p>
              {t.text && <p className="text-[13px] text-muted">{t.text}</p>}
            </li>
          ))}
        </ol>
      );
    }
    case "button":
      return (
        <span>
          <button
            type="button"
            onClick={() => ctx.act(b)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium ${b.style === "primary" ? "bg-button text-button-text hover:opacity-90" : "border border-border hover:bg-hover"}`}
          >
            {typeof b.copy === "string" && !b.say && <Copy size={13} />}
            {typeof b.open === "string" && !b.say && <ExternalLink size={13} />}
            {String(b.label ?? "OK")}
          </button>
        </span>
      );
    case "choice": {
      const options = (b.options as string[]) ?? [];
      const v = id ? ctx.values[id] ?? b.value : b.value;
      const chosen = Array.isArray(v) ? (v as string[]) : typeof v === "string" ? [v] : [];
      return (
        <div className="flex flex-col gap-1.5">
          {typeof b.label === "string" && <p className="text-[12px] font-medium text-muted">{b.label}</p>}
          <div className="flex flex-wrap gap-1.5">
            {options.map((o) => {
              const on = chosen.includes(o);
              return (
                <button
                  key={o}
                  type="button"
                  aria-pressed={on}
                  onClick={() => id && ctx.set(id, b.multiple ? (on ? chosen.filter((x) => x !== o) : [...chosen, o]) : o)}
                  className={`rounded-full border px-3 py-1 text-[13px] ${on ? "border-accent bg-accent-soft font-medium text-accent" : "border-border hover:bg-hover"}`}
                >
                  {o}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    case "toggle":
    case "checkbox": {
      const on = id ? (ctx.values[id] ?? b.value) === true : b.value === true;
      return (
        <button type="button" role={b.kind === "toggle" ? "switch" : "checkbox"} aria-checked={on} onClick={() => id && ctx.set(id, !on)} className="flex items-center gap-2.5 text-left text-[14px]">
          {b.kind === "toggle" ? (
            <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "border border-border bg-field"}`}>
              <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left] ${on ? "left-[18px]" : "left-0.5"}`} />
            </span>
          ) : (
            <span className="-m-0.5 flex size-[22px] shrink-0 items-center justify-center text-faint">
              <StarCheck done={on} />
            </span>
          )}
          <span className={b.kind === "checkbox" && on ? "text-faint line-through" : ""}>{String(b.label ?? "")}</span>
        </button>
      );
    }
    case "field":
      return (
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-muted">{String(b.label ?? "")}</span>
          <input
            type={String(b.type ?? "text")}
            defaultValue={String((id ? ctx.values[id] : undefined) ?? b.value ?? "")}
            placeholder={typeof b.placeholder === "string" ? b.placeholder : undefined}
            onChange={(e) => id && ctx.typing(id, b.type === "number" ? Number(e.target.value) : e.target.value)}
            onBlur={(e) => id && ctx.set(id, b.type === "number" ? Number(e.target.value) : e.target.value)}
            className="rounded-xl border border-border bg-field px-3 py-2 text-[14px] outline-none focus:border-accent"
          />
        </label>
      );
    case "slider": {
      const v = Number((id ? ctx.values[id] : undefined) ?? b.value ?? b.min ?? 0);
      return (
        <label className="flex flex-col gap-1">
          <span className="flex justify-between text-[12px] font-medium text-muted">
            <span>{String(b.label ?? "")}</span>
            <span className="text-text">
              {v}
              {typeof b.unit === "string" ? ` ${b.unit}` : ""}
            </span>
          </span>
          <input type="range" min={Number(b.min)} max={Number(b.max)} step={Number(b.step)} value={v} onChange={(e) => id && ctx.set(id, Number(e.target.value))} className="accent-[var(--accent)]" />
        </label>
      );
    }
    case "rating": {
      const max = Number(b.max ?? 5);
      const v = Number((id ? ctx.values[id] : undefined) ?? b.value ?? 0);
      return (
        <div className="flex items-center gap-2">
          {typeof b.label === "string" && <span className="text-[13px] text-muted">{b.label}</span>}
          <span className="flex">
            {Array.from({ length: max }, (_, i) => (
              <button key={i} type="button" aria-label={`${i + 1} sur ${max}`} onClick={() => id && ctx.set(id, i + 1)} className="p-0.5 text-warm">
                <Star size={18} fill={i < v ? "currentColor" : "none"} />
              </button>
            ))}
          </span>
        </div>
      );
    }
    default:
      return null;
  }
}

function Disclosure({ brick: b, ctx }: { brick: Brick; ctx: Ctx }) {
  const [open, setOpen] = useState(b.open === true);
  return (
    <div className="rounded-xl border border-border">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[13px] font-medium">
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {String(b.title ?? "Voir le détail")}
      </button>
      {open && (
        <div className="flex flex-col gap-2.5 border-t border-border px-3 py-2.5">
          <Children list={b.children} ctx={ctx} />
        </div>
      )}
    </div>
  );
}

function Tabs({ brick: b, ctx }: { brick: Brick; ctx: Ctx }) {
  const tabs = (b.tabs as { label: string; children: Brick[] }[]) ?? [];
  const [i, setI] = useState(0);
  const tab = tabs[Math.min(i, tabs.length - 1)];
  return (
    <div className="flex flex-col gap-2.5">
      <div role="tablist" className="flex gap-1 overflow-x-auto rounded-full bg-field p-1">
        {tabs.map((t, k) => (
          <button key={k} role="tab" aria-selected={k === i} type="button" onClick={() => setI(k)} className={`shrink-0 rounded-full px-3 py-1 text-[13px] ${k === i ? "bg-surface font-medium shadow-soft" : "text-muted"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab && (
        <div role="tabpanel" className="flex flex-col gap-2.5">
          <Children list={tab.children} ctx={ctx} />
        </div>
      )}
    </div>
  );
}

/**
 * Un tableau, triable d'un clic sur une colonne (les nombres comme des nombres), avec « Ouvrir en grand » et « Copier le
 * tableau » (ticket 47) : ses lignes dans l'ordre affiché. `title` : celui de la vue, pour le tableau ouvert en grand.
 */
export function Table({ columns, rows, title }: { columns: string[]; rows: string[][]; title?: string }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const num = (s: string) => Number(s.replace(/[^\d,.-]/g, "").replace(",", "."));
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const x = a[sort.col] ?? "";
        const y = b[sort.col] ?? "";
        const nx = num(x);
        const ny = num(y);
        return (Number.isFinite(nx) && Number.isFinite(ny) && /\d/.test(x) && /\d/.test(y) ? nx - ny : x.localeCompare(y, "fr")) * sort.dir;
      })
    : rows;
  return (
    <TableTools frame="overflow-x-auto rounded-xl border border-border" title={title || "Tableau"} read={() => ({ head: columns, rows: sorted.map((r) => r.map((text) => ({ text }))) })}>
      <table className="w-full border-collapse text-[13px]">
        {columns.length > 0 && (
          <thead className="bg-field">
            <tr>
              {columns.map((c, i) => (
                <th key={i} className="px-3 py-1.5 text-left font-semibold whitespace-nowrap text-muted">
                  <button type="button" onClick={() => setSort(sort?.col === i ? { col: i, dir: sort.dir === 1 ? -1 : 1 } : { col: i, dir: 1 })} className="hover:text-text">
                    {c}
                    {sort?.col === i ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {sorted.map((r, i) => (
            <tr key={i} className="border-t border-border">
              {r.map((c, k) => (
                <td key={k} className={`px-3 py-1.5 ${k === 0 ? "font-medium" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableTools>
  );
}

/** Un graphique en SVG, sans bibliothèque : barres, lignes, aires ou camembert. */
function Chart({ brick: b, large }: { brick: Brick; large: boolean }) {
  const x = (b.x as string[]) ?? [];
  const series = (b.series as { name: string; values: number[] }[]) ?? [];
  const unit = typeof b.unit === "string" ? ` ${b.unit}` : "";
  const W = large ? 640 : 480;
  const H = large ? 240 : 170;
  const pad = { l: 34, r: 8, t: 10, b: 22 };
  const legend = series.length > 1 || b.chart === "pie";
  if (b.chart === "pie") {
    const values = series[0]?.values ?? [];
    const total = values.reduce((s, v) => s + Math.max(0, v), 0) || 1;
    let angle = -Math.PI / 2;
    const r = H / 2 - 8;
    const cx = H / 2;
    const cy = H / 2;
    return (
      <figure className="flex flex-wrap items-center gap-4">
        <svg viewBox={`0 0 ${H} ${H}`} width={H} height={H} role="img" aria-label={values.map((v, i) => `${x[i] ?? i + 1} : ${v}${unit}`).join(", ")}>
          {values.map((v, i) => {
            const a = (Math.max(0, v) / total) * Math.PI * 2;
            const start = angle;
            angle += a;
            const large2 = a > Math.PI ? 1 : 0;
            const p = (t: number) => `${cx + r * Math.cos(t)} ${cy + r * Math.sin(t)}`;
            return <path key={i} d={values.length === 1 ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0` : `M ${cx} ${cy} L ${p(start)} A ${r} ${r} 0 ${large2} 1 ${p(angle)} Z`} fill={SERIES[i % SERIES.length]} stroke="var(--surface)" strokeWidth={2} />;
          })}
        </svg>
        <figcaption className="flex flex-col gap-1 text-[13px]">
          {values.map((v, i) => (
            <span key={i} className="flex items-center gap-2">
              <span className="size-2.5 rounded-sm" style={{ background: SERIES[i % SERIES.length] }} />
              {x[i] ?? `Part ${i + 1}`} <span className="text-muted">{Math.round((Math.max(0, v) / total) * 100)} %</span>
            </span>
          ))}
        </figcaption>
      </figure>
    );
  }
  const all = series.flatMap((s) => s.values);
  // Des barres partent de zéro ; une courbe épouse ses valeurs, avec un peu d'air.
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const air = (hi - lo || Math.abs(hi) || 1) * 0.15;
  const max = b.chart === "bar" ? Math.max(hi, 0) : hi + air;
  const min = b.chart === "bar" ? Math.min(lo, 0) : lo >= 0 && lo - air < 0 ? 0 : lo - air;
  const span = max - min || 1;
  const n = Math.max(1, ...series.map((s) => s.values.length));
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const xAt = (i: number) => pad.l + (b.chart === "bar" ? (iw / n) * (i + 0.5) : n === 1 ? iw / 2 : (iw / (n - 1)) * i);
  const yAt = (v: number) => pad.t + ih - ((v - min) / span) * ih;
  const ticks = [min, min + span / 2, max];
  const fmt = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10} k` : String(Math.round(v * 10) / 10)).replace(".", ",");
  const every = Math.ceil(n / (large ? 12 : 7));
  return (
    <figure className="flex flex-col gap-1.5">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={series.map((s) => `${s.name} : ${s.values.map((v, i) => `${x[i] ?? i + 1} ${v}${unit}`).join(", ")}`).join(" ; ")}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={yAt(t)} y2={yAt(t)} stroke="var(--border)" strokeDasharray={i === 0 ? undefined : "3 3"} />
            <text x={pad.l - 6} y={yAt(t) + 4} textAnchor="end" fontSize={10} fill="var(--faint)">
              {fmt(t)}
            </text>
          </g>
        ))}
        {x.map((label, i) =>
          i % every === 0 ? (
            <text key={i} x={xAt(i)} y={H - 6} textAnchor="middle" fontSize={10} fill="var(--muted)">
              {label}
            </text>
          ) : null,
        )}
        {b.chart === "bar"
          ? series.map((s, k) =>
              s.values.map((v, i) => {
                const bw = Math.max(3, (iw / n / series.length) * 0.7);
                const bx = xAt(i) - (bw * series.length) / 2 + k * bw;
                return <rect key={`${k}-${i}`} x={bx} y={Math.min(yAt(v), yAt(0))} width={bw - 1} height={Math.abs(yAt(0) - yAt(v))} rx={2} fill={SERIES[k % SERIES.length]}><title>{`${x[i] ?? i + 1} : ${v}${unit}`}</title></rect>;
              }),
            )
          : series.map((s, k) => {
              const d = s.values.map((v, i) => `${i ? "L" : "M"} ${xAt(i)} ${yAt(v)}`).join(" ");
              return (
                <g key={k}>
                  {b.chart === "area" && <path d={`${d} L ${xAt(s.values.length - 1)} ${yAt(min)} L ${xAt(0)} ${yAt(min)} Z`} fill={SERIES[k % SERIES.length]} opacity={0.15} />}
                  <path d={d} fill="none" stroke={SERIES[k % SERIES.length]} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
                  {s.values.map((v, i) => (
                    <circle key={i} cx={xAt(i)} cy={yAt(v)} r={2.6} fill={SERIES[k % SERIES.length]}>
                      <title>{`${x[i] ?? i + 1} : ${v}${unit}`}</title>
                    </circle>
                  ))}
                </g>
              );
            })}
      </svg>
      {legend && (
        <figcaption className="flex flex-wrap gap-3 text-[12px] text-muted">
          {series.map((s, k) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ background: SERIES[k % SERIES.length] }} />
              {s.name || `Série ${k + 1}`}
            </span>
          ))}
        </figcaption>
      )}
    </figure>
  );
}
