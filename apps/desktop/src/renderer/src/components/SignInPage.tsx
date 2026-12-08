import { Loader2, Server, WifiOff, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { ORIONSPACE_ACCOUNTS } from "@shared/edition";
import type { AccountFailure, Settings } from "@shared/types";
import { fieldClass, ipcError } from "./Modal";
import { OrionMark } from "./OrionMark";

type Props = { settings: Settings; onSignedIn: (settings: Settings) => void };

/** `stopped` : le code a déjà servi (serveur en préparation, pas à jour, injoignable…) : il en faut un nouveau. */
type Step = { step: "email" } | { step: "code" } | { step: "stopped"; title: string; hint?: string } | { step: "server" };

/** Le code ne marche pas, ou le service est injoignable : on reste sur le code. Le reste demande un nouveau code. */
const STAY_ON_CODE = new Set(["invalid_code", "rate_limited", "unreachable", "unavailable", "invalid_request", "starting"]);
/** Entre deux envois du code, sans attendre que le service le refuse. */
const RESEND_MS = 30_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * La page de connexion, en plein écran : au premier lancement, après Se déconnecter, et quand la clé de cet appareil est
 * refusée (le message du contrat en haut). L'e-mail, puis le code à 6 chiffres reçu, sans quitter l'app
 * (main/signin.ts). Ou, sans compte, « Utiliser ton propre serveur » : l'adresse et la clé de l'API Hermes. Une carte
 * centrée sur Mac et iPad ; sur iPhone, la page entière, au-dessus du clavier. Le code ouvert (`ORIONSPACE_ACCOUNTS` à
 * false) n'a pas de comptes : seulement « Ton propre serveur ».
 */
export function SignInPage({ settings, onSignedIn }: Props) {
  const [step, setStep] = useState<Step>({ step: settings.mode === "server" || !ORIONSPACE_ACCOUNTS ? "server" : "email" });
  const [serverUrl, setServerUrl] = useState(settings.mode === "server" ? settings.url : "");
  const [hermesKey, setHermesKey] = useState("");
  const [email, setEmail] = useState(settings.email ?? "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Quand « Renvoyer le code » (ou un nouvel envoi après un refus) redevient possible. */
  const [waitUntil, setWaitUntil] = useState(0);
  const now = useNow(waitUntil);
  const online = useOnline();
  const codeRef = useRef<HTMLInputElement>(null);
  const wait = Math.max(0, Math.ceil((waitUntil - now) / 1000));

  const fail = (failure: AccountFailure) => {
    if (failure.retryAfter) setWaitUntil(Date.now() + failure.retryAfter * 1000);
    setError(failure.message);
  };

  const sendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.orion.account.sendCode(email.trim());
      if (!result.ok) return fail(result);
      setStep({ step: "code" });
      setCode("");
      setWaitUntil(Date.now() + RESEND_MS);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (digits: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.orion.account.signIn(email.trim(), digits);
      if (result.ok) return onSignedIn(result.settings);
      if (STAY_ON_CODE.has(result.code)) {
        setCode("");
        return fail(result);
      }
      setStep(stopped(result));
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  const connectServer = async (e: FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !hermesKey.trim() || busy || !online) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.orion.account.signInWithKey(serverUrl.trim(), hermesKey.trim());
      if (result.ok) return onSignedIn(result.settings);
      setError(result.message);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  const chooseServer = (server: boolean) => {
    setStep({ step: server ? "server" : "email" });
    setCode("");
    setHermesKey("");
    setError(null);
  };

  // Le champ du code prend la main dès qu'il apparaît, et après un code refusé.
  useEffect(() => {
    if (step.step === "code" && !busy) codeRef.current?.focus();
  }, [step.step, busy]);

  const typeCode = (value: string) => {
    // Coller « 417 203 » ou « Ton code : 417203 » marche aussi : seuls les chiffres comptent.
    const digits = value.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits !== code) setError(null);
    if (digits.length === 6 && !busy) void verify(digits);
  };

  const submitEmail = (e: FormEvent) => {
    e.preventDefault();
    if (EMAIL.test(email.trim()) && !busy && online && wait === 0) void sendCode();
  };

  const changeEmail = () => {
    setStep({ step: "email" });
    setCode("");
    setError(null);
    setWaitUntil(0);
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-bg">
      {/* Mac : de quoi déplacer la fenêtre. iPhone : la barre d'état. */}
      <div className="drag safe-top h-[52px] shrink-0 phone:h-2" />
      <div className="modal-scroll safe-bottom flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 phone:px-5">
        <div className="my-auto w-full max-w-[400px] rounded-panel bg-surface px-8 py-9 shadow-overlay phone:rounded-none phone:bg-transparent phone:px-1 phone:py-6 phone:shadow-none">
          <OrionMark size={56} glow />

          {settings.notice && (step.step === "email" || step.step === "server") && (
            <p className="mt-6 rounded-xl border border-warn-border bg-warn-bg px-3.5 py-2.5 text-[13px] text-warn-text">{settings.notice}</p>
          )}
          {!online && (
            <p className="mt-6 flex items-center gap-2 rounded-xl bg-field px-3.5 py-2.5 text-[13px] text-muted">
              <WifiOff size={15} className="shrink-0" /> Tu n'es pas connecté à Internet.
            </p>
          )}

          {step.step === "email" && (
            <form onSubmit={submitEmail} noValidate>
              <h1 className="display mt-6 text-[24px] font-semibold">Connecte-toi à Orion</h1>
              <p className="mt-2 text-[14px] leading-relaxed text-muted">Entre ton e-mail : on t'envoie un code. Première fois&nbsp;? Ton compte se crée tout seul.</p>
              <label htmlFor="signin-email" className="sr-only">
                Ton e-mail
              </label>
              <input
                id="signin-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ton.email@exemple.fr"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                className={fieldClass("mt-6 py-3 text-[16px]")}
              />
              <button
                type="submit"
                disabled={!EMAIL.test(email.trim()) || busy || !online || wait > 0}
                className="send-button mt-3 flex w-full items-center justify-center gap-2 rounded-full px-4 py-3 text-[15px] font-medium disabled:opacity-40"
              >
                {busy && <Loader2 size={16} className="animate-spin" />}
                {wait > 0 ? `Réessaie dans ${clock(wait)}` : "Recevoir un code"}
              </button>
              <button type="button" onClick={() => chooseServer(true)} className="mx-auto mt-5 flex items-center gap-1.5 text-[13px] text-muted hover:text-text">
                <Server size={14} /> Utiliser ton propre serveur
              </button>
            </form>
          )}

          {step.step === "server" && (
            <form onSubmit={(e) => void connectServer(e)} noValidate>
              <h1 className="display mt-6 text-[24px] font-semibold">Ton propre serveur</h1>
              <p className="mt-2 text-[14px] leading-relaxed text-muted">
                L'adresse d'Orion Sync sur ton serveur, et la clé de l'API Hermes (API_SERVER_KEY). Elle sert une fois : ton serveur donne à cet appareil sa propre clé.
              </p>
              <label htmlFor="signin-server" className="mt-6 block text-[13px] font-medium">
                Adresse du serveur
              </label>
              <input
                id="signin-server"
                type="url"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="https://orion.exemple.fr"
                autoComplete="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                className={fieldClass("mt-1.5 py-3 text-[16px]")}
              />
              <label htmlFor="signin-key" className="mt-4 block text-[13px] font-medium">
                Clé de l'API Hermes
              </label>
              <input
                id="signin-key"
                type="password"
                value={hermesKey}
                onChange={(e) => setHermesKey(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={fieldClass("mt-1.5 py-3 text-[16px]")}
              />
              <button
                type="submit"
                disabled={!serverUrl.trim() || !hermesKey.trim() || busy || !online}
                className="send-button mt-4 flex w-full items-center justify-center gap-2 rounded-full px-4 py-3 text-[15px] font-medium disabled:opacity-40"
              >
                {busy && <Loader2 size={16} className="animate-spin" />}
                Se connecter
              </button>
              {ORIONSPACE_ACCOUNTS && (
                <button type="button" onClick={() => chooseServer(false)} disabled={busy} className="mx-auto mt-5 block text-[13px] text-muted hover:text-text disabled:opacity-40">
                  Se connecter avec un compte Orion
                </button>
              )}
            </form>
          )}

          {step.step === "code" && (
            <>
              <h1 className="display mt-6 text-[24px] font-semibold">Entre le code</h1>
              <p className="mt-2 text-[14px] leading-relaxed text-muted">
                On l'a envoyé à <span className="font-medium text-text">{email.trim()}</span>. Il vaut 10 minutes.
              </p>
              <CodeField value={code} disabled={busy} inputRef={codeRef} onChange={typeCode} />
              <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px]">
                <button
                  onClick={() => void sendCode()}
                  disabled={busy || wait > 0 || !online}
                  className="font-medium text-accent hover:underline disabled:text-faint disabled:no-underline"
                >
                  {wait > 0 ? `Renvoyer le code dans ${clock(wait)}` : "Renvoyer le code"}
                </button>
                <button onClick={changeEmail} disabled={busy} className="text-muted hover:text-text disabled:opacity-40">
                  Changer d'e-mail
                </button>
              </div>
            </>
          )}

          {step.step === "stopped" && (
            <>
              <h1 className="display mt-6 text-[22px] leading-snug font-semibold">{step.title}</h1>
              {step.hint && <p className="mt-2 text-[14px] leading-relaxed text-muted">{step.hint}</p>}
              <button
                onClick={() => void sendCode()}
                disabled={busy || !online || wait > 0}
                className="send-button mt-6 flex w-full items-center justify-center gap-2 rounded-full px-4 py-3 text-[15px] font-medium disabled:opacity-40"
              >
                {busy && <Loader2 size={16} className="animate-spin" />}
                {wait > 0 ? `Réessaie dans ${clock(wait)}` : "Réessayer"}
              </button>
              <p className="mt-2 text-center text-[12px] text-faint">Un nouveau code partira à {email.trim()}.</p>
              <button onClick={changeEmail} disabled={busy} className="mx-auto mt-4 block text-[13px] text-muted hover:text-text">
                Changer d'e-mail
              </button>
            </>
          )}

          <div className="text-[13px]" aria-live="polite">
            {busy && step.step === "code" && (
              <span className="mt-4 flex items-center gap-2 text-muted">
                <Loader2 size={14} className="animate-spin" /> Connexion…
              </span>
            )}
            {error && !busy && (
              <span className="mt-4 flex items-start gap-2 text-danger">
                <XCircle size={14} className="mt-0.5 shrink-0" /> {error}
              </span>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

/** Ce que dit la page quand la connexion s'arrête après le code : le titre, puis ce que le client peut faire. */
function stopped(failure: AccountFailure): Step {
  const title = failure.message.replace(/\.$/, "");
  if (failure.code === "server_pending") return { step: "stopped", title, hint: "Tu pourras te connecter dès qu'il sera prêt." };
  if (failure.code === "outdated") return { step: "stopped", title, hint: "Réessaie un peu plus tard." };
  return { step: "stopped", title };
}

/**
 * Les 6 chiffres, dans six cases. Un seul vrai champ, invisible, couvre les cases : coller le code d'un coup marche, et
 * iOS propose au-dessus du clavier le code reçu dans Mail (`one-time-code`).
 */
function CodeField({ value, disabled, inputRef, onChange }: { value: string; disabled: boolean; inputRef: RefObject<HTMLInputElement | null>; onChange: (value: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="relative mt-6 flex justify-between gap-2">
      {Array.from({ length: 6 }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className={`flex h-14 max-w-14 flex-1 items-center justify-center rounded-xl bg-field text-[24px] font-semibold tabular-nums transition-shadow ${
            focused && !disabled && i === Math.min(value.length, 5) ? "ring-2 ring-accent" : ""
          } ${disabled ? "opacity-50" : ""}`}
        >
          {value[i] ?? ""}
        </span>
      ))}
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        disabled={disabled}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        aria-label="Code à 6 chiffres"
        className="selectable absolute inset-0 h-full w-full cursor-text bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent"
      />
    </div>
  );
}

/** « 0:42 ». */
function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** L'heure, chaque seconde, tant qu'on attend `until`. */
function useNow(until: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= until) clearInterval(timer);
    }, 1000);
    setNow(Date.now());
    return () => clearInterval(timer);
  }, [until]);
  return now;
}

/** En ligne ou non, d'après le système. */
function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}
