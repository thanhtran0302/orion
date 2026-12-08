import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { AGENT_COLORS, type Agent, type AgentColor, type AgentInput, type AgentVoice, type TestResult } from "@shared/types";
import { AgentVoiceFields } from "./AgentVoice";
import { COLOR_GRADIENTS, COLOR_NAMES, confirmRemoveAgent } from "../lib/agents";
import { useSkills } from "../lib/skills";
import { AgentAvatar } from "./AgentAvatar";
import { AgentMemoryPanel } from "./AgentMemory";
import { AgentMailTab } from "./AgentMailTab";
import { useAgentMail } from "../lib/agentMail";
import { LessonsPanel } from "./Lessons";
import { LibraryPanel } from "./LibraryPanel";
import { Modal, inputClass, fieldClass, ipcError, labelClass } from "./Modal";
import { SkillChooser } from "./SkillDialogs";
import { AgentTrust } from "./TrustPicker";
import { JournalList } from "./TrustSettings";
import { useTrust } from "../lib/trust";
import { thatName } from "@shared/text";

type Props = {
  agent?: Agent;
  onClose: () => void;
  onSaved: (agent: Agent) => void;
  onRemoved?: (agent: Agent) => void;
  /** L'onglet ouvert d'abord (« Bibliothèque de Léa », dans le menu de la conversation). */
  initialTab?: AgentTab;
  /** Bibliothèque : « Ouvrir la conversation à cet endroit ». */
  onOpenAt?: (conversationId: string, messageId: string) => void;
};

type Fields = Pick<Agent, "name" | "role" | "instructions" | "color">;
type Tab = "identity" | "instructions" | "skills" | "memory" | "library" | "trust" | "mail" | "advanced";
export type AgentTab = Tab;

/**
 * Gérer un agent, en onglets : identité (prénom, rôle, couleur), instructions, savoir-faire (si le serveur a une
 * bibliothèque), mémoire sur le serveur, et en option un profil Hermes dédié. Orion, l'agent maître : ses instructions,
 * ses savoir-faire et sa mémoire.
 */
