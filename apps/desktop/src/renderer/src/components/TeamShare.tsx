import { Check, Loader2, Pause, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MASTER_ID, type Conversation } from "@shared/types";
import { scheduleText } from "@shared/schedule";
import { routineSchedule, type TeamExportApp, type TeamExportPreview } from "@shared/teamFile";
import { useAgents } from "../lib/agents";
import { BrandLogo } from "../lib/brands";
import { useConnections } from "../lib/connections";
import { isIOS } from "../lib/platform";
import { AgentAvatar } from "./AgentAvatar";
import { Modal, ipcError } from "./Modal";
import { appName, catalogApp, list, Part, previewAgent } from "./TeamsDialog";

/**
 * « Partager l'équipe… » (ticket 18) : ce que contient le fichier, ce qui n'y est jamais, ce qu'il faut vérifier avant
 * de le partager (un secret est toujours retiré, une donnée personnelle l'est sauf « Garder »), les applications à
 * cocher, puis « Enregistrer le fichier » : dans Téléchargements sur le Mac, la feuille de partage sur iPhone.
 */
export function TeamShare({ group, onBack, onClose }: { group: Conversation; onBack: () => void; onClose: () => void }) {
  const agents = useAgents();
  const connections = useConnections();
  const [preview, setPreview] = useState<TeamExportPreview | null>(null);
  const [keep, setKeep] = useState<string[]>([]);
  const [apps, setApps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    connections?.load();
    void window.orion.teams.exportPreview(group.id).then(
      (p) => {
        setPreview(p);
        setApps(p.apps.filter((a) => a.checked).map((a) => a.toolkit));
      },
      (e) => setError(ipcError(e)),
    );
  }, [group.id]);

  // Les applications à cocher : celles que l'équipe d'origine demandait, puis celles que tu as connectées.
  const choices = useMemo<TeamExportApp[]>(() => {
    const suggested = preview?.apps ?? [];
    const yours = (connections?.accounts ?? [])
      .filter((a) => a.status === "active" && !suggested.some((s) => s.toolkit === a.toolkit))
      .map((a) => a.toolkit)
      .filter((toolkit, i, all) => all.indexOf(toolkit) === i)
      .map((toolkit) => ({ toolkit, name: toolkit, why: "", checked: false }));
    return [...suggested, ...yours];
  }, [preview, connections?.accounts]);

  const team = preview?.team;
  const master = agents.find((a) => a.id === MASTER_ID);
  const nameOf = (key: string) => (key === "orion" ? (master?.name ?? "Orion") : (team?.agents.find((a) => a.key === key)?.name ?? key));
  const secrets = preview?.findings.filter((f) => f.secret) ?? [];
  const personal = preview?.findings.filter((f) => !f.secret) ?? [];
  const toggle = (items: string[], id: string) => (items.includes(id) ? items.filter((x) => x !== id) : [...items, id]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      setSaved((await window.orion.teams.export(group.id, { keep, apps })).saved);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Partager l'équipe" subtitle={`« ${group.title} », en un fichier que tu peux envoyer à un proche.`} onClose={busy ? undefined : onClose} onBack={busy ? undefined : onBack} width="max-w-xl">
      {!preview && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Préparation…
        </p>
      )}
      {team && (
        <>
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-field px-3.5 py-2.5 text-[13px] text-muted">
            <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden />
            Jamais dans le fichier : tes conversations, ce que tes agents ont retenu, tes documents, tes comptes connectés, tes clés.
          </p>

          <Part title="Ce que contient le fichier">
            {team.agents.map((a) => (
              <div key={a.key} className="flex items-start gap-3 px-4 py-3">
                <AgentAvatar agent={previewAgent(`share-${a.key}`, a.name, a.color)} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{a.name}</p>
                  {a.role && <p className="text-[13px] text-muted">{a.role}</p>}
                  {a.instructions && (
                    <details className="mt-1 text-[12px]">
                      <summary className="cursor-pointer text-accent">Voir sa mission</summary>
                      <p className="selectable mt-1 whitespace-pre-line text-muted">{a.instructions}</p>
                    </details>
                  )}
                </div>
              </div>
            ))}
            {team.group && (
              <div className="px-4 py-3">
                <p className="text-[14px] font-medium">Le groupe « {team.group.name} »</p>
                <p className="text-[13px] text-muted">Avec {list(team.group.members.map(nameOf))}</p>
                {team.brief && (
                  <details className="mt-1 text-[12px]">
                    <summary className="cursor-pointer text-accent">Voir les consignes partagées</summary>
                    <p className="selectable mt-1 whitespace-pre-line text-muted">{team.brief}</p>
                  </details>
                )}
              </div>
            )}
            {team.routines.map((r) => (
              <div key={r.key} className="flex items-start gap-3 px-4 py-3">
                <Pause size={15} className="mt-0.5 shrink-0 text-faint" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{r.name}</p>
                  <p className="text-[13px] text-muted">
                    {scheduleText(routineSchedule(r.schedule), null)} · {nameOf(r.agent)} · arrivera en pause
                  </p>
                </div>
              </div>
            ))}
          </Part>

          {choices.length > 0 && (
            <Part title="Les applications qu'il faudra connecter">
              {choices.map((app) => {
                const known = catalogApp(connections?.catalog, app.toolkit);
                const on = apps.includes(app.toolkit);
                return (
                  <label key={app.toolkit} className="flex cursor-pointer items-center gap-3 px-4 py-2.5">
                    <input type="checkbox" checked={on} onChange={() => setApps((all) => toggle(all, app.toolkit))} className="size-4 shrink-0 accent-[var(--accent)]" />
                    <BrandLogo brand={app.toolkit} name={appName(app, known)} src={known?.logo} size={24} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px]">{appName(app, known)}</span>
                      {app.why && <span className="block text-[12px] text-muted">{app.why}</span>}
                    </span>
                  </label>
                );
              })}
            </Part>
          )}

          {(secrets.length > 0 || personal.length > 0) && (
            <Part title="À vérifier avant de partager">
              {secrets.map((f) => (
                <p key={f.id} className="px-4 py-2.5 text-[13px]">
                  {f.label} : {f.kind}
                  <span className="text-muted"> · toujours retiré{feminine(f.kind)}</span>
                </p>
              ))}
              {personal.map((f) => {
                const kept = keep.includes(f.id);
                return (
                  <div key={f.id} className="flex items-center gap-3 px-4 py-2.5">
                    <p className="min-w-0 flex-1 text-[13px]">
                      {f.label} : {f.kind}
                      {f.excerpt && <span className="text-muted"> ({f.excerpt})</span>}
                      <span className={kept ? "text-warn-text" : "text-muted"}>
                        {" "}
                        · {kept ? "gardé" : "retiré"}
                        {feminine(f.kind)}
                      </span>
                    </p>
                    <button onClick={() => setKeep((all) => toggle(all, f.id))} className="shrink-0 rounded-full border border-border px-3 py-1 text-[12px] font-medium hover:bg-hover">
                      {kept ? "Retirer" : "Garder"}
                    </button>
                  </div>
                );
              })}
            </Part>
          )}
        </>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      {saved !== undefined && (
        <p className="mt-4 flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> {saved ? `Enregistré dans Téléchargements : ${saved}` : "Le fichier est prêt."}
        </p>
      )}
      <div className="mt-5 flex items-center justify-end gap-2">
        <button onClick={onBack} disabled={busy} className="rounded-xl px-3.5 py-2 text-[14px] font-medium text-muted hover:text-text disabled:opacity-40">
          Retour
        </button>
        <button onClick={() => void save()} disabled={busy || !team} className="send-button flex items-center gap-1.5 rounded-xl px-4 py-2 text-[14px] font-medium disabled:opacity-50">
          {busy && <Loader2 size={15} className="animate-spin" />}
          {isIOS ? "Partager le fichier" : "Enregistrer le fichier"}
        </button>
      </div>
    </Modal>
  );
}

/** « une adresse e-mail » : retirée ; « un mot de passe » : retiré. */
const feminine = (kind: string) => (kind.startsWith("une ") ? "e" : "");
