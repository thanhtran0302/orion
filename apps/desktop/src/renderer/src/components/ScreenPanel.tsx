import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Keyboard, Monitor, MonitorOff, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import type RFB from "@novnc/novnc";
import type { ReplyTo, ScreenState } from "@shared/types";
import { isIOS } from "../lib/platform";
import { FILLER, SPECIAL_KEYS, keysFromInput } from "../lib/screenKeys";
import { ipcError } from "./Modal";

const orion = window.orion;

/** On relit qui a la main toutes les 3 s : un autre appareil peut la prendre, et l'écran s'éteint après 30 min sans usage. */
const POLL_MS = 3000;
/** Après une coupure (réseau, écran redémarré), on se reconnecte avec un nouveau ticket. */
const RECONNECT_MS = 1500;

type Phase = { kind: "connecting" } | { kind: "live" } | { kind: "off" } | { kind: "error"; message: string };

/**
 * Ajusté : l'écran entier dans le cadre. Agrandi (iOS) : en taille réelle, coupé au cadre ; un doigt qui glisse déplace
 * la partie visible, un toucher reste un clic.
 */
function frame(session: RFB, zoomed: boolean): void {
  session.dragViewport = zoomed;
  session.clipViewport = zoomed;
  session.scaleViewport = !zoomed;
}

const short = window.matchMedia("(max-height: 500px)");

/** iOS sur un écran bas (iPhone en paysage) : tout tient dans l'en-tête, et l'écran prend toute la place qui reste. */
function useCompact(): boolean {
  const [compact, setCompact] = useState(() => isIOS && short.matches);
  useEffect(() => {
    if (!isIOS) return;
    const onChange = () => setCompact(short.matches);
    short.addEventListener("change", onChange);
    return () => short.removeEventListener("change", onChange);
  }, []);
  return compact;
}

type Props = {
  /** La demande de l'agent (carte « À toi de jouer ») : tu as la main dès que l'écran est là. Une nouvelle à chaque clic. */
  request?: ReplyTo;
  onClose: () => void;
  /** Tu as rendu la main à la demande d'un agent (`request`). */
  onReleased?: () => void;
};

/**
 * L'écran des agents, en grand, par-dessus toute la fenêtre : tu les regardes naviguer, et tu prends la main quand ils
 * ont besoin de toi (connexion, code reçu par SMS, CAPTCHA). Tant que tu l'as, l'agent ne peut rien faire sur l'écran.
 * Le flux arrive directement du serveur (noVNC) ; la main passe par le service du serveur (main/screen.ts).
 * Il s'ouvre toujours ainsi, depuis le bouton « Écran » comme à la demande d'un agent : jamais en panneau sur le côté.
 * Sur iOS, un toucher fait un clic et deux doigts font défiler (noVNC) ; « Clavier » ouvre celui de l'appareil, et
 * « Agrandir » montre l'écran en taille réelle.
 */
