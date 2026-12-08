import { Check, ChevronDown, ChevronRight, Loader2, Pencil, Plus, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CatalogApp, ConnectedApp } from "@shared/types";
import { BrandLogo } from "../lib/brands";
import { usePhoneLayout } from "../lib/platform";
import { Menu, MenuItem } from "./Menu";
import { Modal, fieldClass, ipcError } from "./Modal";

/**
 * Les applications connectées (docs/connecteurs.md). Le catalogue et les comptes viennent de ton serveur, en une seconde,
 * sans passer par l'agent (`src/main/account.ts`). « Connecter » ouvre directement l'autorisation dans le navigateur, au
 * nom d'OrionSpace ; la fenêtre relit les comptes toutes les 2 secondes jusqu'à voir le nouveau, et au retour dans l'app.
 * Plusieurs comptes par application : chacun a un nom (« Perso », « Travail »), que l'agent utilise pour choisir.
 *
 * Trois vues : l'accueil (la recherche, les catégories, les plus utilisées), la page d'une application (ses comptes) et
 * « Mes applications » (celles qui ont un compte). Un clic sur une ligne ouvre sa page ; son bouton « Connecter »
 * connecte tout de suite.
 */

/** L'ordre des catégories (celui de compte.orionspace.app, `src/toolkits.ts`). */
const CATEGORIES = ["Communication", "Agenda", "Documents", "Projets et tâches", "Ventes et support", "Commerce et paiements", "Design et médias", "Données et suivi", "Développement", "Autres"];
/** Une autorisation en cours est suivie 10 minutes au plus (la durée du lien). */
const POLL_MS = 2000;
/**
 * Le serveur en propose plus d'un millier, des plus utilisées aux moins utilisées : l'accueil en montre quelques-unes
 * par catégorie, une catégorie ou une recherche en montre tant à la fois, puis « Afficher plus ».
 */
const PER_SECTION = 6;
const PAGE = 60;
/** Les catégories en pastilles sur Mac ; les autres sont sous « Plus ». Sur iPhone, toutes, en ligne qui défile. */
const CHIPS = 4;
/** La fenêtre garde la même hauteur d'une vue à l'autre, sur Mac. */
const BODY = "min-h-[min(600px,62vh)] phone:min-h-0";

type Waiting = { id: string; toolkit: string; until: number };
type View = { kind: "home" } | { kind: "mine" } | { kind: "app"; toolkit: string; from: "home" | "mine" };
type Tone = "ok" | "wait" | "warn";

const STATUS: Record<ConnectedApp["status"], { label: string; tone: Tone }> = {
  active: { label: "Connecté", tone: "ok" },
  pending: { label: "En attente", tone: "wait" },
  failed: { label: "N'a pas abouti", tone: "warn" },
  expired: { label: "À reconnecter", tone: "warn" },
};

const toneColor = (tone: Tone) => (tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--danger)" : "var(--muted)");

function StatusChip({ status }: { status: ConnectedApp["status"] }) {
  const { label, tone } = STATUS[status];
  const color = toneColor(tone);
  return (
    <span className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
      {tone === "ok" && <Check size={11} strokeWidth={3} />}
      {label}
    </span>
  );
}

/** Sous le nom : ce qu'Orion en fait (en français), sinon comment on s'y connecte. */
function subtitle(app: CatalogApp): string {
  if (app.auth === "key") return app.hint ? `${app.hint} · avec une clé API` : "Avec une clé API";
  return app.hint || "Avec ton compte";
}

/** L'état d'une application, d'après ses comptes : ce qui demande d'agir passe devant. */
function summary(list: ConnectedApp[]): { label: string; tone: Tone } {
  if (list.some((a) => a.status === "expired" || a.status === "failed")) return { label: "À reconnecter", tone: "warn" };
  const active = list.filter((a) => a.status === "active").length;
  if (active === 0) return { label: "En attente", tone: "wait" };
  return { label: active === 1 ? "Connecté" : `${active} comptes`, tone: "ok" };
}

