import { ChevronRight, FolderPlus, Globe, KeyRound, Laptop, MapPin, Smartphone, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type {
  BriefPrefs,
  BrowserState,
  ConnectedDevice,
  ConnectionStatus,
  DeviceAccessState,
  DeviceKind,
  DeviceKindState,
  MacEntry,
  MacState,
  NotificationStatus,
  Preferences,
  Settings,
  SyncStatus,
  TalkPrefs,
  UpdateStatus,
  VaultAddress,
  VaultLogin,
  WeeklyUsage,
} from "@shared/types";
import { MASTER_ID } from "@shared/types";
import { friendlyError } from "@shared/errors";
import { TALK_KEYS, TALK_SHORTCUT_DEFAULTS } from "@shared/talk";
import { useAgents } from "../lib/agents";
import { BRIEF_DEFAULTS } from "../lib/brief";
import { relativeTime } from "../lib/format";
import { device, isIOS, isWeb, systemName, thisDevice } from "../lib/platform";
import { hostOf } from "../lib/vault";
import { setSpeechRate } from "../lib/speech";
import { BackButton } from "./BackButton";
import { fieldClass, ipcError } from "./Modal";
import { AddressForm, LoginForm, PasswordForm } from "./Vault";
import { openMemoryImport } from "../lib/memoryImport";
import { openWhatsNew } from "../lib/whatsNew";
import { useSendRules } from "../lib/sends";
import { rulesOf } from "@shared/sendRules";
import type { SendRule, SendsPrefs } from "@shared/types";
import type { LoginCodePrefs } from "@shared/types";
import { RuleEditor } from "./SendRules";
import { TrustSections } from "./TrustSettings";
import type { AgentMailUsage } from "@shared/types";
import { openAgentMail, useAgentMail } from "../lib/agentMail";

type Props = {
  status: ConnectionStatus;
  settings: Settings;
  onClose: () => void;
  onOpenApps: () => void;
  onOpenUsage: () => void;
  onCleared: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
};

/**
 * Page Réglages : profil, compte et appareils, apparence, notifications, brief du matin, applications, coffre, données. Rien de technique au
 * premier plan. Chaque changement s'applique tout de suite.
 */
export function SettingsPage({ status, settings, onClose, onOpenApps, onOpenUsage, onCleared, onBack }: Props) {
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const [week, setWeek] = useState<WeeklyUsage | null>(null);
  const [version, setVersion] = useState("");
  const [updater, setUpdater] = useState<UpdateStatus>({ state: "unsupported" });
  const [sync, setSync] = useState<SyncStatus>({ state: "off" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void window.orion.preferences.get().then((p) => {
      setPrefs(p);
      setName(p.name);
      setLimit(String(p.weeklyLimit));
    });
    void window.orion.version().then(setVersion);
    void window.orion.usage.week().then(setWeek, () => {});
    void window.orion.updates.status().then(setUpdater);
    void window.orion.sync.status().then(setSync);
    const offs = [window.orion.onUpdate(setUpdater), window.orion.onSync(setSync)];
    return () => offs.forEach((off) => off());
  }, []);
  const synced = sync.state === "ok" || sync.state === "syncing";

  const update = async (patch: Partial<Preferences>) => {
    setPrefs((p) => (p ? { ...p, ...patch } : p));
    try {
      setPrefs(await window.orion.preferences.set(patch));
    } catch (e) {
      setError(ipcError(e));
    }
  };

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Réglages</h1>
        {!onBack && (
          <button onClick={onClose} className="touch-target no-drag ml-auto rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Fermer les réglages" title="Fermer (Échap)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="modal-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          {prefs && (
            <>
              <Section title="Profil">
                <Row label="Ton prénom" hint="Tes agents t'appellent comme ça.">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => name.trim() !== prefs.name && void update({ name })}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    placeholder="Ton prénom"
                    maxLength={40}
                    className={fieldClass("mt-0 w-48")}
                  />
                </Row>
                <Row label="Tes agents te parlent" hint="Le ton de leurs réponses.">
                  <Segmented value={prefs.address} options={[["tu", "Tu"], ["vous", "Vous"]]} onChange={(address) => void update({ address })} />
                </Row>
                <Row label="Ce que tes autres assistants savent de toi" hint="Récupère ta mémoire de ChatGPT, Claude ou Grok.">
                  <LinkButton onClick={() => openMemoryImport()}>Importer…</LinkButton>
                </Row>
              </Section>

              <AccountSections settings={settings} status={status} />

              <Section title="Apparence">
                <Row label="Thème">
                  <Segmented value={prefs.theme} options={[["system", "Automatique"], ["light", "Clair"], ["dark", "Sombre"]]} onChange={(theme) => void update({ theme })} />
                </Row>
                <Row label="Taille du texte">
                  <Segmented value={prefs.textSize} options={[["normal", "Normale"], ["large", "Grande"], ["larger", "Très grande"]]} onChange={(textSize) => void update({ textSize })} />
                </Row>
              </Section>

              {/* Ticket 23 : la voix de l'appareil, quand tu écoutes une réponse ou qu'un agent lit les siennes. Sur cet appareil. */}
              <Section title="Voix">
                <Row label="Vitesse" hint={`Quand tes agents te lisent leurs réponses, sur ${thisDevice}.`}>
                  <Segmented
                    value={prefs.speechRate ?? "normal"}
                    options={[["slow", "Lente"], ["normal", "Normale"], ["fast", "Rapide"]]}
                    onChange={(speechRate) => {
                      setSpeechRate(speechRate);
                      void update({ speechRate });
                    }}
                  />
                </Row>
                <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
                  Pour une voix plus naturelle, télécharge une voix « améliorée » : sur iPhone, Réglages, Accessibilité, Contenu énoncé, Voix ; sur Mac, Réglages Système, Accessibilité, Contenu énoncé.
                </p>
              </Section>

              <Section title="Notifications">
                <Row
                  label="Me prévenir quand une réponse est prête"
                  hint={`Quand Orion n'est pas au premier plan, et quand un agent attend ton feu vert. ${isIOS ? "Toucher" : "Un clic sur"} la notification rouvre la conversation.`}
                >
                  <Toggle checked={prefs.notify} onChange={(notify) => void update({ notify })} label="Me prévenir quand une réponse est prête" />
                </Row>
                {prefs.notify && <NotificationCheck />}
              </Section>

              <BriefSection
                prefs={prefs}
                onChange={(brief) => void update({ brief })}
                onDream={(dream) => void update({ dream })}
                onDrafts={(briefDrafts) => void update({ briefDrafts })}
                onBrainMail={(brainMail) => void update({ brainMail })}
              />

              <SendsSection prefs={prefs} onChange={(sends) => void update({ sends })} />

              {/* Les niveaux de confiance (ticket 7) : « Autorisations » et « Ce que tes agents ont fait ». */}
              <TrustSections />

              <Section title="Applications">
                <Row label="Applications connectées" hint="Gmail, Agenda, GitHub, Notion…">
                  <LinkButton onClick={onOpenApps}>Gérer</LinkButton>
                </Row>
              </Section>

              <DeviceAccessSection />

              <VaultSection />

              <AgentMailSection />

              <Section title="Utilisation">
                <Row label="Cette semaine" hint={week ? `${Math.round(week.percent)} % de ta limite de la semaine.` : "Par agent et jour par jour."}>
                  <LinkButton onClick={onOpenUsage}>Voir</LinkButton>
                </Row>
              </Section>

              {isIOS && <TalkSection talk={prefs.talk} onChange={(talk) => void update({ talk })} />}
              {!isIOS && !isWeb && <MacSection />}
              {!isIOS && !isWeb && <BrowserSection />}

              <Section title="Données">
                <Row
                  label="Historique des conversations"
                  hint={`Gardé sur ${synced ? `${thisDevice} et ton serveur` : thisDevice}. Tes agents, leurs mémoires et tes applications ne sont pas touchés.`}
                >
                  <button
                    onClick={async () => {
                      const where = synced ? "de tous tes appareils" : `de ${thisDevice}`;
                      if (!confirm(`Effacer toutes les conversations ${where} ? Cette action est définitive.`)) return;
                      try {
                        await window.orion.conversations.clear();
                        onCleared();
                      } catch (e) {
                        setError(ipcError(e));
                      }
                    }}
                    className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium text-danger hover:border-danger hover:bg-hover"
                  >
                    Effacer
                  </button>
                </Row>
              </Section>

              <Section title="Avancé">
                <Row label="Limite d'utilisation" hint="Ce qui vaut 100 % dans « Utilisation », chaque semaine. La même sur tous tes appareils.">
                  <span className="flex items-center gap-1.5 text-[13px] text-muted">
                    <input
                      type="number"
                      min={1}
                      step={5}
                      value={limit}
                      onChange={(e) => setLimit(e.target.value)}
                      onBlur={() => {
                        const value = Number(limit);
                        if (Number.isFinite(value) && value > 0 && value !== prefs.weeklyLimit) {
                          void update({ weeklyLimit: value }).then(() => window.orion.usage.week().then(setWeek, () => {}));
                        }
                        else setLimit(String(prefs.weeklyLimit));
                      }}
                      className="selectable w-20 rounded-lg border border-transparent bg-field px-2.5 py-1.5 text-right text-[14px] text-text outline-none focus:border-accent focus:bg-surface"
                      aria-label="Limite d'utilisation par semaine, en dollars"
                    />
                    $ par semaine
                  </span>
                </Row>
                {sync.state !== "off" && (
                  <Row label="Synchronisation" hint={syncHint(sync)} warn={sync.state === "error"}>
                    <button
                      onClick={async () => setSync(await window.orion.sync.now())}
                      className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
                    >
                      {sync.state === "absent" ? "Vérifier" : "Synchroniser"}
                    </button>
                  </Row>
                )}
                <Row label="Quoi de neuf" hint="Ce qui change à chaque version d'Orion.">
                  <LinkButton onClick={() => openWhatsNew()}>Voir</LinkButton>
                </Row>
                {version && (
                  <Row label="Version d'Orion" hint={updateHint(updater)}>
                    {updater.state === "ready" ? (
                      <button onClick={() => void window.orion.updates.install()} className="send-button rounded-full px-3.5 py-1.5 text-[13px] font-medium">
                        {isIOS ? "Mettre à jour" : "Redémarrer"}
                      </button>
                    ) : updater.state === "idle" || updater.state === "error" ? (
                      <button
                        onClick={async () => setUpdater(await window.orion.updates.check())}
                        className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
                      >
                        Rechercher
                      </button>
                    ) : (
                      <span className="text-[13px] text-muted">{version}</span>
                    )}
                  </Row>
                )}
              </Section>

              {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/** Où en est la synchronisation avec les autres appareils, en une phrase. */
function syncHint(sync: SyncStatus): string {
  switch (sync.state) {
    case "ok":
      if (sync.lost) return `Connexion à ton serveur perdue : Orion réessaie.${sync.heard ? ` Dernier signe de ton serveur ${relativeTime(sync.heard)}.` : ""}`;
      return `Tes agents et tes conversations sont les mêmes sur tous tes appareils. Dernière synchro ${relativeTime(sync.at)}.`;
    case "syncing":
      return "Synchronisation…";
    case "absent":
      return "Ton serveur n'a pas le service de synchro d'Orion : chaque appareil garde ses propres données.";
    case "error":
      return `Synchronisation impossible : ${friendlyError(sync.error, "le service ne répond pas pour le moment.")}`;
    default:
      return "";
  }
}

/** Où en est la mise à jour, en une phrase. */
function updateHint(update: UpdateStatus): string | undefined {
  switch (update.state) {
    case "checking":
      return "Recherche d'une mise à jour…";
    case "downloading":
      return `Téléchargement de la version ${update.version}… ${update.percent} %`;
    case "ready":
      return isIOS ? "Une nouvelle version d'Orion t'attend dans TestFlight." : isWeb ? "Recharge la page pour avoir la nouvelle version." : `La version ${update.version} est prête. Elle s'installe au redémarrage.`;
    case "error":
      return "Impossible de vérifier les mises à jour pour le moment.";
    case "idle":
      return "Orion est à jour.";
    default:
      // Sur iOS, les nouvelles versions passent par TestFlight ou l'App Store.
      return isIOS ? "Les mises à jour s'installent depuis TestFlight ou l'App Store." : isWeb ? "Cette page se met à jour toute seule." : undefined;
  }
}

const PLATFORM_ICONS = { mac: Laptop, ios: Smartphone, web: Globe } as const;

/**
 * Ton compte et tes appareils (main/signin.ts) : l'e-mail connecté et Se déconnecter, puis les appareils connectés à
 * ton serveur, avec la dernière visite de chacun et Déconnecter pour un appareil perdu.
 */
function AccountSections({ settings, status }: { settings: Settings; status: ConnectionStatus }) {
  const [list, setList] = useState<ConnectedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await window.orion.devices.list());
      setError(null);
    } catch (e) {
      setList((current) => current ?? []);
      setError(ipcError(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const signOut = () => {
    const again = settings.mode === "server" ? "avec la clé de l'API Hermes" : "avec ton e-mail";
    if (confirm(`Te déconnecter de ${thisDevice} ? Tu pourras te reconnecter ${again}.`)) void run(() => window.orion.account.signOut());
  };
  const disconnect = (device: ConnectedDevice) => {
    if (!confirm(`Déconnecter « ${device.name} » ? Il n'aura plus accès à Orion tant qu'il ne se reconnecte pas avec ton e-mail.`)) return;
    void run(async () => {
      await window.orion.devices.remove(device.id);
      await load();
    });
  };
  const state = status.state === "ok" ? `Connecté sur ${thisDevice}.` : status.state === "error" ? "Ton serveur ne répond pas pour le moment." : "Connexion…";

  return (
    <>
      <Section title="Compte">
        {/* L'espace du compte n'existe qu'avec un compte Orion, pas avec ton propre serveur. */}
        {isWeb && settings.mode !== "server" && (
          <Row label="Espace" hint="Disponibilité, stockage, usage et factures.">
            <a href="/espace" className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
              Ouvrir
            </a>
          </Row>
        )}
        <Row label={settings.email ?? (settings.mode === "server" ? hostOf(settings.url) || "Ton serveur" : "Ton compte")} hint={state} warn={status.state === "error"}>
          <button onClick={signOut} disabled={busy} className={DANGER_BUTTON}>
            Se déconnecter
          </button>
        </Row>
      </Section>

      {list && (list.length > 0 || error) && (
        <Section title="Appareils">
          {list.map((device) => {
            const Icon = device.platform ? PLATFORM_ICONS[device.platform] : KeyRound;
            return (
              <div key={device.id} className="flex items-center gap-3 px-4 py-3">
                <Icon size={18} className="shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium">{device.name}</p>
                  <p className="mt-0.5 text-[12px] text-muted">{device.current ? "Cet appareil" : `Dernière visite ${relativeTime(device.lastSeenAt)}`}</p>
                </div>
                {!device.current && (
                  <button onClick={() => disconnect(device)} disabled={busy} className={DANGER_BUTTON}>
                    Déconnecter
                  </button>
                )}
              </div>
            );
          })}
          {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
        </Section>
      )}
    </>
  );
}

const DANGER_BUTTON = "shrink-0 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium text-danger hover:border-danger hover:bg-hover disabled:opacity-40";
const SECONDARY_BUTTON = "shrink-0 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-40";

/**
 * Le coffre de ton serveur (main/vault.ts), si ton serveur en a un : tes connexions, que tes agents utilisent pour se
 * connecter sans voir le mot de passe, et tes adresses (fonction « vault-addresses »), qu'ils remplissent sur le site
 * choisi. Ajouter, remplacer un mot de passe ou modifier une adresse, retirer ; un mot de passe rangé ne s'affiche jamais,
 * et le serveur ne relit pas une adresse : on la retape en entier. La plupart arrivent par la carte d'une conversation,
 * quand un agent en a besoin. Pas de cartes bancaires : elles viendront avec les achats.
 */
/**
 * « Le courrier de tes agents » (ticket #50, phase 1) : l'adresse de chacun, coupée ou non, ses mails du mois, et sa
 * boîte. Une adresse se crée dans la fiche de l'agent, onglet Courrier. Seulement avec « agent-mail ».
 */
function AgentMailSection() {
  const { available, addresses } = useAgentMail();
  const agents = useAgents();
  const [usage, setUsage] = useState<AgentMailUsage | null>(null);
  useEffect(() => {
    if (!available || addresses.length === 0) return;
    let live = true;
    void window.orion.agentMail.usage().then((u) => live && setUsage(u), () => {});
    return () => {
      live = false;
    };
  }, [available, addresses.length]);
  if (!available) return null;
  const received = (n: number) => (n === 0 ? "aucun mail reçu" : `${n} mail${n > 1 ? "s" : ""} reçu${n > 1 ? "s" : ""}`);
  return (
    <Section title="Le courrier de tes agents">
      {addresses.length === 0 ? (
        <p className="px-4 py-3 text-[13px] leading-relaxed text-muted">
          Chaque agent peut avoir sa propre adresse, pour s'inscrire sur un site et recevoir codes, devis et factures sans passer par ta boîte. Elle se crée dans sa fiche, onglet Courrier.
        </p>
      ) : (
        addresses.map((a) => {
          const agent = agents.find((x) => x.id === a.agentId);
          const month = usage?.addresses[a.address];
          return (
            <Row
              key={a.agentId}
              label={agent?.name ?? a.display}
              hint={[a.email, a.state === "closed" ? "coupée" : "", month ? `ce mois-ci : ${received(month.received)}` : ""].filter(Boolean).join(" · ")}
            >
              <LinkButton onClick={() => openAgentMail(a.agentId)}>Sa boîte</LinkButton>
            </Row>
          );
        })
      )}
    </Section>
  );
}

function VaultSection() {
  const [available, setAvailable] = useState(false);
  const [logins, setLogins] = useState<VaultLogin[]>([]);
  const [addresses, setAddresses] = useState<VaultAddress[] | null>(null);
  const [adding, setAdding] = useState<"login" | "address" | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Juste après le lancement, le serveur n'a pas encore dit qu'il a un coffre : on relit à chaque synchro tant que non.
  useEffect(() => {
    let shown = false;
    const load = async () => {
      try {
        if (!(await window.orion.vault.available())) return;
        shown = true;
        setAvailable(true);
        const withAddresses = await window.orion.vault.addressesAvailable();
        const [nextLogins, nextAddresses] = await Promise.all([window.orion.vault.list(), withAddresses ? window.orion.vault.addresses() : Promise.resolve(null)]);
        setLogins(nextLogins);
        setAddresses(nextAddresses);
      } catch (e) {
        setError(ipcError(e));
      }
    };
    void load();
    return window.orion.onSync(() => {
      if (!shown) void load();
    });
  }, []);
  if (!available) return null;

  const remove = async (login: VaultLogin) => {
    if (!confirm(`Retirer ta connexion à ${login.label} (${login.username}) de ton coffre ? Tes agents ne pourront plus s'y connecter seuls.`)) return;
    setError(null);
    try {
      await window.orion.vault.remove(login.id);
      setLogins((all) => all.filter((l) => l.id !== login.id));
    } catch (e) {
      setError(ipcError(e));
    }
  };

  const removeAddress = async (address: VaultAddress) => {
    if (!confirm(`Retirer ton adresse « ${address.label} » pour ${hostOf(address.origin)} de ton coffre ? Tes agents ne pourront plus la remplir sur ce site.`)) return;
    setError(null);
    try {
      await window.orion.vault.removeAddress(address.id);
      setAddresses((all) => (all ?? []).filter((a) => a.id !== address.id));
    } catch (e) {
      setError(ipcError(e));
    }
  };

  const cancel = (
    <button type="button" onClick={() => setAdding(null)} className="text-[13px] font-medium text-muted hover:text-text">
      Annuler
    </button>
  );

  const loginRows = (
    <>
      {logins.map((login) => (
        <div key={login.id} className="px-4 py-3">
          <div className="flex items-center gap-3 phone:flex-wrap">
            <KeyRound size={18} className="shrink-0 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-medium">
                {login.label} · {login.username}
              </p>
              <p className="mt-0.5 truncate text-[12px] text-muted">{hostOf(login.origin)}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <button onClick={() => setReplacing((id) => (id === login.id ? null : login.id))} className={SECONDARY_BUTTON}>
                Remplacer
              </button>
              <button onClick={() => void remove(login)} className={DANGER_BUTTON}>
                Retirer
              </button>
            </div>
          </div>
          {replacing === login.id && (
            <PasswordForm
              onCancel={() => setReplacing(null)}
              onSubmit={async (password) => {
                const next = await window.orion.vault.replace(login.id, password);
                setLogins((all) => all.map((l) => (l.id === login.id ? next : l)));
                setReplacing(null);
              }}
            />
          )}
        </div>
      ))}
      {adding === "login" ? (
        <div className="px-4 pt-1 pb-4">
          <LoginForm
            submit="Ranger dans mon coffre"
            onSubmit={async (input) => {
              const login = await window.orion.vault.add(input);
              setLogins((all) => [login, ...all]);
              setAdding(null);
            }}
          >
            {cancel}
          </LoginForm>
        </div>
      ) : (
        <Row
          label={logins.length ? "Ajouter une connexion" : "Aucune connexion pour l'instant"}
          hint="Tes mots de passe sont chiffrés sur ton serveur. Tes agents s'en servent pour se connecter à tes sites, sans jamais les lire. Garde-les aussi ailleurs : un serveur perdu emporte son coffre."
        >
          <button onClick={() => setAdding("login")} className={SECONDARY_BUTTON}>
            Ajouter
          </button>
        </Row>
      )}
    </>
  );

  // Un serveur sans les adresses : la section d'avant, sans titres de parties.
  if (addresses === null) {
    return (
      <Section title="Coffre">
        {loginRows}
        {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
      </Section>
    );
  }

  return (
    <Section title="Coffre">
      <VaultPart title="Connexions">{loginRows}</VaultPart>
      <VaultPart title="Adresses">
        {addresses.map((address) => (
          <div key={address.id} className="px-4 py-3">
            <div className="flex items-center gap-3 phone:flex-wrap">
              <MapPin size={18} className="shrink-0 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium">{address.label}</p>
                <p className="mt-0.5 truncate text-[12px] text-muted">{hostOf(address.origin)}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button onClick={() => setReplacing((id) => (id === address.id ? null : address.id))} className={SECONDARY_BUTTON}>
                  Modifier
                </button>
                <button onClick={() => void removeAddress(address)} className={DANGER_BUTTON}>
                  Retirer
                </button>
              </div>
            </div>
            {replacing === address.id && (
              <AddressForm
                site={hostOf(address.origin)}
                label={address.label}
                note="Ton coffre ne relit jamais une adresse rangée : écris-la en entier."
                submit="Enregistrer"
                onSubmit={async (input) => {
                  const next = await window.orion.vault.replaceAddress(address.id, input);
                  setAddresses((all) => (all ?? []).map((a) => (a.id === address.id ? next : a)));
                  setReplacing(null);
                }}
              >
                <button type="button" onClick={() => setReplacing(null)} className="text-[13px] font-medium text-muted hover:text-text">
                  Annuler
                </button>
              </AddressForm>
            )}
          </div>
        ))}
        {adding === "address" ? (
          <div className="px-4 pt-1 pb-4">
            <AddressForm
              submit="Ranger dans mon coffre"
              onSubmit={async (input) => {
                const address = await window.orion.vault.addAddress(input);
                setAddresses((all) => [address, ...(all ?? [])]);
                setAdding(null);
              }}
            >
              {cancel}
            </AddressForm>
          </div>
        ) : (
          <Row
            label={addresses.length ? "Ajouter une adresse" : "Aucune adresse pour l'instant"}
            hint="Chiffrées sur ton serveur. Tes agents les remplissent pour une livraison ou un formulaire, seulement sur le site choisi pour chacune."
          >
            <button onClick={() => setAdding("address")} className={SECONDARY_BUTTON}>
              Ajouter
            </button>
          </Row>
        )}
      </VaultPart>
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

/** Une partie du coffre (« Connexions », « Adresses ») : son titre, puis ses lignes. */
function VaultPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="px-4 pt-3 text-[12px] font-semibold text-muted">{title}</h3>
      <div className="divide-y divide-border">{children}</div>
    </div>
  );
}

const KIND_LABELS: Record<DeviceKind, string> = {
  location: "Position",
  contacts: "Contacts",
  calendar: "Agenda",
  reminders: "Rappels",
  photos: "Photos",
  files: "Fichiers",
  notes: "Notes",
  messages: "Messages",
  calls: "Appels",
  codes: "Codes de connexion",
};

const KIND_HINTS: Record<DeviceKind, string> = {
  location: "Où tu es, pour « près de moi », un trajet ou la météo.",
  contacts: "Retrouver un numéro, une adresse, un anniversaire.",
  calendar: `Les calendriers de ${thisDevice} : iCloud, Google, Exchange…`,
  reminders: "Tes listes et ce qu'il te reste à faire.",
  photos: "Retrouver une photo et la regarder : un ticket, un document, un souvenir.",
  files: "Les dossiers que tu choisis, et seulement eux.",
  notes: "Tes notes de l'app Notes.",
  messages: "Lire tes conversations iMessage et SMS, et envoyer un message, seulement après ton accord.",
  calls: "Ton historique d'appels, et lancer un appel : macOS te demande de confirmer.",
  codes: "Quand ton agent se connecte à un site pour toi : ton Mac lit le code reçu par SMS et le tape dans la page. Seulement ce code, jamais le reste de tes messages ; jamais ceux de ta banque ni d'un paiement.",
};

/** Ce que macOS ne demande par aucune fenêtre : il faut l'accès complet au disque, à donner dans Réglages Système. */
const FULL_DISK: DeviceKind[] = ["messages", "calls", "codes"];

/**
 * Ce que les agents peuvent lire sur cet appareil (main/deviceAccess.ts) : un interrupteur par donnée, qui demande
 * l'accord de macOS ou d'iOS la première fois ; les dossiers partagés ; ce que les agents ont lu (ou changé : l'agenda,
 * les rappels et les contacts, après la carte d'accord, ticket 13). Mac et iOS.
 */
function DeviceAccessSection() {
  const [state, setState] = useState<DeviceAccessState | null>(null);
  const [busy, setBusy] = useState<DeviceKind | "folder" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    void window.orion.deviceAccess.state().then(setState, () => {});
    return window.orion.onDeviceAccess(setState);
  }, []);
  if (!state || state.kinds.length === 0) return null;

  const run = async (what: DeviceKind | "folder", task: () => Promise<DeviceAccessState | void>) => {
    setError(null);
    setBusy(what);
    try {
      const next = await task();
      if (next) setState(next);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  // Les codes de connexion (ticket #41) : false si le réglage n'a pas pris (une adresse qui n'est pas un site).
  const setCodes = async (patch: Partial<LoginCodePrefs>): Promise<boolean> => {
    setError(null);
    try {
      setState(await window.orion.deviceAccess.setCodes(patch));
      return true;
    } catch (e) {
      setError(ipcError(e));
      return false;
    }
  };
  const settingsName = isIOS ? "Réglages" : isWeb ? "le navigateur" : "Réglages Système";
  const anyOn = state.kinds.some((k) => k.enabled);
  const status = !state.available
    ? "Le service de ton serveur ne relaie pas encore ces demandes : tes agents ne peuvent rien lire pour l'instant."
    : anyOn && !state.connected
      ? "Connexion au service de ton serveur…"
      : `${state.changes ? "Quand une tâche en a besoin" : "En lecture seulement, quand une tâche en a besoin"}, tant qu'Orion est ouvert${isIOS ? ` sur ${thisDevice}` : ""}. ${systemName} te demande ton accord la première fois.${
          state.changes ? " Pour ajouter, modifier ou supprimer un événement, un rappel ou un contact, tes agents te demandent d'abord, selon le niveau de confiance de chacun." : ""
        }`;
  const journal = all ? state.journal : state.journal.slice(0, 5);

  const hintOf = (k: DeviceKindState): { text: string; warn: boolean; settings: boolean } => {
    if (k.permission === "unsupported") return { text: `Pas disponible sur ${thisDevice} avec cette version d'Orion.`, warn: false, settings: false };
    if (k.permission === "denied" && FULL_DISK.includes(k.kind)) {
      return { text: "Il faut l'accès complet au disque : dans Réglages Système, Confidentialité et sécurité, Accès complet au disque, active Orion (ou ajoute-le avec « + » s'il n'y est pas). Puis quitte et rouvre Orion, et rallume.", warn: true, settings: true };
    }
    if (k.permission === "denied") return { text: `${systemName} le refuse à Orion : autorise-le dans ${settingsName}, puis rallume.`, warn: true, settings: true };
    if (k.enabled && k.permission === "limited") {
      return { text: k.kind === "photos" ? "Accès limité : seulement les photos que tu as choisies." : "Accès limité : seulement ce que tu as choisi.", warn: false, settings: true };
    }
    if (k.enabled && k.kind === "files" && state.folders.length === 0) return { text: "Aucun dossier partagé : ajoute-en un.", warn: true, settings: false };
    return { text: KIND_HINTS[k.kind], warn: false, settings: false };
  };

  return (
    <Section title="Ce que tes agents peuvent lire">
      <p className={`px-4 py-3 text-[12px] leading-relaxed ${!state.available || (anyOn && !state.connected) ? "text-warn-text" : "text-muted"}`}>{status}</p>
      {state.kinds.map((k) => {
        const hint = hintOf(k);
        return (
          <div key={k.kind}>
            <Row label={KIND_LABELS[k.kind]} hint={hint.text} warn={hint.warn}>
              <div className="flex items-center gap-2">
                {hint.settings && <LinkButton onClick={() => void run(k.kind, () => window.orion.deviceAccess.openSettings(k.kind))}>{settingsName}</LinkButton>}
                {k.permission !== "unsupported" && (
                  <span className={busy !== null ? "pointer-events-none opacity-50" : undefined}>
                    <Toggle checked={k.enabled && k.permission !== "denied"} onChange={(on) => void run(k.kind, () => window.orion.deviceAccess.set(k.kind, on))} label={KIND_LABELS[k.kind]} />
                  </span>
                )}
              </div>
            </Row>
            {k.kind === "files" && k.enabled && k.permission !== "denied" && (
              <div className="px-4 pb-3">
                <div className="flex flex-wrap gap-1.5">
                  {state.folders.map((folder) => (
                    <span key={folder.id} title={folder.path} className="flex items-center gap-1 rounded-full border border-border py-1 pr-1 pl-3 text-[12px]">
                      {folder.name}
                      <button
                        onClick={() => void run("folder", () => window.orion.deviceAccess.removeFolder(folder.id))}
                        className="rounded-full p-1 text-faint hover:bg-hover hover:text-text"
                        aria-label={`Ne plus partager ${folder.name}`}
                        title="Ne plus partager"
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                  <button
                    onClick={() => void run("folder", () => window.orion.deviceAccess.addFolder())}
                    disabled={busy !== null}
                    className="flex items-center gap-1.5 rounded-full border border-dashed border-border px-3 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40"
                  >
                    <FolderPlus size={13} /> Ajouter un dossier
                  </button>
                </div>
              </div>
            )}
            {k.kind === "codes" && k.enabled && k.permission !== "denied" && state.codes && <LoginCodeRows codes={state.codes} onChange={setCodes} />}
          </div>
        );
      })}
      {isIOS && <p className="px-4 py-2.5 text-[12px] text-muted">Les notes, les messages et les appels se lisent depuis le Mac : iOS ne les ouvre à aucune app.</p>}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">{state.changes ? "Ce que tes agents ont lu ou changé" : "Ce que tes agents ont lu"}</p>
          <ol className="mt-2 space-y-1.5">
            {journal.map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="flex items-baseline gap-2 text-[12px]">
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${entry.ok ? "bg-hover text-muted" : "bg-danger/10 text-danger"}`}>{KIND_LABELS[entry.kind] ?? entry.kind}</span>
                <span className="selectable min-w-0 truncate" title={entry.summary}>
                  {entry.summary}
                </span>
                <span className="ml-auto shrink-0 text-faint">
                  {entry.agent ? `${entry.agent} · ` : ""}
                  {relativeTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
          {state.journal.length > 5 && (
            <button onClick={() => setAll((a) => !a)} className="mt-2 text-[12px] text-accent hover:underline">
              {all ? "Moins" : `Les ${state.journal.length} dernières`}
            </button>
          )}
        </div>
      )}
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

/**
 * Sous « Codes de connexion » (ticket #41, main/deviceAccess.ts) : les chercher aussi dans les mails, si le service sait
 * lire Gmail (« codes-mail »), et les sites dont les codes ne se lisent jamais, en plus des refus d'Orion. Sur le Mac :
 * c'est lui qui tape les codes.
 */
function LoginCodeRows({ codes, onChange }: { codes: NonNullable<DeviceAccessState["codes"]>; onChange: (patch: Partial<LoginCodePrefs>) => Promise<boolean> }) {
  const [site, setSite] = useState("");
  const [busy, setBusy] = useState(false);
  const change = async (patch: Partial<LoginCodePrefs>) => {
    setBusy(true);
    const done = await onChange(patch);
    setBusy(false);
    return done;
  };
  const add = async () => {
    const value = site.trim();
    if (value && (await change({ never: [...codes.never, value] }))) setSite("");
  };
  return (
    <>
      {codes.mailAvailable && (
        <Row
          label="Aussi dans tes mails"
          hint="Si le code n'arrive pas par SMS, ton serveur le cherche dans tes boîtes Gmail : seulement dans un mail de ce site, reçu depuis 5 minutes. Un lien de connexion du même site s'ouvre dans la page de ton agent."
        >
          <span className={busy ? "pointer-events-none opacity-50" : undefined}>
            <Toggle checked={codes.mail} onChange={(mail) => void change({ mail })} label="Aussi dans tes mails" />
          </span>
        </Row>
      )}
      <div className="px-4 pt-1 pb-3">
        <p className="text-[14px] font-medium">Ne jamais lire les codes de…</p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
          Ta banque, tes paiements, Apple, Google, Microsoft, ton opérateur et ton identité numérique ne sont jamais lus. Ajoute les sites que tu gardes pour toi. Au plus 10 codes par heure, et 3 par site.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {codes.never.map((host) => (
            <span key={host} className="flex items-center gap-1 rounded-full border border-border py-1 pr-1 pl-3 text-[12px]">
              {host}
              <button
                onClick={() => void change({ never: codes.never.filter((h) => h !== host) })}
                disabled={busy}
                className="rounded-full p-1 text-faint hover:bg-hover hover:text-text"
                aria-label={`Retirer ${host}`}
                title="Retirer"
              >
                <X size={12} />
              </button>
            </span>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
            className="flex items-center gap-1.5"
          >
            <input
              value={site}
              onChange={(e) => setSite(e.target.value)}
              placeholder="leboncoin.fr"
              aria-label="Un site dont les codes ne se lisent jamais"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={fieldClass("mt-0 w-40 py-1.5 text-[13px]")}
            />
            <button type="submit" disabled={busy || !site.trim()} className={SECONDARY_BUTTON}>
              Ajouter
            </button>
          </form>
        </div>
      </div>
    </>
  );
}

/**
 * Le terminal du Mac pour les agents (main/mac.ts) : l'activer, choisir ce qui passe sans demander, retirer une
 * autorisation « pour toujours », et revoir les dernières commandes. Mac seulement.
 */
function MacSection() {
  const [state, setState] = useState<MacState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    void window.orion.mac.state().then(setState);
    return window.orion.onMac(setState);
  }, []);
  if (!state) return null;

  const run = async (task: () => Promise<MacState>) => {
    setError(null);
    try {
      setState(await task());
    } catch (e) {
      setError(ipcError(e));
    }
  };
  const { access } = state;
  const hint = !state.available
    ? "Le service de ton serveur ne propose pas encore le terminal du Mac."
    : !access.enabled
      ? "Coupé : aucun agent ne peut lancer de commande sur ce Mac."
      : state.connected
        ? "Tes agents peuvent lancer des commandes ici, avec tes droits, tant qu'Orion est ouvert."
        : "Connexion au service de ton serveur…";
  const journal = all ? state.journal : state.journal.slice(0, 5);

  return (
    <Section title="Ce Mac">
      <Row label="Les agents peuvent utiliser ce Mac" hint={hint} warn={access.enabled && !state.connected}>
        <Toggle checked={access.enabled} onChange={(enabled) => void run(() => window.orion.mac.set({ enabled }))} label="Les agents peuvent utiliser ce Mac" />
      </Row>
      {access.enabled && (
        <Row
          label="Sans ton feu vert"
          hint={
            access.level === "read"
              ? "Ce qui ne fait que lire passe seul ; le reste attend ton feu vert. Les fichiers sensibles (clés, mots de passe, jetons) le demandent toujours."
              : "Rien : chaque commande attend ton feu vert, même pour lire. Tes autorisations « toujours » sont mises de côté."
          }
        >
          <Segmented value={access.level} options={[["read", "La lecture"], ["ask", "Rien"]]} onChange={(level) => void run(() => window.orion.mac.set({ level }))} />
        </Row>
      )}
      {access.always.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Toujours autorisé</p>
          <p className="mt-0.5 text-[12px] text-muted">Ces commandes passent sans demander. Retire-en une pour qu'elle redemande ton feu vert.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {access.always.map((rule) => (
              <span key={rule} className="flex items-center gap-1 rounded-full border border-border py-1 pr-1 pl-3 font-mono text-[12px]">
                {rule}
                <button onClick={() => void run(() => window.orion.mac.forget(rule))} className="rounded-full p-1 text-faint hover:bg-hover hover:text-text" aria-label={`Retirer ${rule}`} title="Retirer">
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Dernières commandes</p>
          <ol className="mt-2 space-y-1.5">
            {journal.map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="flex items-baseline gap-2 text-[12px]">
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${DECISION_TONE[entry.decision]}`}>{entry.decision}</span>
                <code className="selectable min-w-0 truncate font-mono" title={entry.command}>
                  {entry.command}
                </code>
                <span className="ml-auto shrink-0 text-faint">
                  {entry.agent ? `${entry.agent} · ` : ""}
                  {relativeTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
          {state.journal.length > 5 && (
            <button onClick={() => setAll((a) => !a)} className="mt-2 text-[12px] text-accent hover:underline">
              {all ? "Moins" : `Les ${state.journal.length} dernières`}
            </button>
          )}
        </div>
      )}
      <TalkShortcutRows />
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

/**
 * « Parler à Orion » d'un geste sur iPhone et iPad (ticket #46) : le bouton Action, Siri et l'app Raccourcis ouvrent la
 * conversation, micro ouvert. Réglé sur cet appareil : chaque iPhone a son bouton.
 */
function TalkSection({ talk = { agentId: MASTER_ID, autoSend: true }, onChange }: { talk?: TalkPrefs; onChange: (talk: TalkPrefs) => void }) {
  const agents = useAgents();
  const other = agents.find((a) => !a.master)?.name;
  const siri = `Ou demande à Siri : « Parle à Orion »${other ? `, « Parle à ${other} dans Orion »` : ""}.`;
  return (
    <Section title={device === "iPad" ? "Siri et Raccourcis" : "Bouton Action et Siri"}>
      <TalkAgentRow label="Le geste parle à" talk={talk} onChange={onChange} />
      <Row
        label="Envoyer quand je me tais"
        hint={talk.autoSend ? "Un peu plus d'une seconde de silence, et le message part." : "Éteint, tu envoies d'un toucher sur la flèche."}
      >
        <Toggle checked={talk.autoSend} onChange={(autoSend) => onChange({ ...talk, autoSend })} label="Envoyer quand je me tais" />
      </Row>
      <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        {device === "iPad"
          ? `Dans l'app Raccourcis, l'action « Parler à Orion ». ${siri}`
          : `Sur iPhone 15 Pro et plus : Réglages de l'iPhone, Bouton Action, Raccourci, puis Orion, « Parler à Orion ». ${siri}`}
      </p>
    </Section>
  );
}

/** L'agent à qui parle le geste (ou le raccourci du Mac) : sa dernière conversation s'ouvre. Orion par défaut. */
function TalkAgentRow({ label, talk, onChange }: { label: string; talk: TalkPrefs; onChange: (talk: TalkPrefs) => void }) {
  const agents = useAgents();
  return (
    <Row label={label} hint="Sa dernière conversation s'ouvre.">
      <select
        value={agents.some((a) => a.id === talk.agentId) ? talk.agentId : MASTER_ID}
        onChange={(e) => onChange({ ...talk, agentId: e.target.value })}
        className={fieldClass("mt-0 w-44")}
        aria-label={label}
      >
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * Mac : « Parler à Orion » depuis n'importe quelle app, par un raccourci clavier global (coupé par défaut), ou le lien
 * orion://parler que l'app Raccourcis sait ouvrir. Réglé sur ce Mac seulement.
 */
function TalkShortcutRows() {
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [taken, setTaken] = useState(false);
  useEffect(() => {
    void window.orion.preferences.get().then(setPrefs);
    void window.orion.talk.shortcutTaken().then(setTaken);
  }, []);
  if (!prefs) return null;
  const shortcut = prefs.talkShortcut ?? TALK_SHORTCUT_DEFAULTS;
  const talk = prefs.talk ?? { agentId: MASTER_ID, autoSend: true };
  const label = TALK_KEYS[shortcut.key].label;
  const set = async (patch: Partial<Preferences>) => {
    try {
      setPrefs(await window.orion.preferences.set(patch));
      setTaken(await window.orion.talk.shortcutTaken());
    } catch (e) {
      console.error(ipcError(e));
    }
  };
  const hint = !shortcut.enabled
    ? "Coupé."
    : taken
      ? `${label} est déjà pris par une autre app.`
      : `${label} fait passer Orion devant, sur la conversation, le curseur dans le champ : dicte avec la touche 🌐.`;
  return (
    <>
      <Row label="Parler à Orion depuis n'importe quelle app" hint={hint} warn={shortcut.enabled && taken}>
        <Toggle
          checked={shortcut.enabled}
          onChange={(enabled) => void set({ talkShortcut: { ...shortcut, enabled } })}
          label="Parler à Orion depuis n'importe quelle app"
        />
      </Row>
      {shortcut.enabled && (
        <>
          <Row label="Le raccourci" hint="⌃⌥Espace sert aussi à changer de clavier dans macOS : choisis-en un autre s'il est pris.">
            <Segmented
              value={shortcut.key}
              options={Object.entries(TALK_KEYS).map(([key, { label }]) => [key as keyof typeof TALK_KEYS, label])}
              onChange={(key) => void set({ talkShortcut: { ...shortcut, key } })}
            />
          </Row>
          <TalkAgentRow label="Le raccourci parle à" talk={talk} onChange={(next) => void set({ talk: next })} />
        </>
      )}
      <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        Dans l'app Raccourcis, l'action « Ouvrir des URL » avec orion://parler fait la même chose, et tu peux lui donner ton propre raccourci clavier.
      </p>
    </>
  );
}

/**
 * Le navigateur du Mac pour les agents (main/browserControl.ts) : l'activer, autoriser le pilotage dans le navigateur,
 * prendre la main, revoir ce que les agents y ont fait. Mac seulement, et seulement si le service le propose.
 */
function BrowserSection() {
  const [state, setState] = useState<BrowserState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // « Ouvrir le réglage » : la page s'est ouverte dans le navigateur, ou son adresse a été copiée (`false`).
  const [opened, setOpened] = useState<boolean | null>(null);

  useEffect(() => {
    void window.orion.browser.state().then(setState);
    return window.orion.onBrowser(setState);
  }, []);
  if (!state?.available) return null;

  const run = async (task: () => Promise<BrowserState | void>) => {
    setError(null);
    try {
      const next = await task();
      if (next) setState(next);
    } catch (e) {
      setError(ipcError(e));
    }
  };
  const { access } = state;
  const name = state.browser?.name ?? "ton navigateur";
  const ready = state.status === "ready" && state.connected;
  const hint = !access.enabled
    ? "Coupé : tes agents naviguent sur le serveur."
    : state.status === "missing"
      ? "Il faut Dia, Chrome 144 ou plus, ou un navigateur de la même famille."
      : state.status === "not_enabled"
        ? `${name} n'autorise pas encore le pilotage.`
        : state.status === "closed"
          ? `${name} est fermé : ouvre-le pour que tes agents s'en servent.`
          : !state.connected
            ? "Connexion au service de ton serveur…"
            : `Prêt · ${name}. Tes agents naviguent dans une fenêtre à eux, avec tes comptes, tant qu'Orion est ouvert.`;
  const journal = all ? state.journal : state.journal.slice(0, 5);

  return (
    <Section title={`${name} sur ce Mac`}>
      <Row label={`Les agents peuvent utiliser ${name} sur ce Mac`} hint={hint} warn={access.enabled && !ready}>
        <Toggle checked={access.enabled} onChange={(enabled) => void run(() => window.orion.browser.set({ enabled }))} label={`Les agents peuvent utiliser ${name} sur ce Mac`} />
      </Row>
      {state.unsupportedDefault && <p className="px-4 py-2.5 text-[12px] text-muted">{`${state.unsupportedDefault} ne se pilote pas encore : tes agents utilisent ${name}.`}</p>}
      {access.enabled && state.status === "not_enabled" && (
        <Row
          label={`Dans ${name}, autorise le pilotage`}
          hint={
            opened === false
              ? `L'adresse est copiée : colle-la dans ${name}, puis coche « Allow remote debugging for this browser instance ».`
              : `Dans l'onglet qu'Orion ouvre dans ${name}, coche « Allow remote debugging for this browser instance ».`
          }
        >
          <LinkButton onClick={() => void run(async () => setOpened((await window.orion.browser.openSetting()).opened))}>Ouvrir le réglage</LinkButton>
        </Row>
      )}
      {access.enabled && state.status === "ready" && !state.authorized && (
        <Row
          label={state.authorizing ? `Clique sur « Autoriser » dans ${name}` : `${name} n'a pas encore autorisé Orion`}
          hint={
            state.authorizing
              ? `${name} te le demande maintenant : une fois, tant qu'Orion et ${name} restent ouverts.`
              : `Sinon, ${name} te le demandera à la première action d'un agent, peut-être pendant que tu n'es pas là.`
          }
          warn={!state.authorizing}
        >
          {!state.authorizing && (
            <button onClick={() => void run(() => window.orion.browser.authorize())} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
              Autoriser Orion
            </button>
          )}
        </Row>
      )}
      {access.enabled && (state.userControl || state.active) && (
        <Row
          label={state.userControl ? "Tu as la main" : `${state.active!.agent} utilise ${name}`}
          hint={state.userControl ? "Tes agents attendent que tu la rendes." : "Pour taper un code ou un mot de passe toi-même : prends la main."}
        >
          <button
            onClick={() => void run(() => window.orion.browser.control(state.userControl ? "release" : "take"))}
            className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
          >
            {state.userControl ? "Rendre la main" : "Prendre la main"}
          </button>
        </Row>
      )}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Ce que tes agents ont fait dans {name}</p>
          <ol className="mt-2 space-y-1.5">
            {journal.map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="flex items-baseline gap-2 text-[12px]">
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${entry.ok ? "bg-hover text-muted" : "bg-danger/10 text-danger"}`}>{BROWSER_ACTIONS[entry.action] ?? entry.action}</span>
                <span className="selectable min-w-0 truncate">{entry.site ?? ""}</span>
                <span className="ml-auto shrink-0 text-faint">
                  {entry.agent ? `${entry.agent} · ` : ""}
                  {relativeTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
          {state.journal.length > 5 && (
            <button onClick={() => setAll((a) => !a)} className="mt-2 text-[12px] text-accent hover:underline">
              {all ? "Moins" : `Les ${state.journal.length} dernières`}
            </button>
          )}
        </div>
      )}
      {access.enabled && (
        <Row label="La fenêtre des agents" hint={`Elle se rouvre à leur prochaine action dans ${name}.`}>
          <button onClick={() => void run(() => window.orion.browser.closeWindow())} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Fermer
          </button>
        </Row>
      )}
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

/** Ce qu'une action de l'agent a fait, en un mot. */
const BROWSER_ACTIONS: Record<string, string> = {
  browser_navigate: "ouvre",
  browser_snapshot: "lit",
  browser_click: "clique",
  browser_type: "tape",
  browser_press: "touche",
  browser_scroll: "défile",
  browser_back: "revient",
  fill_code: "tape ton code de connexion",
  open_link: "ouvre ton lien de connexion",
};

const DECISION_TONE: Record<MacEntry["decision"], string> = {
  lecture: "bg-hover text-muted",
  toujours: "bg-accent-soft text-accent",
  "une fois": "bg-accent-soft text-accent",
  refusée: "bg-danger/10 text-danger",
  "sans réponse": "bg-hover text-muted",
  erreur: "bg-danger/10 text-danger",
};

/**
 * Le brief du matin (apps/sync/src/brief.ts), si le serveur le prépare : l'allumer, son heure, ce qui compte. Et, si le
 * serveur sait le faire (« night-facts », ticket #11), « Apprendre de mes conversations, la nuit » ; (« brief-drafts »,
 * ticket #10) « Prépare les brouillons tout seul » ; (« brain-mail », ticket #25) « Remplir le cerveau avec mes mails ».
 */
function BriefSection({
  prefs,
  onChange,
  onDream,
  onDrafts,
  onBrainMail,
}: {
  prefs: Preferences;
  onChange: (brief: BriefPrefs) => void;
  onDream: (dream: boolean) => void;
  onDrafts: (drafts: boolean) => void;
  onBrainMail: (on: boolean) => void;
}) {
  const [available, setAvailable] = useState(false);
  const [learns, setLearns] = useState(false);
  const [drafts, setDrafts] = useState(false);
  const [brainMail, setBrainMail] = useState(false);
  const brief = prefs.brief ?? BRIEF_DEFAULTS;
  const [focus, setFocus] = useState(brief.focus);
  // Relu à chaque synchro : juste après le lancement, le serveur n'a pas encore dit ce qu'il sait faire.
  useEffect(() => {
    const read = () => {
      void window.orion.brief.available().then(setAvailable, () => {});
      void window.orion.brief.learns().then(setLearns, () => {});
      void window.orion.brief.drafts().then(setDrafts, () => {});
      void window.orion.brain.mailAvailable().then(setBrainMail, () => {});
    };
    read();
    return window.orion.onSync(read);
  }, []);
  if (!available) return null;
  const set = (patch: Partial<BriefPrefs>) => onChange({ ...brief, ...patch });
  return (
    <Section title="Le brief du matin">
      <Row label="Le brief du matin" hint="Je lis tes nouveaux mails et ton agenda toutes les 30 minutes, sans faire travailler tes agents, et je prépare la page Aujourd'hui.">
        <Toggle checked={brief.enabled} onChange={(enabled) => set({ enabled })} label="Le brief du matin" />
      </Row>
      {brief.enabled && (
        <>
          <Row label="Me prévenir à" hint="Une notification, seulement s'il y a quelque chose.">
            <input type="time" value={brief.at} onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && set({ at: e.target.value })} className={fieldClass("mt-0 w-28")} />
          </Row>
          <div className="px-4 py-3">
            <p className="text-[14px] font-medium">Ce qui compte pour toi</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">Pour trier tes mails : « les mails de l'école et du comptable, pas les newsletters ».</p>
            <textarea
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              onBlur={() => focus.trim() !== brief.focus && set({ focus: focus.trim() })}
              maxLength={300}
              rows={2}
              placeholder="Les mails de l'école et du comptable…"
              className={fieldClass("mt-2 w-full resize-none")}
            />
          </div>
          {drafts && (
            <Row
              label="Prépare les brouillons tout seul"
              hint="Pour les mails importants qui attendent ta réponse, Orion lit le mail et prépare un brouillon dans la page Aujourd'hui, 3 par jour au plus. Rien ne part : tu relis, tu modifies, et l'envoi passe par ton feu vert."
            >
              <Toggle checked={prefs.briefDrafts === true} onChange={onDrafts} label="Prépare les brouillons tout seul" />
            </Row>
          )}
          {learns && (
            <Row
              label="Apprendre de mes conversations, la nuit"
              hint="Chaque nuit, Orion relit tes conversations récentes pour retenir ce qui revient. Tu le vois le matin, et tu le retires d'un clic. Rien ne part ailleurs que chez ton agent."
            >
              <Toggle checked={prefs.dream !== false} onChange={onDream} label="Apprendre de mes conversations, la nuit" />
            </Row>
          )}
          {brainMail && (
            <Row
              label="Remplir le cerveau avec mes mails"
              hint="Chaque nuit, Orion relit tes mails importants du jour et ceux que tu as envoyés, puis met à jour les pages des gens, des entreprises et des projets. Il laisse de côté les newsletters et les notifications. Tu vois le matin ce qui a changé."
            >
              <Toggle checked={prefs.brainMail === true} onChange={onBrainMail} label="Remplir le cerveau avec mes mails" />
            </Row>
          )}
        </>
      )}
    </Section>
  );
}

/**
 * Ce qui part sans te demander (ticket 42), si le serveur sait le faire (« sends-review ») : l'interrupteur « Laisser
 * partir ce que tu as demandé toi-même », et les règles « Toujours me demander » et « Laisser partir sans me demander ».
 */
function SendsSection({ prefs, onChange }: { prefs: Preferences; onChange: (sends: SendsPrefs) => void }) {
  const { list, available } = useSendRules();
  const [adding, setAdding] = useState<SendRule["effect"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!available) return null;
  const sends = prefs.sends ?? { auto: false };
  const remove = async (id: string) => {
    setError(null);
    try {
      await window.orion.sendRules.remove(id);
    } catch (e) {
      setError(ipcError(e));
    }
  };
  const group = (effect: SendRule["effect"], title: string, empty: string) => (
    <>
      <Row label={title} hint={rulesOf(list, effect).length ? undefined : empty}>
        {adding !== effect && (
          <button onClick={() => setAdding(effect)} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Ajouter une règle
          </button>
        )}
      </Row>
      {adding === effect && <RuleEditor initial={{ effect }} heading={false} onDone={() => setAdding(null)} onCancel={() => setAdding(null)} />}
      {rulesOf(list, effect).map((r) => (
        <div key={r.id} className="flex items-center gap-4 py-2.5 pr-4 pl-8">
          <p className="min-w-0 flex-1 text-[13px]">{r.label}</p>
          <button onClick={() => void remove(r.id)} className="shrink-0 text-[13px] font-medium text-danger hover:underline">
            Retirer
          </button>
        </div>
      ))}
    </>
  );
  return (
    <Section title="Ce qui part sans te demander">
      <Row
        label="Laisser partir ce que tu as demandé toi-même"
        hint="Quand tu demandes un envoi avec tes mots (« envoie à Paul : j'arrive à 20 h »), il part sans la fenêtre « Avant que ça parte ». Tu as 10 secondes pour l'annuler. Jamais pour une routine, un autre agent, ou un texte venu d'un mail ou d'un message reçu."
      >
        <Toggle checked={sends.auto} onChange={(auto) => onChange({ ...sends, auto, offeredAt: sends.offeredAt ?? Date.now() })} label="Laisser partir ce que tu as demandé toi-même" />
      </Row>
      {group("ask", "Toujours me demander", "Même un envoi demandé mot pour mot montre alors la fenêtre.")}
      {group("allow", "Laisser partir sans me demander", "Un agent, une application, une personne, une sorte de message (« un merci »), sans chiffre ni lien.")}
      {error && <p className="px-4 py-2 text-[12px] text-danger">{error}</p>}
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7">
      <h2 className="mb-2 px-1 section-label">{title}</h2>
      <div className="divide-y divide-border rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}

function Row({ label, hint, warn, children }: { label: string; hint?: string; warn?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3 phone:flex-wrap phone:gap-y-2.5">
      <div className="min-w-0 flex-1 phone:basis-[180px]">
        <p className="text-[14px] font-medium">{label}</p>
        {hint && <p className={`mt-0.5 text-[12px] leading-relaxed ${warn ? "text-warn-text" : "text-muted"}`}>{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/**
 * Ce que macOS fait des notifications d'Orion, avec une notification d'essai. macOS ne les affiche qu'à une app signée :
 * quand il les bloque, on le dit, et on rappelle que le Dock prend le relais (rebond et badge). Sur iOS, pas de Dock :
 * on renvoie vers les réglages de notifications d'Orion.
 */
function NotificationCheck() {
  const [status, setStatus] = useState<NotificationStatus>({ state: "unknown" });
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    void window.orion.notifications.status().then(setStatus);
    return window.orion.onNotificationStatus(setStatus);
  }, []);

  const test = async () => {
    setTesting(true);
    try {
      setStatus(await window.orion.notifications.test());
    } finally {
      setTesting(false);
    }
  };

  const blocked = status.state === "blocked";
  const hint = blocked
    ? isIOS
      ? "iOS les bloque : autorise les notifications d'Orion dans Réglages."
      : "macOS les bloque : l'icône du Dock rebondit et affiche un badge à la place. Une version non signée, comme en développement, ne peut pas en afficher."
    : status.state === "ok"
      ? `${systemName} affiche les notifications d'Orion.`
      : `Envoie une notification d'essai pour vérifier qu${isIOS ? "'iOS" : "e macOS"} l'affiche.`;

  return (
    <Row label={isIOS ? "Notifications d'iOS" : "Notifications de macOS"} hint={hint} warn={blocked}>
      <div className="flex items-center gap-2">
        {blocked && <LinkButton onClick={() => void window.orion.notifications.openSettings()}>{isIOS ? "Réglages" : "Réglages Système"}</LinkButton>}
        <button
          onClick={() => void test()}
          disabled={testing}
          className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
        >
          {testing ? "Envoi…" : blocked ? "Réessayer" : "Essayer"}
        </button>
      </div>
    </Row>
  );
}

/** Choix exclusif en pastilles (Tu / Vous, Clair / Sombre…). */
function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <div className="flex rounded-full bg-field p-0.5" role="radiogroup">
      {options.map(([key, label]) => (
        <button
          key={key}
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={`rounded-full px-3 py-1 text-[13px] font-medium ${value === key ? "bg-surface text-text shadow-[0_1px_3px_rgb(0_0_0/0.12)]" : "text-muted hover:bg-hover hover:text-text"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-10 rounded-full transition-colors ${checked ? "bg-accent hover:bg-[color-mix(in_srgb,var(--accent)_88%,var(--text))]" : "bg-[color-mix(in_srgb,var(--text)_18%,transparent)] hover:bg-[color-mix(in_srgb,var(--text)_26%,transparent)]"}`}
    >
      <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-[left] ${checked ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className="flex items-center gap-0.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
      {children} <ChevronRight size={14} className="text-faint" />
    </button>
  );
}