export function ScreenPanel({ request, onClose, onReleased }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  /** iOS : le champ caché où écrit le clavier de l'appareil (lib/screenKeys.ts). */
  const typing = useRef<HTMLTextAreaElement>(null);
  const [keyboard, setKeyboard] = useState(false);
  const compact = useCompact();
  const [zoomed, setZoomed] = useState(false);
  const zoomedRef = useRef(false);
  /** Le spectateur de cet appareil : Hermes s'en sert pour savoir qui a la main. */
  const viewer = useRef<string | undefined>(undefined);
  /** Chaque connexion a son numéro : les événements d'une connexion remplacée sont ignorés. */
  const attempt = useRef(0);
  const [state, setState] = useState<ScreenState | null>(null);
  const stateRef = useRef<ScreenState | null>(null);
  const [phase, setPhaseState] = useState<Phase>({ kind: "connecting" });
  const phaseRef = useRef<Phase["kind"]>("connecting");
  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next.kind;
    setPhaseState(next);
  }, []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((next: ScreenState) => {
    stateRef.current = next;
    setState(next);
    if (rfb.current) rfb.current.viewOnly = next.control !== "you";
  }, []);

  const connect = useCallback(async () => {
    const id = ++attempt.current;
    rfb.current?.disconnect();
    rfb.current = null;
    setPhase({ kind: "connecting" });
    try {
      const [{ default: Viewer }, watched] = await Promise.all([import("@novnc/novnc"), orion.screen.watch(viewer.current)]);
      if (id !== attempt.current || !box.current) return;
      viewer.current = watched.viewer;
      const session = new Viewer(box.current, watched.url, { shared: true });
      frame(session, zoomedRef.current);
      session.resizeSession = false;
      session.background = "transparent";
      // iOS : toucher l'écran ne doit pas fermer le clavier de l'appareil.
      session.focusOnClick = !isIOS;
      session.addEventListener("connect", () => id === attempt.current && setPhase({ kind: "live" }));
      session.addEventListener("disconnect", () => {
        if (id !== attempt.current) return;
        rfb.current = null;
        void recover(id);
      });
      rfb.current = session;
      apply(watched.state);
    } catch (e) {
      if (id === attempt.current) setPhase({ kind: "error", message: ipcError(e) });
    }
  }, [apply, setPhase]);

  /** La connexion s'est coupée : écran éteint (inactif depuis 30 min), ou coupure réseau, à laquelle on survit. */
  const recover = async (id: number) => {
    try {
      const next = await orion.screen.state(viewer.current);
      if (id !== attempt.current) return;
      apply(next);
      if (!next.running) return setPhase({ kind: "off" });
      setPhase({ kind: "connecting" });
      setTimeout(() => id === attempt.current && void connect(), RECONNECT_MS);
    } catch (e) {
      if (id === attempt.current) setPhase({ kind: "error", message: ipcError(e) });
    }
  };

  // Fermer le panneau rend la main, si tu l'avais.
  useEffect(() => {
    void connect();
    return () => {
      attempt.current++;
      rfb.current?.disconnect();
      rfb.current = null;
      const mine = viewer.current;
      if (mine && stateRef.current?.control === "you") void orion.screen.release(mine).catch(() => {});
    };
  }, [connect]);

  // L'écran éteint s'est rallumé (un agent navigue) : on le remontre.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!viewer.current) return;
      void orion.screen.state(viewer.current).then((next) => {
        apply(next);
        if (next.running && phaseRef.current === "off") void connect();
      }, () => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [apply, connect]);

  const act = async (action: (viewer: string) => Promise<ScreenState>) => {
    if (!viewer.current || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      try {
        apply(await action(viewer.current));
      } catch (e) {
        // Spectateur que Hermes ne reconnaît plus (le service du serveur s'est reconnecté) : on en reprend un, et on réessaie.
        if (!/viewer/i.test(ipcError(e))) throw e;
        viewer.current = undefined;
        await connect();
        if (!viewer.current) throw new Error("L'écran ne répond pas.");
        apply(await action(viewer.current));
      }
      if (stateRef.current?.control === "you") rfb.current?.focus();
    } catch (e) {
      setNotice(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  const control = state?.control ?? "agent";
  const live = phase.kind === "live";

  const zoom = (on: boolean) => {
    zoomedRef.current = on;
    setZoomed(on);
    if (rfb.current) frame(rfb.current, on);
  };

  /** iOS : le champ caché, prêt à écrire, le curseur au bout (sinon un effacement n'efface rien, et ne se voit pas). */
  const reset = (field: HTMLTextAreaElement) => {
    field.value = FILLER;
    field.setSelectionRange(FILLER.length, FILLER.length);
  };
  /** « Clavier » ouvre celui de l'appareil, ou le referme. */
  const toggleKeyboard = () => {
    const field = typing.current;
    if (!field) return;
    if (document.activeElement === field) return field.blur();
    field.focus();
    reset(field);
  };
  /** Ce que le clavier de l'appareil a écrit part à l'écran, touche par touche ; une saisie en cours de composition attend sa fin. */
  const send = (field: HTMLTextAreaElement) => {
    for (const keysym of keysFromInput(field.value)) rfb.current?.sendKey(keysym);
    reset(field);
  };
  const type = (e: FormEvent<HTMLTextAreaElement>) => {
    if (!(e.nativeEvent as InputEvent).isComposing) send(e.currentTarget);
  };
  const special = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const keysym = SPECIAL_KEYS[e.key];
    if (keysym === undefined) return;
    e.preventDefault();
    rfb.current?.sendKey(keysym);
  };
  // La main est passée à quelqu'un d'autre : le clavier se referme.
  useEffect(() => {
    if (control !== "you") typing.current?.blur();
  }, [control]);

  // Ouvert à la demande d'un agent : tu as la main dès que l'écran est là, une fois par demande.
  const served = useRef<ReplyTo | undefined>(undefined);
  useEffect(() => {
    if (!request || served.current === request || !live || !state || busy) return;
    served.current = request;
    if (state.control !== "you") void act(orion.screen.take);
  });

  /** Rendre la main ; à la demande d'un agent, il reprend la suite (et l'écran en grand se referme). */
  const handBack = async () => {
    await act(orion.screen.release);
    if (request && stateRef.current?.control !== "you") onReleased?.();
  };

  const touch = zoomed
    ? "Touche pour cliquer, glisse un doigt pour te déplacer, et « Clavier » pour écrire."
    : "Touche pour cliquer, glisse deux doigts pour faire défiler, et « Clavier » pour écrire.";
  const hint =
    control === "you"
      ? request
        ? `${isIOS ? touch : "Clavier et souris sont à toi."} Quand c'est fait, rends la main : l'agent reprend la suite.`
        : `${isIOS ? `${touch} ` : ""}L'agent est en pause sur l'écran tant que tu as la main. Quand tu as fini, rends-la-lui et dis-lui de continuer.`
      : control === "other"
        ? "Tu as la main sur un autre appareil. Tu peux la reprendre ici."
        : "Tu regardes tes agents travailler. S'ils ont besoin de toi (connexion, code reçu par SMS, CAPTCHA), prends la main.";

  const actions = (
    <>
      {isIOS && live && control === "you" && (
        <button
          // Le toucher ne prend pas le focus au champ caché : sinon le clavier se fermerait, puis le clic le rouvrirait.
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleKeyboard}
          aria-pressed={keyboard}
          className={`flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium hover:bg-hover phone:flex-1 ${keyboard ? "bg-selected" : ""}`}
        >
          <Keyboard size={15} /> Clavier
        </button>
      )}
      {live && (
        <button
          disabled={busy}
          onClick={() => void (control === "you" ? handBack() : act(orion.screen.take))}
          className={`shrink-0 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40 phone:flex-1 ${control === "you" && !request ? "border border-border hover:bg-hover" : "send-button"}`}
        >
          {control === "you" ? "Rendre la main" : control === "other" ? "Prendre la main ici" : "Prendre la main"}
        </button>
      )}
    </>
  );
  const buttons = (
    <>
      {isIOS && live && (
        <IconButton label={zoomed ? "Voir tout l'écran" : "Agrandir"} onClick={() => zoom(!zoomed)}>
          {zoomed ? <ZoomOut size={17} /> : <ZoomIn size={17} />}
        </IconButton>
      )}
      <IconButton label="Fermer l'écran" onClick={onClose}>
        <X size={17} />
      </IconButton>
    </>
  );

  return (
    <div
      role="dialog"
      aria-modal
      aria-label="Écran de tes agents"
      className={`fade-in fixed inset-0 z-20 flex bg-sidebar ios:pr-[env(safe-area-inset-right)] ios:pl-[env(safe-area-inset-left)] ${compact ? "flex-row" : "flex-col"}`}
    >
      {/* La fenêtre se déplace par l'en-tête ; à gauche, la place des boutons de fenêtre du Mac. */}
      {!compact && (
        <header className="drag safe-top flex h-[52px] shrink-0 items-center gap-2.5 pr-3 pl-[88px] ios:pl-4">
          <Monitor size={16} className="text-muted" />
          <span className="text-[14px] font-semibold">Écran</span>
          {live && <ControlChip control={control} />}
          <div className="no-drag ml-auto flex items-center">{buttons}</div>
        </header>
      )}

      <div className={`flex min-h-0 flex-1 items-center justify-center ${compact ? "safe-bottom min-w-0 pt-2 pl-2" : "px-4"}`}>
        <div
          className={`relative w-full overflow-hidden rounded-2xl bg-[#111113] shadow-soft ring-2 transition-shadow ${compact ? "h-full" : "aspect-[16/10]"} ${control === "you" && live ? "ring-accent" : "ring-transparent"}`}
          // L'écran entier tient dans la fenêtre, sous l'en-tête et au-dessus des boutons. En paysage, il prend toute la place.
          style={compact ? undefined : { maxWidth: "calc((100vh - 150px) * 1.6)" }}
        >
          <div ref={box} className="absolute inset-0" />
          {isIOS && (
            <textarea
              ref={typing}
              defaultValue={FILLER}
              onInput={type}
              onCompositionEnd={(e) => send(e.currentTarget)}
              onKeyDown={special}
              onFocus={() => setKeyboard(true)}
              onBlur={() => setKeyboard(false)}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              aria-label="Écrire sur l'écran"
              className="pointer-events-none absolute top-0 left-0 size-px resize-none text-[16px] opacity-0"
            />
          )}
          {!live && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-white/75">
              {phase.kind === "connecting" && <p className="animate-pulse">Connexion à l'écran…</p>}
              {phase.kind === "off" && (
                <>
                  <MonitorOff size={26} className="text-white/50" />
                  <p>
                    L'écran est éteint.
                    <br />
                    Il s'allume tout seul quand un agent navigue sur le web.
                  </p>
                  <button onClick={() => void connect()} className="rounded-full bg-white/10 px-3.5 py-1.5 font-medium text-white hover:bg-white/20">
                    Allumer l'écran
                  </button>
                </>
              )}
              {phase.kind === "error" && (
                <>
                  <p>{phase.message}</p>
                  <button onClick={() => void connect()} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-1.5 font-medium text-white hover:bg-white/20">
                    <RotateCw size={13} /> Réessayer
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* En paysage, la hauteur manque et la largeur abonde : les commandes passent dans une colonne à droite. */}
      {compact && (
        <aside className="safe-bottom flex w-44 shrink-0 flex-col gap-2 px-3 pt-2">
          <div className="flex items-center gap-1.5">
            <Monitor size={15} className="text-muted" />
            <span className="text-[14px] font-semibold">Écran</span>
            <div className="ml-auto flex items-center">{buttons}</div>
          </div>
          {live && <ControlChip control={control} />}
          {(notice ?? request?.excerpt) && <p className={`line-clamp-4 text-[12px] ${notice ? "text-danger" : "font-medium"}`}>{notice ?? request?.excerpt}</p>}
          <div className="mt-auto flex flex-col gap-2">{actions}</div>
        </aside>
      )}

      {/* iPhone en portrait : le texte au-dessus, les boutons en dessous. */}
      {!compact && (
        <div className="safe-bottom mx-auto flex w-full max-w-[1600px] shrink-0 flex-wrap items-center gap-3 px-6 pt-3 pb-4 phone:px-4">
          <div className="min-w-0 flex-1 phone:basis-full">
            {/* À la demande d'un agent : ce qu'il attend de toi. */}
            {request && <p className="text-[14px] font-medium">{request.excerpt}</p>}
            {/* Clavier ouvert : la place va à l'écran. */}
            {live && !keyboard && <p className="text-[12px] leading-[1.45] text-muted">{hint}</p>}
            {notice && <p className="text-[12px] text-danger">{notice}</p>}
          </div>
          {actions}
        </div>
      )}
    </div>
  );
}

function ControlChip({ control }: { control: ScreenState["control"] }) {
  const label = control === "you" ? "Tu as la main" : control === "other" ? "Un autre appareil a la main" : "L'agent a la main";
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-hover px-2.5 py-0.5 text-[12px] text-muted">
      <span className={`size-1.5 rounded-full ${control === "agent" ? "bg-faint" : "animate-pulse bg-accent"}`} />
      {label}
    </span>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} className="flex size-8 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-text">
      {children}
    </button>
  );
}