const pill = "flex shrink-0 items-center gap-1.5 rounded-full bg-field px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-40";
const chip = (active: boolean) => `flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-[13px] font-medium ${active ? "bg-button text-button-text" : "bg-field text-text hover:bg-hover"}`;

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </section>
  );
}

/** Les logos des applications connectées, les uns sur les autres. */
function LogoStack({ toolkits, nameOf, logoOf }: { toolkits: string[]; nameOf: (t: string) => string; logoOf: (t: string) => string | undefined }) {
  return (
    <span className="flex">
      {toolkits.map((toolkit, i) => (
        <span key={toolkit} className="rounded-[9px] ring-2 ring-surface" style={{ marginLeft: i === 0 ? 0 : -8, zIndex: toolkits.length - i }}>
          <BrandLogo brand={toolkit} name={nameOf(toolkit)} src={logoOf(toolkit)} size={24} />
        </span>
      ))}
    </span>
  );
}

/** `initialQuery` : la recherche remplie à l'ouverture (une carte « Connecter » d'une application que le serveur ne propose pas). */
export function AppsDialog({ initialQuery, onClose }: { initialQuery?: string; onClose: () => void }) {
  const phone = usePhoneLayout();
  const [catalog, setCatalog] = useState<CatalogApp[] | null>(null);
  const [accounts, setAccounts] = useState<ConnectedApp[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** L'application ou le compte qui attend une réponse du serveur. */
  const [busy, setBusy] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [view, setView] = useState<View>({ kind: "home" });
  const [query, setQuery] = useState(initialQuery ?? "");
  /** La catégorie choisie en pastille ; null : toutes. */
  const [category, setCategory] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const waitingRef = useRef<Waiting | null>(null);
  waitingRef.current = waiting;
  const top = useRef<HTMLDivElement>(null);

  const refreshAccounts = useCallback(async () => {
    try {
      const next = await window.orion.apps.accounts();
      setAccounts(next);
      const current = waitingRef.current;
      if (current) {
        const done = next.find((a) => a.id === current.id);
        // Actif, ou l'autorisation n'a pas abouti : on arrête d'attendre. Disparu : le lien a été abandonné.
        if (!done || done.status !== "pending" || Date.now() > current.until) setWaiting(null);
      }
    } catch (e) {
      setError(ipcError(e));
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [apps, connected] = await Promise.all([window.orion.apps.catalog(), window.orion.apps.accounts()]);
      setCatalog(apps);
      setAccounts(connected);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Pendant une autorisation : on relit les comptes toutes les 2 secondes, et dès le retour dans l'app.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refreshAccounts(), POLL_MS);
    const onFocus = () => void refreshAccounts();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [waiting, refreshAccounts]);

  // Une autre vue, une autre catégorie : on repart du haut, avec la première page.
  useEffect(() => {
    top.current?.scrollIntoView({ block: "start" });
  }, [view, category]);
  useEffect(() => setLimit(PAGE), [query, category]);

  const connect = async (toolkit: string, options?: { alias?: string; replace?: string }) => {
    setBusy(options?.replace ?? toolkit);
    setError(null);
    try {
      const { id, expiresAt } = await window.orion.apps.connect(toolkit, options);
      setWaiting({ id, toolkit, until: Math.min(expiresAt, Date.now() + 10 * 60_000) });
      await refreshAccounts();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (account: ConnectedApp, name: string) => {
    if (!confirm(`Déconnecter ${account.alias ?? name}${account.identity ? ` (${account.identity})` : ""} ? Orion n'y aura plus accès.`)) return;
    setBusy(account.id);
    setError(null);
    try {
      await window.orion.apps.remove(account.id);
      if (waitingRef.current?.id === account.id) setWaiting(null);
      await refreshAccounts();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const rename = async () => {
    if (!renaming) return;
    const alias = renaming.value.trim();
    if (!alias) return setRenaming(null);
    setBusy(renaming.id);
    setError(null);
    try {
      const renamed = await window.orion.apps.rename(renaming.id, alias);
      setAccounts((list) => list?.map((a) => (a.id === renamed.id ? renamed : a)) ?? list);
      setRenaming(null);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const byToolkit = useMemo(() => new Map((catalog ?? []).map((app) => [app.toolkit, app])), [catalog]);
  /** Les comptes de chaque application, dans l'ordre où ils ont été connectés. */
  const mine = useMemo(() => {
    const groups = new Map<string, ConnectedApp[]>();
    for (const account of accounts ?? []) groups.set(account.toolkit, [...(groups.get(account.toolkit) ?? []), account]);
    return groups;
  }, [accounts]);
  const categories = useMemo(() => {
    const present = new Set((catalog ?? []).map((app) => app.category));
    const rank = (c: string) => (CATEGORIES.includes(c) ? CATEGORIES.indexOf(c) : CATEGORIES.length);
    return [...present].sort((a, b) => rank(a) - rank(b));
  }, [catalog]);
  const words = query.trim().toLocaleLowerCase("fr");
  /** Une recherche ou une catégorie : la liste à plat, des plus utilisées aux moins utilisées. */
  const listed = useMemo(() => {
    if (!words && !category) return null;
    return (catalog ?? []).filter((app) => (!category || app.category === category) && (!words || `${app.name} ${app.toolkit} ${app.hint} ${app.category}`.toLocaleLowerCase("fr").includes(words)));
  }, [catalog, words, category]);

  const nameOf = (toolkit: string) => byToolkit.get(toolkit)?.name ?? toolkit;
  const logoOf = (toolkit: string) => byToolkit.get(toolkit)?.logo;
  const outdated = error?.includes("mis à jour");
  const open = (toolkit: string) => setView({ kind: "app", toolkit, from: view.kind === "mine" ? "mine" : "home" });

  /** Une application dans une liste : la ligne ouvre sa page, le bouton la connecte tout de suite. */
  const row = (app: CatalogApp) => {
    const list = mine.get(app.toolkit) ?? [];
    const state = list.length > 0 ? summary(list) : null;
    return (
      <li key={app.toolkit} className="flex items-center gap-2 rounded-2xl pr-1 hover:bg-hover">
        <button onClick={() => open(app.toolkit)} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2 text-left">
          <BrandLogo brand={app.toolkit} name={app.name} src={app.logo} size={44} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium">{app.name}</span>
            <span className="block truncate text-[12.5px] text-muted">{subtitle(app)}</span>
          </span>
        </button>
        {state ? (
          <button onClick={() => open(app.toolkit)} className="flex shrink-0 items-center gap-1 px-2 text-[13px] font-medium" style={{ color: toneColor(state.tone) }}>
            {state.tone === "ok" && <Check size={14} strokeWidth={2.5} />}
            {state.label}
          </button>
        ) : (
          <button onClick={() => void connect(app.toolkit)} disabled={busy !== null} className={pill}>
            {busy === app.toolkit && <Loader2 size={13} className="animate-spin" />}
            Connecter
          </button>
        )}
      </li>
    );
  };
  const grid = (apps: CatalogApp[]) => <ul className="grid grid-cols-2 gap-x-3 gap-y-1 phone:grid-cols-1">{apps.map(row)}</ul>;

  const status = (
    <>
      {loading && (
        <p className="mt-3 flex items-center gap-1.5 text-[12px] text-faint">
          <Loader2 size={12} className="animate-spin" /> Chargement de tes applications…
        </p>
      )}
      {error && <p className={`mt-3 text-[13px] ${outdated ? "text-muted" : "text-danger"}`}>{error}</p>}
      {waiting && (
        <div className="mt-3 flex items-center gap-2 rounded-2xl border border-border px-3 py-2.5 text-[13px]">
          <Loader2 size={14} className="shrink-0 animate-spin text-muted" />
          <span className="min-w-0 flex-1">
            {byToolkit.get(waiting.toolkit)?.auth === "key"
              ? `Colle ta clé ${nameOf(waiting.toolkit)} dans la page qui vient de s'ouvrir, puis reviens ici : Orion le verra tout seul.`
              : `Autorise ${nameOf(waiting.toolkit)} dans ton navigateur, puis reviens ici : Orion le verra tout seul.`}
          </span>
          <button onClick={() => setWaiting(null)} className="shrink-0 rounded-full p-1 text-muted hover:bg-hover" aria-label="Ne plus attendre">
            <X size={14} />
          </button>
        </div>
      )}
    </>
  );

  // ---------------------------------------------------------------- La page d'une application

  if (view.kind === "app") {
    const app = byToolkit.get(view.toolkit);
    const name = nameOf(view.toolkit);
    const list = mine.get(view.toolkit) ?? [];
    return (
      <Modal title={view.from === "mine" ? "Mes applications" : "Applications"} onBack={() => setView({ kind: view.from })} onClose={onClose} width="max-w-[880px]">
        <div ref={top} className={BODY}>
          {status}
          <div className="mt-4 flex items-center gap-4">
            <BrandLogo brand={view.toolkit} name={name} src={app?.logo} size={60} />
            <div className="min-w-0 flex-1">
              <p className="text-[19px] font-semibold">{name}</p>
              {app && <p className="mt-0.5 text-[13px] text-muted">{app.category}</p>}
            </div>
            {app && list.length === 0 && (
              <button onClick={() => void connect(view.toolkit)} disabled={busy !== null} className="send-button flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40">
                {busy === view.toolkit && <Loader2 size={13} className="animate-spin" />}
                Connecter
              </button>
            )}
          </div>
          {app?.hint && <p className="mt-4 text-[14px]">{app.hint}.</p>}

          <h3 className="mt-6 mb-2 text-[13px] font-medium text-muted">Comptes</h3>
          <div className="rounded-2xl border border-border">
            <ul className="divide-y divide-border">
              {list.map((account) => (
                <li key={account.id} className="flex min-h-12 items-center gap-2 px-3.5 py-2">
                  {renaming?.id === account.id ? (
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void rename();
                      }}
                    >
                      <input
                        autoFocus
                        value={renaming.value}
                        maxLength={40}
                        onChange={(e) => setRenaming({ id: account.id, value: e.target.value })}
                        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(null))}
                        className={fieldClass("mt-0 h-8 py-1 text-[13px]")}
                        aria-label="Nom du compte"
                      />
                      <button disabled={busy !== null} className="send-button shrink-0 rounded-full px-3 py-1 text-[12px] font-medium disabled:opacity-40">
                        OK
                      </button>
                    </form>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1">
                          <span className="truncate text-[14px] font-medium">{account.alias ?? name}</span>
                          {account.status === "active" && (
                            <button
                              onClick={() => setRenaming({ id: account.id, value: account.alias ?? "" })}
                              disabled={busy !== null}
                              className="shrink-0 rounded-full p-1 text-faint hover:bg-hover hover:text-text disabled:opacity-40"
                              aria-label={`Renommer ${account.alias ?? name}`}
                              title="Renommer"
                            >
                              <Pencil size={12} />
                            </button>
                          )}
                        </span>
                        {account.identity && <span className="block truncate text-[12.5px] text-muted">{account.identity}</span>}
                      </span>
                      <StatusChip status={account.status} />
                      {(account.status === "expired" || account.status === "failed") && app && (
                        <button
                          onClick={() => void connect(view.toolkit, { replace: account.id, ...(account.alias ? { alias: account.alias } : {}) })}
                          disabled={busy !== null}
                          className="send-button shrink-0 rounded-full px-3 py-1 text-[12px] font-medium disabled:opacity-40"
                        >
                          {busy === account.id ? <Loader2 size={12} className="animate-spin" /> : "Reconnecter"}
                        </button>
                      )}
                      <button
                        onClick={() => void remove(account, name)}
                        disabled={busy !== null}
                        className="shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted hover:text-danger disabled:opacity-40"
                      >
                        {busy === account.id && account.status !== "expired" ? <Loader2 size={12} className="animate-spin" /> : account.status === "pending" ? "Annuler" : "Déconnecter"}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            {app ? (
              <button
                onClick={() => void connect(view.toolkit)}
                disabled={busy !== null}
                className={`flex w-full items-center gap-2 px-3.5 py-3 text-left text-[13.5px] font-medium text-muted hover:text-text disabled:opacity-40 ${list.length > 0 ? "border-t border-border" : ""}`}
              >
                {busy === view.toolkit ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                {list.length > 0 ? "Ajouter un autre compte" : "Connecter un compte"}
              </button>
            ) : (
              list.length === 0 && <p className="px-3.5 py-3 text-[13px] text-muted">Cette application n'est plus proposée.</p>
            )}
          </div>
          {list.length > 1 && <p className="mt-2 text-[12.5px] text-muted">Orion choisit le compte par son nom : dis-lui « avec Perso » ou « avec Travail ».</p>}

          {app && (
            <>
              <h3 className="mt-6 mb-2 text-[13px] font-medium text-muted">Informations</h3>
              <dl className="divide-y divide-border rounded-2xl border border-border text-[13.5px]">
                <div className="flex gap-4 px-3.5 py-2.5">
                  <dt className="text-muted">Catégorie</dt>
                  <dd className="ml-auto text-right">{app.category}</dd>
                </div>
                <div className="flex gap-4 px-3.5 py-2.5">
                  <dt className="shrink-0 text-muted">Connexion</dt>
                  <dd className="ml-auto text-right">{app.auth === "key" ? "Avec ta clé API, sur une page d'OrionSpace" : `Sur le site de ${name}, au nom d'OrionSpace`}</dd>
                </div>
                <div className="flex gap-4 px-3.5 py-2.5">
                  <dt className="shrink-0 text-muted">Comptes</dt>
                  <dd className="ml-auto text-right">Plusieurs possibles, chacun avec son nom</dd>
                </div>
              </dl>
            </>
          )}
        </div>
      </Modal>
    );
  }

  // ---------------------------------------------------------------- Mes applications

  if (view.kind === "mine") {
    return (
      <Modal title="Mes applications" onBack={() => setView({ kind: "home" })} onClose={onClose} width="max-w-[880px]">
        <div ref={top} className={BODY}>
          {status}
          {mine.size === 0 ? (
            <p className="mt-4 text-[13px] text-muted">Aucune application connectée pour l'instant.</p>
          ) : (
            <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 phone:grid-cols-1">
              {[...mine.entries()].map(([toolkit, list]) => {
                const state = summary(list);
                // Un compte : son adresse ; plusieurs : leurs noms (« Perso, Travail »).
                const detail = list.length === 1 ? (list[0].identity ?? list[0].alias ?? "") : list.map((a) => a.alias ?? nameOf(toolkit)).join(", ");
                return (
                  <li key={toolkit}>
                    <button onClick={() => open(toolkit)} className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-hover">
                      <BrandLogo brand={toolkit} name={nameOf(toolkit)} src={logoOf(toolkit)} size={44} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{nameOf(toolkit)}</span>
                        <span className="block truncate text-[12.5px] text-muted">{detail}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium" style={{ color: toneColor(state.tone) }}>
                        {state.tone === "ok" && <Check size={14} strokeWidth={2.5} />}
                        {state.label}
                      </span>
                      <ChevronRight size={15} className="shrink-0 text-faint" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>
    );
  }

  // ---------------------------------------------------------------- L'accueil

  const connected = [...mine.keys()];
  const chips = phone ? categories : categories.slice(0, CHIPS);
  const rest = phone ? [] : categories.slice(CHIPS);
  const shown = listed?.slice(0, limit) ?? [];

  return (
    <Modal title="Applications" subtitle="Orion s'en sert pour toi. Tu te connectes sur leur site, au nom d'OrionSpace : jamais de mot de passe." onClose={onClose} width="max-w-[880px]">
      <div ref={top} className={BODY}>
        <div className="mt-4 flex items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-field px-3.5 py-2">
            <Search size={15} className="shrink-0 text-faint" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={phone ? "Rechercher" : "Rechercher une application"} className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint" />
            {query && (
              <button onClick={() => setQuery("")} className="shrink-0 rounded-full p-0.5 text-faint hover:text-text" aria-label="Effacer la recherche">
                <X size={14} />
              </button>
            )}
          </label>
          {connected.length > 0 && (
            <button
              onClick={() => setView({ kind: "mine" })}
              aria-label={`Mes applications : ${connected.length} connectée${connected.length > 1 ? "s" : ""}`}
              className="flex shrink-0 items-center gap-2 rounded-full py-1.5 pr-2 pl-1.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text"
            >
              <LogoStack toolkits={connected.slice(0, phone ? 3 : 4)} nameOf={nameOf} logoOf={logoOf} />
              {phone ? connected.length : `${connected.length} connectée${connected.length > 1 ? "s" : ""}`}
              <ChevronRight size={15} />
            </button>
          )}
          {!phone && (
            <button onClick={() => void load()} disabled={loading || busy !== null} className="shrink-0 rounded-full p-2 text-faint hover:bg-hover hover:text-text disabled:opacity-40" aria-label="Actualiser" title="Actualiser">
              <RefreshCw size={14} />
            </button>
          )}
        </div>

        {categories.length > 1 && (
          <div className={`mt-3 flex items-center gap-2 ${phone ? "-mx-5 overflow-x-auto px-5 [scrollbar-width:none]" : ""}`}>
            <button onClick={() => setCategory(null)} className={chip(category === null)}>
              Tout
            </button>
            {chips.map((c) => (
              <button key={c} onClick={() => setCategory(c)} className={chip(category === c)}>
                {c}
              </button>
            ))}
            {rest.length > 0 && (
              <div className="relative">
                <button onClick={() => setMore(true)} className={chip(category !== null && rest.includes(category))}>
                  {category !== null && rest.includes(category) ? category : "Plus"} <ChevronDown size={14} />
                </button>
                {more && (
                  <Menu onClose={() => setMore(false)} className="top-10 left-0" label="Catégories">
                    {rest.map((c) => (
                      <MenuItem
                        key={c}
                        label={c}
                        active={category === c}
                        onClick={() => {
                          setCategory(c);
                          setMore(false);
                        }}
                      />
                    ))}
                  </Menu>
                )}
              </div>
            )}
          </div>
        )}

        {status}

        {listed ? (
          <section className="mt-5">
            {listed.length === 0 ? (
              <p className="text-[13px] text-muted">Aucune application ne correspond.</p>
            ) : (
              <>
                <p className="mb-2 text-[12.5px] text-muted">
                  {listed.length} application{listed.length > 1 ? "s" : ""}
                  {category ? ` · ${category}` : ""}, des plus utilisées aux moins utilisées
                </p>
                {grid(shown)}
                {listed.length > shown.length && (
                  <button onClick={() => setLimit((n) => n + PAGE)} className={`${pill} mx-auto mt-3`}>
                    Afficher plus <span className="text-faint">· {listed.length - shown.length}</span>
                  </button>
                )}
              </>
            )}
          </section>
        ) : (
          catalog &&
          catalog.length > 0 && (
            <>
              <Section title="Les plus utilisées">{grid(catalog.filter((app) => !mine.has(app.toolkit)).slice(0, PER_SECTION))}</Section>
              {categories.map((c) => {
                const apps = catalog.filter((app) => app.category === c);
                return (
                  <Section
                    key={c}
                    title={c}
                    action={
                      apps.length > PER_SECTION && (
                        <button onClick={() => setCategory(c)} className="rounded-full px-2 py-0.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text">
                          Tout afficher · {apps.length}
                        </button>
                      )
                    }
                  >
                    {grid(apps.slice(0, PER_SECTION))}
                  </Section>
                );
              })}
            </>
          )
        )}

        {catalog && catalog.length === 0 && !error && <p className="mt-4 text-[13px] text-muted">Aucune application n'est encore proposée sur ton serveur.</p>}
      </div>
    </Modal>
  );
}