export function AgentDialog({ agent, onClose, onSaved, onRemoved, initialTab, onOpenAt }: Props) {
  const master = agent?.master === true;
  const library = useSkills();
  // Les niveaux de confiance (ticket 7) : ce qu'il peut faire sans te demander, et ce qu'il a fait.
  const trust = useTrust().available;
  // Sa propre adresse mail (ticket #50), Orion compris : seulement si le serveur en donne (« agent-mail »).
  const mail = useAgentMail().available;
  const [history, setHistory] = useState(false);
  const tabs: { id: Tab; label: string }[] = [
    ...(master ? [] : [{ id: "identity" as const, label: "Identité" }]),
    { id: "instructions", label: "Instructions" },
    ...(library.available ? [{ id: "skills" as const, label: "Savoir-faire" }] : []),
    ...(agent ? [{ id: "memory" as const, label: "Mémoire" }] : []),
    ...(agent ? [{ id: "library" as const, label: "Bibliothèque" }] : []),
    ...(agent && trust ? [{ id: "trust" as const, label: "Confiance" }] : []),
    ...(agent && mail ? [{ id: "mail" as const, label: "Courrier" }] : []),
    ...(master ? [] : [{ id: "advanced" as const, label: "Avancé" }]),
  ];
  const [tab, setTab] = useState<Tab>(tabs.find((t) => t.id === initialTab)?.id ?? tabs[0].id);
  // « Courrier » demandé (« Son adresse », depuis la boîte) avant que le service ait dit « agent-mail » : il s'ouvre dès qu'il le dit.
  useEffect(() => {
    if (initialTab === "mail" && mail) setTab("mail");
  }, [initialTab, mail]);
  /** Les onglets où rien ne s'enregistre : « Fermer », sans « Enregistrer ». */
  const browsing = tab === "memory" || tab === "library" || tab === "trust" || tab === "mail";
  const [input, setInput] = useState<Fields>({
    name: agent?.name ?? "",
    role: agent?.role ?? "",
    instructions: agent?.instructions ?? "",
    color: agent?.color ?? AGENT_COLORS[(Math.random() * AGENT_COLORS.length) | 0],
  });
  // Profil dédié : gardé à part, la clé ne sert qu'à l'envoi et ne revient jamais du processus principal.
  const savedProfile = agent?.engine?.profile;
  const [profile, setProfile] = useState(savedProfile ?? "");
  const [key, setKey] = useState("");
  const [test, setTest] = useState<TestResult | "pending" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Le navigateur du Mac : Orion l'a sauf refus, les autres agents si on le leur donne. Proposé si l'app peut le piloter.
  const [onMac, setOnMac] = useState(master ? agent?.browser !== "server" : agent?.browser === "mac");
  const [macBrowser, setMacBrowser] = useState(false);
  useEffect(() => {
    void window.orion.browser.state().then((s) => setMacBrowser(s.available && s.access.enabled), () => {});
  }, []);
  const [skills, setSkills] = useState<string[]>(agent?.skills ?? []);
  // Sa voix et « Lire ses réponses à voix haute » (ticket 23) : dans « Identité », dans « Instructions » pour Orion.
  const [voice, setVoice] = useState<AgentVoice>(agent?.voice ?? {});
  const set = (patch: Partial<Fields>) => setInput((i) => ({ ...i, ...patch }));
  const preview: Agent = { id: "preview", createdAt: 0, updatedAt: 0, ...input, name: input.name || "?" };
  const engine = profile.trim() ? { profile: profile.trim(), key: key.trim() || undefined } : undefined;
  const payload: AgentInput = { ...input, engine, skills, voice, ...(macBrowser ? { browser: onMac ? "mac" : "server" } : {}) };
  const voiceFields = <AgentVoiceFields value={voice} onChange={setVoice} agentName={input.name.trim() || "ton nouvel agent"} />;

  return (
    <Modal
      title={agent ? `Gérer ${agent.name}` : "Créer un agent"}
      subtitle={master ? "Ton assistant principal : donne-lui tes consignes et regarde ce qu'il a retenu." : "Un agent spécialisé, avec sa propre mission. Orion reste le maître : il peut tout faire."}
      onClose={onClose}
      // L'onglet « Confiance » (ticket 7) en plus : la fenêtre s'élargit pour que tous tiennent sur une ligne.
      width={tabs.length > 7 ? "max-w-3xl" : tab === "library" || tabs.length > 6 ? "max-w-2xl" : tabs.length > 5 ? "max-w-xl" : "max-w-lg"}
    >
      <div className="mt-4 flex items-center gap-3">
        <AgentAvatar agent={agent && master ? agent : preview} size={40} />
        <div className="min-w-0">
          <p className="display truncate text-[15px] font-semibold">{input.name || "Nouvel agent"}</p>
          {input.role && <p className="truncate text-[12px] text-muted">{input.role}</p>}
        </div>
      </div>

      <div className="no-scrollbar mt-4 flex gap-1 overflow-x-auto border-b border-border" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium ${tab === t.id ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "identity" && (
        <>
          <label className={labelClass} htmlFor="agent-name">Prénom</label>
          <input id="agent-name" value={input.name} onChange={(e) => set({ name: e.target.value })} placeholder="Léa" maxLength={32} className={inputClass} autoFocus />
          {/* « Configure-moi » (ticket 18) : un prénom seul suffit, l'agent se configure dans sa conversation. */}
          {!agent && !input.role.trim() && !input.instructions.trim() && (
            <p className="mt-1.5 text-[12px] text-muted">Laisse le reste vide : {input.name.trim() || "ton agent"} te posera quelques questions pour se configurer.</p>
          )}

          <label className={labelClass} htmlFor="agent-role">Rôle</label>
          <input
            id="agent-role"
            value={input.role}
            onChange={(e) => set({ role: e.target.value })}
            placeholder="S'occupe de mes démarches administratives"
            maxLength={140}
            className={inputClass}
          />

          <p className={labelClass}>Couleur</p>
          <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Couleur">
            {AGENT_COLORS.map((color: AgentColor) => (
              <button
                key={color}
                role="radio"
                aria-checked={input.color === color}
                title={COLOR_NAMES[color]}
                onClick={() => set({ color })}
                className={`size-7 rounded-full ring-offset-2 ring-offset-surface ${input.color === color ? "ring-2 ring-text" : "hover:ring-2 hover:ring-faint"}`}
                style={{ background: COLOR_GRADIENTS[color] }}
              />
            ))}
          </div>

          {voiceFields}
        </>
      )}

      {tab === "instructions" && (
        <>
          <label className={labelClass} htmlFor="agent-instructions">{master ? "Tes consignes pour Orion" : "Mission et façon de travailler"}</label>
          <p className="mt-0.5 text-[12px] text-muted">
            {master ? "Elles s'ajoutent à tout ce qu'Orion sait déjà faire, à chaque tâche." : "Envoyées avec chaque tâche : sa spécialité, ses sources, ce qu'il ne doit jamais faire sans ton accord."}
          </p>
          <textarea
            id="agent-instructions"
            value={input.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
            rows={9}
            maxLength={4000}
            autoFocus
            placeholder={
              master
                ? "Réponds-moi toujours en quelques lignes. Avant d'envoyer un mail ou de payer quoi que ce soit, demande-moi."
                : "Tu connais bien les sites service-public.fr, impots.gouv.fr et la CAF. Tu vérifies toujours les pièces à fournir et tu me donnes les liens officiels. Tu ne valides jamais un formulaire sans mon accord."
            }
            className={fieldClass("resize-none leading-relaxed")}
          />
          {macBrowser && (
            <label className="mt-4 flex cursor-pointer items-start gap-3">
              <input type="checkbox" checked={onMac} onChange={(e) => setOnMac(e.target.checked)} className="mt-1" />
              <span>
                <span className="block text-[13px] font-medium">Naviguer avec le navigateur de ton Mac</span>
                <span className="block text-[12px] text-muted">Pour les sites qui demandent ta connexion ou bloquent les serveurs. Quand ton Mac n'est pas joignable, il navigue sur le serveur.</span>
              </span>
            </label>
          )}
          {master && voiceFields}
        </>
      )}

      {tab === "skills" && <SkillChooser list={library.list} value={skills} onChange={setSkills} name={input.name.trim() || "cet agent"} />}

      {tab === "memory" && agent && (
        <>
          <AgentMemoryPanel agent={agent} />
          <LessonsPanel agent={agent} />
        </>
      )}

      {tab === "library" && agent && <LibraryPanel owner={{ agentId: agent.id }} name={agent.name} onOpenAt={onOpenAt} />}

      {tab === "trust" && agent && (
        <>
          <AgentTrust agent={agent} working={false} />
          <div className="mt-5 border-t border-border pt-3">
            {history ? (
              <>
                <p className="text-[13px] font-medium">Ce {thatName(agent.name)} a fait</p>
                <JournalList agentId={agent.id} limit={30} />
              </>
            ) : (
              <button onClick={() => setHistory(true)} className="text-[13px] font-medium text-accent hover:underline">
                Voir ce qu'il a fait
              </button>
            )}
          </div>
        </>
      )}

      {tab === "mail" && agent && <AgentMailTab agent={agent} />}

      {tab === "advanced" && (
        <>
          <p className="mt-4 text-[12px] leading-relaxed text-muted">
            Avec son propre profil, l'agent a sa mémoire, ses méthodes, ses outils et son ordinateur, séparés des autres. Le profil se crée
            d'abord sur ton serveur, avec sa clé d'accès. Laisse le nom vide pour qu'il partage l'agent par défaut.
          </p>

          <label className={labelClass} htmlFor="agent-profile">Nom du profil</label>
          <input
            id="agent-profile"
            value={profile}
            onChange={(e) => {
              setProfile(e.target.value);
              setTest(null);
            }}
            placeholder="lea"
            maxLength={64}
            className={fieldClass("font-mono")}
            spellCheck={false}
            autoComplete="off"
          />

          <label className={labelClass} htmlFor="agent-profile-key">Clé du profil</label>
          <input
            id="agent-profile-key"
            type="password"
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setTest(null);
            }}
            placeholder={savedProfile && profile.trim() === savedProfile ? "Laisser vide pour garder la clé actuelle" : "La clé d'accès du profil"}
            className={fieldClass("font-mono")}
            spellCheck={false}
            autoComplete="off"
          />

          <div className="mt-3 flex items-start gap-3">
            <button
              type="button"
              disabled={!engine || test === "pending"}
              onClick={async () => {
                if (!engine) return;
                setTest("pending");
                setTest(await window.orion.agents.testProfile(engine).catch((e: unknown): TestResult => ({ ok: false, error: ipcError(e) })));
              }}
              className="shrink-0 rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
            >
              Tester
            </button>
            <div className="min-h-6 pt-2 text-[13px]">
              {test === "pending" && (
                <span className="flex items-center gap-2 text-muted">
                  <Loader2 size={14} className="animate-spin" /> Test en cours…
                </span>
              )}
              {test && test !== "pending" && test.ok && (
                <span className="flex items-center gap-2 text-ok">
                  <CheckCircle2 size={14} className="shrink-0" /> Profil joignable
                </span>
              )}
              {test && test !== "pending" && !test.ok && (
                <span className="flex items-start gap-2 text-danger">
                  <XCircle size={14} className="mt-0.5 shrink-0" /> {test.error}
                </span>
              )}
            </div>
          </div>
        </>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex items-center gap-2">
        {agent && !master && onRemoved && (
          <button
            onClick={async () => {
              if (!confirmRemoveAgent(agent)) return;
              try {
                await window.orion.agents.remove(agent.id);
                onRemoved(agent);
              } catch (e) {
                setError(ipcError(e));
              }
            }}
            className="rounded-full px-3 py-2 text-[13px] font-medium text-danger hover:bg-hover"
          >
            Supprimer {agent.name}
          </button>
        )}
        <button onClick={onClose} className="ml-auto rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover">
          {browsing ? "Fermer" : "Annuler"}
        </button>
        {!browsing && (
          <button
            disabled={!input.name.trim() || saving}
            onClick={async () => {
              setSaving(true);
              setError(null);
              try {
                onSaved(agent ? await window.orion.agents.update(agent.id, payload) : await window.orion.agents.create(payload));
              } catch (e) {
                setError(ipcError(e));
              } finally {
                setSaving(false);
              }
            }}
            className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
          >
            {agent ? "Enregistrer" : "Créer l'agent"}
          </button>
        )}
      </div>
    </Modal>
  );
}
