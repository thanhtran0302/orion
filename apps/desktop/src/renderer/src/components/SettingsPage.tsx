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
        <h1 className="display text-[17px] font-semibold">Settings</h1>
        {!onBack && (
          <button onClick={onClose} className="touch-target no-drag ml-auto rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Close settings" title="Close (Esc)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="modal-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          {prefs && (
            <>
              <Section title="Profile">
                <Row label="Your first name" hint="Your agents call you this.">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => name.trim() !== prefs.name && void update({ name })}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    placeholder="Your first name"
                    maxLength={40}
                    className={fieldClass("mt-0 w-48")}
                  />
                </Row>
                <Row label="Your agents address you" hint="The tone of their replies (in languages that make the distinction).">
                  <Segmented value={prefs.address} options={[["tu", "Informal"], ["vous", "Formal"]]} onChange={(address) => void update({ address })} />
                </Row>
                <Row label="What your other assistants know about you" hint="Bring over your memory from ChatGPT, Claude or Grok.">
                  <LinkButton onClick={() => openMemoryImport()}>Import…</LinkButton>
                </Row>
              </Section>

              <AccountSections settings={settings} status={status} />

              <Section title="Appearance">
                <Row label="Theme">
                  <Segmented value={prefs.theme} options={[["system", "Automatic"], ["light", "Light"], ["dark", "Dark"]]} onChange={(theme) => void update({ theme })} />
                </Row>
                <Row label="Text size">
                  <Segmented value={prefs.textSize} options={[["normal", "Normal"], ["large", "Large"], ["larger", "Very large"]]} onChange={(textSize) => void update({ textSize })} />
                </Row>
              </Section>

              {/* Ticket 23 : la voix de l'appareil, quand tu écoutes une réponse ou qu'un agent lit les siennes. Sur cet appareil. */}
              <Section title="Voice">
                <Row label="Speed" hint={`When your agents read their replies to you, on ${thisDevice}.`}>
                  <Segmented
                    value={prefs.speechRate ?? "normal"}
                    options={[["slow", "Slow"], ["normal", "Normal"], ["fast", "Fast"]]}
                    onChange={(speechRate) => {
                      setSpeechRate(speechRate);
                      void update({ speechRate });
                    }}
                  />
                </Row>
                <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
                  For a more natural voice, download an “enhanced” voice: on iPhone, Settings, Accessibility, Spoken Content, Voices; on Mac, System Settings, Accessibility, Spoken Content.
                </p>
              </Section>

              <Section title="Notifications">
                <Row
                  label="Notify me when a reply is ready"
                  hint={`When Orion isn't in the foreground, and when an agent is waiting for your go-ahead. ${isIOS ? "Tapping" : "Clicking"} the notification reopens the conversation.`}
                >
                  <Toggle checked={prefs.notify} onChange={(notify) => void update({ notify })} label="Notify me when a reply is ready" />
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

              <Section title="Apps">
                <Row label="Connected apps" hint="Gmail, Calendar, GitHub, Notion…">
                  <LinkButton onClick={onOpenApps}>Manage</LinkButton>
                </Row>
              </Section>

              <DeviceAccessSection />

              <VaultSection />

              <AgentMailSection />

              <Section title="Usage">
                <Row label="This week" hint={week ? `${Math.round(week.percent)}% of your weekly limit.` : "By agent and day by day."}>
                  <LinkButton onClick={onOpenUsage}>View</LinkButton>
                </Row>
              </Section>

              {isIOS && <TalkSection talk={prefs.talk} onChange={(talk) => void update({ talk })} />}
              {!isIOS && !isWeb && <MacSection />}
              {!isIOS && !isWeb && <BrowserSection />}

              <Section title="Data">
                <Row
                  label="Conversation history"
                  hint={`Kept on ${synced ? `${thisDevice} and your server` : thisDevice}. Your agents, their memories and your apps aren't affected.`}
                >
                  <button
                    onClick={async () => {
                      const where = synced ? "from all your devices" : `from ${thisDevice}`;
                      if (!confirm(`Erase all conversations ${where}? This can't be undone.`)) return;
                      try {
                        await window.orion.conversations.clear();
                        onCleared();
                      } catch (e) {
                        setError(ipcError(e));
                      }
                    }}
                    className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium text-danger hover:border-danger hover:bg-hover"
                  >
                    Erase
                  </button>
                </Row>
              </Section>

              <Section title="Advanced">
                <Row label="Usage limit" hint="What counts as 100% in “Usage”, each week. The same on all your devices.">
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
                      aria-label="Usage limit per week, in dollars"
                    />
                    $ per week
                  </span>
                </Row>
                {sync.state !== "off" && (
                  <Row label="Sync" hint={syncHint(sync)} warn={sync.state === "error"}>
                    <button
                      onClick={async () => setSync(await window.orion.sync.now())}
                      className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
                    >
                      {sync.state === "absent" ? "Check" : "Sync"}
                    </button>
                  </Row>
                )}
                <Row label="What's new" hint="What changes in each version of Orion.">
                  <LinkButton onClick={() => openWhatsNew()}>View</LinkButton>
                </Row>
                {version && (
                  <Row label="Orion version" hint={updateHint(updater)}>
                    {updater.state === "ready" ? (
                      <button onClick={() => void window.orion.updates.install()} className="send-button rounded-full px-3.5 py-1.5 text-[13px] font-medium">
                        {isIOS ? "Update" : "Restart"}
                      </button>
                    ) : updater.state === "idle" || updater.state === "error" ? (
                      <button
                        onClick={async () => setUpdater(await window.orion.updates.check())}
                        className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
                      >
                        Check for updates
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
      if (sync.lost) return `Connection to your server lost: Orion is retrying.${sync.heard ? ` Last sign from your server ${relativeTime(sync.heard)}.` : ""}`;
      return `Your agents and conversations are the same on all your devices. Last sync ${relativeTime(sync.at)}.`;
    case "syncing":
      return "Syncing…";
    case "absent":
      return "Your server doesn't have Orion's sync service: each device keeps its own data.";
    case "error":
      return `Sync failed: ${friendlyError(sync.error, "the service isn't responding right now.")}`;
    default:
      return "";
  }
}

/** Où en est la mise à jour, en une phrase. */
function updateHint(update: UpdateStatus): string | undefined {
  switch (update.state) {
    case "checking":
      return "Checking for an update…";
    case "downloading":
      return `Downloading version ${update.version}… ${update.percent}%`;
    case "ready":
      return isIOS ? "A new version of Orion is waiting for you in TestFlight." : isWeb ? "Reload the page to get the new version." : `Version ${update.version} is ready. It installs when you restart.`;
    case "error":
      return "Can't check for updates right now.";
    case "idle":
      return "Orion is up to date.";
    default:
      // Sur iOS, les nouvelles versions passent par TestFlight ou l'App Store.
      return isIOS ? "Updates install from TestFlight or the App Store." : isWeb ? "This page updates itself." : undefined;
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
  const again = settings.mode === "server" ? "with the Hermes API key" : "with your email";
  const signOut = () => {
    if (confirm(`Sign out of ${thisDevice}? You can sign in again ${again}.`)) void run(() => window.orion.account.signOut());
  };
  const disconnect = (device: ConnectedDevice) => {
    if (!confirm(`Sign out “${device.name}”? It won't have access to Orion until it signs in again ${again}.`)) return;
    void run(async () => {
      await window.orion.devices.remove(device.id);
      await load();
    });
  };
  const state = status.state === "ok" ? `Signed in on ${thisDevice}.` : status.state === "error" ? "Your server isn't responding right now." : "Connecting…";

  return (
    <>
      <Section title="Account">
        {/* L'espace du compte n'existe qu'avec un compte Orion, pas avec ton propre serveur. */}
        {isWeb && settings.mode !== "server" && (
          <Row label="Space" hint="Availability, storage, usage and invoices.">
            <a href="/espace" className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
              Open
            </a>
          </Row>
        )}
        <Row label={settings.email ?? (settings.mode === "server" ? hostOf(settings.url) || "Your server" : "Your account")} hint={state} warn={status.state === "error"}>
          <button onClick={signOut} disabled={busy} className={DANGER_BUTTON}>
            Sign out
          </button>
        </Row>
      </Section>

      {list && (list.length > 0 || error) && (
        <Section title="Devices">
          {list.map((device) => {
            const Icon = device.platform ? PLATFORM_ICONS[device.platform] : KeyRound;
            return (
              <div key={device.id} className="flex items-center gap-3 px-4 py-3">
                <Icon size={18} className="shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium">{device.name}</p>
                  <p className="mt-0.5 text-[12px] text-muted">{device.current ? "This device" : `Last seen ${relativeTime(device.lastSeenAt)}`}</p>
                </div>
                {!device.current && (
                  <button onClick={() => disconnect(device)} disabled={busy} className={DANGER_BUTTON}>
                    Sign out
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
  const received = (n: number) => (n === 0 ? "no email received" : `${n} email${n > 1 ? "s" : ""} received`);
  return (
    <Section title="Your agents' mail">
      {addresses.length === 0 ? (
        <p className="px-4 py-3 text-[13px] leading-relaxed text-muted">
          Each agent can have its own address, to sign up on a site and receive codes, quotes and invoices without going through your inbox. It's created in its profile, Mail tab.
        </p>
      ) : (
        addresses.map((a) => {
          const agent = agents.find((x) => x.id === a.agentId);
          const month = usage?.addresses[a.address];
          return (
            <Row
              key={a.agentId}
              label={agent?.name ?? a.display}
              hint={[a.email, a.state === "closed" ? "closed" : "", month ? `this month: ${received(month.received)}` : ""].filter(Boolean).join(" · ")}
            >
              <LinkButton onClick={() => openAgentMail(a.agentId)}>Its inbox</LinkButton>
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
    if (!confirm(`Remove your login to ${login.label} (${login.username}) from your vault? Your agents won't be able to sign in there on their own anymore.`)) return;
    setError(null);
    try {
      await window.orion.vault.remove(login.id);
      setLogins((all) => all.filter((l) => l.id !== login.id));
    } catch (e) {
      setError(ipcError(e));
    }
  };

  const removeAddress = async (address: VaultAddress) => {
    if (!confirm(`Remove your address “${address.label}” for ${hostOf(address.origin)} from your vault? Your agents won't be able to fill it in on this site anymore.`)) return;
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
      Cancel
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
                Replace
              </button>
              <button onClick={() => void remove(login)} className={DANGER_BUTTON}>
                Remove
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
            submit="Store in my vault"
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
          label={logins.length ? "Add a login" : "No logins yet"}
          hint="Your passwords are encrypted on your server. Your agents use them to sign in to your sites, without ever reading them. Keep them somewhere else too: a lost server takes its vault with it."
        >
          <button onClick={() => setAdding("login")} className={SECONDARY_BUTTON}>
            Add
          </button>
        </Row>
      )}
    </>
  );

  // Un serveur sans les adresses : la section d'avant, sans titres de parties.
  if (addresses === null) {
    return (
      <Section title="Vault">
        {loginRows}
        {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
      </Section>
    );
  }

  return (
    <Section title="Vault">
      <VaultPart title="Logins">{loginRows}</VaultPart>
      <VaultPart title="Addresses">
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
                  Edit
                </button>
                <button onClick={() => void removeAddress(address)} className={DANGER_BUTTON}>
                  Remove
                </button>
              </div>
            </div>
            {replacing === address.id && (
              <AddressForm
                site={hostOf(address.origin)}
                label={address.label}
                note="Your vault never shows a stored address again: write it in full."
                submit="Save"
                onSubmit={async (input) => {
                  const next = await window.orion.vault.replaceAddress(address.id, input);
                  setAddresses((all) => (all ?? []).map((a) => (a.id === address.id ? next : a)));
                  setReplacing(null);
                }}
              >
                <button type="button" onClick={() => setReplacing(null)} className="text-[13px] font-medium text-muted hover:text-text">
                  Cancel
                </button>
              </AddressForm>
            )}
          </div>
        ))}
        {adding === "address" ? (
          <div className="px-4 pt-1 pb-4">
            <AddressForm
              submit="Store in my vault"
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
            label={addresses.length ? "Add an address" : "No addresses yet"}
            hint="Encrypted on your server. Your agents fill them in for a delivery or a form, only on the site chosen for each one."
          >
            <button onClick={() => setAdding("address")} className={SECONDARY_BUTTON}>
              Add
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
  location: "Location",
  contacts: "Contacts",
  calendar: "Calendar",
  reminders: "Reminders",
  photos: "Photos",
  files: "Files",
  notes: "Notes",
  messages: "Messages",
  calls: "Calls",
  codes: "Sign-in codes",
};

const KIND_HINTS: Record<DeviceKind, string> = {
  location: "Where you are, for “near me”, a trip or the weather.",
  contacts: "Find a number, an address, a birthday.",
  calendar: `The calendars on ${thisDevice}: iCloud, Google, Exchange…`,
  reminders: "Your lists and what you still have to do.",
  photos: "Find a photo and look at it: a receipt, a document, a memory.",
  files: "The folders you choose, and only those.",
  notes: "Your notes from the Notes app.",
  messages: "Read your iMessage and SMS conversations, and send a message, only after your approval.",
  calls: "Your call history, and start a call: macOS asks you to confirm.",
  codes: "When your agent signs in to a site for you: your Mac reads the code received by SMS and types it in the page. Only that code, never the rest of your messages; never those from your bank or a payment.",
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
  const settingsName = isIOS ? "Settings" : isWeb ? "the browser" : "System Settings";
  const anyOn = state.kinds.some((k) => k.enabled);
  const status = !state.available
    ? "Your server's service doesn't relay these requests yet: your agents can't read anything for now."
    : anyOn && !state.connected
      ? "Connecting to your server's service…"
      : `${state.changes ? "When a task needs it" : "Read-only, when a task needs it"}, while Orion is open${isIOS ? ` on ${thisDevice}` : ""}. ${systemName} asks for your approval the first time.${
          state.changes ? " To add, edit or delete an event, a reminder or a contact, your agents ask you first, according to each one's trust level." : ""
        }`;
  const journal = all ? state.journal : state.journal.slice(0, 5);

  const hintOf = (k: DeviceKindState): { text: string; warn: boolean; settings: boolean } => {
    if (k.permission === "unsupported") return { text: `Not available on ${thisDevice} with this version of Orion.`, warn: false, settings: false };
    if (k.permission === "denied" && FULL_DISK.includes(k.kind)) {
      return { text: "Full Disk Access is needed: in System Settings, Privacy & Security, Full Disk Access, turn on Orion (or add it with “+” if it isn't there). Then quit and reopen Orion, and turn it back on.", warn: true, settings: true };
    }
    if (k.permission === "denied") return { text: `${systemName} denies it to Orion: allow it in ${settingsName}, then turn it back on.`, warn: true, settings: true };
    if (k.enabled && k.permission === "limited") {
      return { text: k.kind === "photos" ? "Limited access: only the photos you chose." : "Limited access: only what you chose.", warn: false, settings: true };
    }
    if (k.enabled && k.kind === "files" && state.folders.length === 0) return { text: "No shared folder: add one.", warn: true, settings: false };
    return { text: KIND_HINTS[k.kind], warn: false, settings: false };
  };

  return (
    <Section title="What your agents can read">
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
                        aria-label={`Stop sharing ${folder.name}`}
                        title="Stop sharing"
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
                    <FolderPlus size={13} /> Add a folder
                  </button>
                </div>
              </div>
            )}
            {k.kind === "codes" && k.enabled && k.permission !== "denied" && state.codes && <LoginCodeRows codes={state.codes} onChange={setCodes} />}
          </div>
        );
      })}
      {isIOS && <p className="px-4 py-2.5 text-[12px] text-muted">Notes, messages and calls are read from the Mac: iOS doesn't open them to any app.</p>}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">{state.changes ? "What your agents read or changed" : "What your agents read"}</p>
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
              {all ? "Less" : `The last ${state.journal.length}`}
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
          label="Also in your emails"
          hint="If the code doesn't arrive by SMS, your server looks for it in your Gmail inboxes: only in an email from that site, received in the last 5 minutes. A sign-in link from the same site opens in your agent's page."
        >
          <span className={busy ? "pointer-events-none opacity-50" : undefined}>
            <Toggle checked={codes.mail} onChange={(mail) => void change({ mail })} label="Also in your emails" />
          </span>
        </Row>
      )}
      <div className="px-4 pt-1 pb-3">
        <p className="text-[14px] font-medium">Never read codes from…</p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
          Your bank, your payments, Apple, Google, Microsoft, your carrier and your digital identity are never read. Add the sites you keep to yourself. At most 10 codes per hour, and 3 per site.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {codes.never.map((host) => (
            <span key={host} className="flex items-center gap-1 rounded-full border border-border py-1 pr-1 pl-3 text-[12px]">
              {host}
              <button
                onClick={() => void change({ never: codes.never.filter((h) => h !== host) })}
                disabled={busy}
                className="rounded-full p-1 text-faint hover:bg-hover hover:text-text"
                aria-label={`Remove ${host}`}
                title="Remove"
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
              placeholder="ebay.com"
              aria-label="A site whose codes are never read"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={fieldClass("mt-0 w-40 py-1.5 text-[13px]")}
            />
            <button type="submit" disabled={busy || !site.trim()} className={SECONDARY_BUTTON}>
              Add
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
    ? "Your server's service doesn't offer the Mac terminal yet."
    : !access.enabled
      ? "Off: no agent can run a command on this Mac."
      : state.connected
        ? "Your agents can run commands here, with your permissions, while Orion is open."
        : "Connecting to your server's service…";
  const journal = all ? state.journal : state.journal.slice(0, 5);

  return (
    <Section title="This Mac">
      <Row label="Agents can use this Mac" hint={hint} warn={access.enabled && !state.connected}>
        <Toggle checked={access.enabled} onChange={(enabled) => void run(() => window.orion.mac.set({ enabled }))} label="Agents can use this Mac" />
      </Row>
      {access.enabled && (
        <Row
          label="Without your go-ahead"
          hint={
            access.level === "read"
              ? "What only reads goes through on its own; the rest waits for your go-ahead. Sensitive files (keys, passwords, tokens) always ask."
              : "Nothing: every command waits for your go-ahead, even to read. Your “always” permissions are set aside."
          }
        >
          <Segmented value={access.level} options={[["read", "Reading"], ["ask", "Nothing"]]} onChange={(level) => void run(() => window.orion.mac.set({ level }))} />
        </Row>
      )}
      {access.always.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Always allowed</p>
          <p className="mt-0.5 text-[12px] text-muted">These commands go through without asking. Remove one so it asks for your go-ahead again.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {access.always.map((rule) => (
              <span key={rule} className="flex items-center gap-1 rounded-full border border-border py-1 pr-1 pl-3 font-mono text-[12px]">
                {rule}
                <button onClick={() => void run(() => window.orion.mac.forget(rule))} className="rounded-full p-1 text-faint hover:bg-hover hover:text-text" aria-label={`Remove ${rule}`} title="Remove">
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Latest commands</p>
          <ol className="mt-2 space-y-1.5">
            {journal.map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="flex items-baseline gap-2 text-[12px]">
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${DECISION_TONE[entry.decision]}`}>{DECISION_LABEL[entry.decision] ?? entry.decision}</span>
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
              {all ? "Less" : `The last ${state.journal.length}`}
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
  const siri = `Or ask Siri: “Talk to Orion”${other ? `, “Talk to ${other} in Orion”` : ""}.`;
  return (
    <Section title={device === "iPad" ? "Siri and Shortcuts" : "Action button and Siri"}>
      <TalkAgentRow label="The gesture talks to" talk={talk} onChange={onChange} />
      <Row
        label="Send when I stop talking"
        hint={talk.autoSend ? "A little over a second of silence, and the message goes." : "Off, you send with a tap on the arrow."}
      >
        <Toggle checked={talk.autoSend} onChange={(autoSend) => onChange({ ...talk, autoSend })} label="Send when I stop talking" />
      </Row>
      <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        {device === "iPad"
          ? `In the Shortcuts app, the “Talk to Orion” action. ${siri}`
          : `On iPhone 15 Pro and later: iPhone Settings, Action Button, Shortcut, then Orion, “Talk to Orion”. ${siri}`}
      </p>
    </Section>
  );
}

/** L'agent à qui parle le geste (ou le raccourci du Mac) : sa dernière conversation s'ouvre. Orion par défaut. */
function TalkAgentRow({ label, talk, onChange }: { label: string; talk: TalkPrefs; onChange: (talk: TalkPrefs) => void }) {
  const agents = useAgents();
  return (
    <Row label={label} hint="Its latest conversation opens.">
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
    ? "Off."
    : taken
      ? `${label} is already taken by another app.`
      : `${label} brings Orion to the front, on the conversation, cursor in the field: dictate with the 🌐 key.`;
  return (
    <>
      <Row label="Talk to Orion from any app" hint={hint} warn={shortcut.enabled && taken}>
        <Toggle
          checked={shortcut.enabled}
          onChange={(enabled) => void set({ talkShortcut: { ...shortcut, enabled } })}
          label="Talk to Orion from any app"
        />
      </Row>
      {shortcut.enabled && (
        <>
          <Row label="The shortcut" hint="⌃⌥Space is also used to switch keyboards in macOS: choose another one if it's taken.">
            <Segmented
              value={shortcut.key}
              options={Object.entries(TALK_KEYS).map(([key, { label }]) => [key as keyof typeof TALK_KEYS, label])}
              onChange={(key) => void set({ talkShortcut: { ...shortcut, key } })}
            />
          </Row>
          <TalkAgentRow label="The shortcut talks to" talk={talk} onChange={(next) => void set({ talk: next })} />
        </>
      )}
      <p className="px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        In the Shortcuts app, the “Open URLs” action with orion://parler does the same thing, and you can give it your own keyboard shortcut.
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
  const name = state.browser?.name ?? "your browser";
  const ready = state.status === "ready" && state.connected;
  const hint = !access.enabled
    ? "Off: your agents browse on the server."
    : state.status === "missing"
      ? "Dia, Chrome 144 or later, or a browser from the same family is needed."
      : state.status === "not_enabled"
        ? `${name} doesn't allow control yet.`
        : state.status === "closed"
          ? `${name} is closed: open it so your agents can use it.`
          : !state.connected
            ? "Connecting to your server's service…"
            : `Ready · ${name}. Your agents browse in a window of their own, with your accounts, while Orion is open.`;
  const journal = all ? state.journal : state.journal.slice(0, 5);

  return (
    <Section title={`${name} on this Mac`}>
      <Row label={`Agents can use ${name} on this Mac`} hint={hint} warn={access.enabled && !ready}>
        <Toggle checked={access.enabled} onChange={(enabled) => void run(() => window.orion.browser.set({ enabled }))} label={`Agents can use ${name} on this Mac`} />
      </Row>
      {state.unsupportedDefault && <p className="px-4 py-2.5 text-[12px] text-muted">{`${state.unsupportedDefault} can't be controlled yet: your agents use ${name}.`}</p>}
      {access.enabled && state.status === "not_enabled" && (
        <Row
          label={`In ${name}, allow control`}
          hint={
            opened === false
              ? `The address is copied: paste it in ${name}, then check “Allow remote debugging for this browser instance”.`
              : `In the tab Orion opens in ${name}, check “Allow remote debugging for this browser instance”.`
          }
        >
          <LinkButton onClick={() => void run(async () => setOpened((await window.orion.browser.openSetting()).opened))}>Open the setting</LinkButton>
        </Row>
      )}
      {access.enabled && state.status === "ready" && !state.authorized && (
        <Row
          label={state.authorizing ? `Click “Allow” in ${name}` : `${name} hasn't allowed Orion yet`}
          hint={
            state.authorizing
              ? `${name} is asking you now: once, as long as Orion and ${name} stay open.`
              : `Otherwise, ${name} will ask you at an agent's first action, maybe while you're away.`
          }
          warn={!state.authorizing}
        >
          {!state.authorizing && (
            <button onClick={() => void run(() => window.orion.browser.authorize())} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
              Allow Orion
            </button>
          )}
        </Row>
      )}
      {access.enabled && (state.userControl || state.active) && (
        <Row
          label={state.userControl ? "You have control" : `${state.active!.agent} is using ${name}`}
          hint={state.userControl ? "Your agents are waiting for you to give it back." : "To type a code or a password yourself: take control."}
        >
          <button
            onClick={() => void run(() => window.orion.browser.control(state.userControl ? "release" : "take"))}
            className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
          >
            {state.userControl ? "Give back control" : "Take control"}
          </button>
        </Row>
      )}
      {state.journal.length > 0 && (
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">What your agents did in {name}</p>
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
              {all ? "Less" : `The last ${state.journal.length}`}
            </button>
          )}
        </div>
      )}
      {access.enabled && (
        <Row label="The agents' window" hint={`It reopens at their next action in ${name}.`}>
          <button onClick={() => void run(() => window.orion.browser.closeWindow())} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Close
          </button>
        </Row>
      )}
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

/** Ce qu'une action de l'agent a fait, en un mot. */
const BROWSER_ACTIONS: Record<string, string> = {
  browser_navigate: "opens",
  browser_snapshot: "reads",
  browser_click: "clicks",
  browser_type: "types",
  browser_press: "presses",
  browser_scroll: "scrolls",
  browser_back: "goes back",
  fill_code: "types your sign-in code",
  open_link: "opens your sign-in link",
};

const DECISION_TONE: Record<MacEntry["decision"], string> = {
  lecture: "bg-hover text-muted",
  toujours: "bg-accent-soft text-accent",
  "une fois": "bg-accent-soft text-accent",
  refusée: "bg-danger/10 text-danger",
  "sans réponse": "bg-hover text-muted",
  erreur: "bg-danger/10 text-danger",
};

/** Les décisions du journal du terminal, gardées telles quelles (types.ts), en mots. */
const DECISION_LABEL: Record<MacEntry["decision"], string> = {
  lecture: "read",
  toujours: "always",
  "une fois": "once",
  refusée: "denied",
  "sans réponse": "no answer",
  erreur: "error",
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
    <Section title="Morning brief">
      <Row label="Morning brief" hint="I read your new emails and your calendar every 30 minutes, without putting your agents to work, and I prepare the Today page.">
        <Toggle checked={brief.enabled} onChange={(enabled) => set({ enabled })} label="Morning brief" />
      </Row>
      {brief.enabled && (
        <>
          <Row label="Notify me at" hint="A notification, only if there's something.">
            <input type="time" value={brief.at} onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && set({ at: e.target.value })} className={fieldClass("mt-0 w-28")} />
          </Row>
          <div className="px-4 py-3">
            <p className="text-[14px] font-medium">What matters to you</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">To sort your emails: “emails from the school and the accountant, not newsletters”.</p>
            <textarea
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              onBlur={() => focus.trim() !== brief.focus && set({ focus: focus.trim() })}
              maxLength={300}
              rows={2}
              placeholder="Emails from the school and the accountant…"
              className={fieldClass("mt-2 w-full resize-none")}
            />
          </div>
          {drafts && (
            <Row
              label="Prepare drafts on its own"
              hint="For important emails waiting for your reply, Orion reads the email and prepares a draft in the Today page, 3 per day at most. Nothing goes out: you review, you edit, and sending needs your go-ahead."
            >
              <Toggle checked={prefs.briefDrafts === true} onChange={onDrafts} label="Prepare drafts on its own" />
            </Row>
          )}
          {learns && (
            <Row
              label="Learn from my conversations, at night"
              hint="Every night, Orion rereads your recent conversations to remember what keeps coming up. You see it in the morning, and you remove it with a click. Nothing goes anywhere other than your agent."
            >
              <Toggle checked={prefs.dream !== false} onChange={onDream} label="Learn from my conversations, at night" />
            </Row>
          )}
          {brainMail && (
            <Row
              label="Fill the brain with my emails"
              hint="Every night, Orion rereads your important emails of the day and the ones you sent, then updates the pages of people, companies and projects. It leaves out newsletters and notifications. You see in the morning what changed."
            >
              <Toggle checked={prefs.brainMail === true} onChange={onBrainMail} label="Fill the brain with my emails" />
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
            Add a rule
          </button>
        )}
      </Row>
      {adding === effect && <RuleEditor initial={{ effect }} heading={false} onDone={() => setAdding(null)} onCancel={() => setAdding(null)} />}
      {rulesOf(list, effect).map((r) => (
        <div key={r.id} className="flex items-center gap-4 py-2.5 pr-4 pl-8">
          <p className="min-w-0 flex-1 text-[13px]">{r.label}</p>
          <button onClick={() => void remove(r.id)} className="shrink-0 text-[13px] font-medium text-danger hover:underline">
            Remove
          </button>
        </div>
      ))}
    </>
  );
  return (
    <Section title="What goes out without asking you">
      <Row
        label="Let go what you asked for yourself"
        hint="When you ask for a send in your own words (“send to Paul: I'll be there at 8 pm”), it goes out without the “Before it goes out” window. You have 10 seconds to cancel it. Never for a routine, another agent, or a text that came from an email or a message received."
      >
        <Toggle checked={sends.auto} onChange={(auto) => onChange({ ...sends, auto, offeredAt: sends.offeredAt ?? Date.now() })} label="Let go what you asked for yourself" />
      </Row>
      {group("ask", "Always ask me", "Even a send requested word for word then shows the window.")}
      {group("allow", "Let it go without asking me", "An agent, an app, a person, a kind of message (“a thank-you”), without numbers or links.")}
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
      ? "iOS blocks them: allow Orion's notifications in Settings."
      : "macOS blocks them: the Dock icon bounces and shows a badge instead. An unsigned build, like in development, can't show any."
    : status.state === "ok"
      ? `${systemName} shows Orion's notifications.`
      : `Send a test notification to check that ${isIOS ? "iOS" : "macOS"} shows it.`;

  return (
    <Row label={isIOS ? "iOS notifications" : "macOS notifications"} hint={hint} warn={blocked}>
      <div className="flex items-center gap-2">
        {blocked && <LinkButton onClick={() => void window.orion.notifications.openSettings()}>{isIOS ? "Settings" : "System Settings"}</LinkButton>}
        <button
          onClick={() => void test()}
          disabled={testing}
          className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
        >
          {testing ? "Sending…" : blocked ? "Try again" : "Try it"}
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
