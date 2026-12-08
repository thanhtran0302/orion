import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { VaultAddressInput, VaultLoginInput } from "@shared/types";
import { addressOf, addressReady, EMPTY_ADDRESS, type AddressFields } from "@shared/vault";
import { inputClass, fieldClass, ipcError, labelClass } from "./Modal";

/**
 * Le formulaire d'une connexion du coffre : le site (sauf quand l'agent l'a donné), l'identifiant et le mot de passe.
 * Les champs se présentent comme une page de connexion, pour que le trousseau du Mac ou de l'iPhone les propose. Le
 * mot de passe n'existe que dans ce champ : vidé dès qu'il est rangé, il ne va dans aucun état gardé ni dans la synchro.
 * « Afficher » ne montre que ce qu'on est en train de taper : un mot de passe rangé ne se montre jamais.
 */
export function LoginForm({
  origin,
  username = "",
  submit,
  onSubmit,
  children,
}: {
  /** Le site exact donné par l'agent : pas de champ « Site ». */
  origin?: string;
  username?: string;
  submit: string;
  onSubmit: (input: VaultLoginInput) => Promise<void>;
  /** D'autres boutons, à côté de celui qui range. */
  children?: ReactNode;
}) {
  const [site, setSite] = useState("");
  const [user, setUser] = useState(username);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = (origin ?? site).trim() && user.trim() && password;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ origin: origin ?? site.trim(), username: user.trim(), password });
      setPassword("");
      setShown(false);
    } catch (err) {
      setError(ipcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} autoComplete="on">
      {origin === undefined && (
        <label className={labelClass}>
          Site
          <input
            value={site}
            onChange={(e) => setSite(e.target.value)}
            placeholder="impots.gouv.fr"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={inputClass}
          />
          <span className="mt-1 block text-[12px] font-normal text-muted">L'adresse de la page où tu te connectes. Le plus sûr : copie-la depuis ton navigateur.</span>
        </label>
      )}
      <label className={labelClass}>
        Identifiant
        <input
          name="username"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Mot de passe
        <span className="relative block">
          <input
            name="password"
            type={shown ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={fieldClass("pr-10")}
          />
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            className="absolute top-1/2 right-1.5 mt-[3px] -translate-y-1/2 rounded-full p-1.5 text-faint hover:bg-hover hover:text-text"
            aria-label={shown ? "Masquer ce que tu tapes" : "Afficher ce que tu tapes"}
            title={shown ? "Masquer" : "Afficher"}
          >
            {shown ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </span>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="submit" disabled={!ready || busy} className="send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy && <Loader2 size={14} className="animate-spin" />}
          {submit}
        </button>
        {children}
      </div>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </form>
  );
}

/**
 * Le formulaire d'une adresse du coffre : le site où elle sera remplie (sauf quand l'agent l'a donné), son nom, la rue,
 * le complément, le code postal, la ville et le pays. Les champs se présentent comme ceux d'une commande, pour que le Mac
 * ou l'iPhone proposent tes adresses enregistrées. Ce qui est tapé n'existe que dans ces champs : vidés dès que l'adresse
 * est rangée, ils ne vont dans aucun état gardé ni dans la synchro. Pas de nom de personne ni de téléphone : le coffre de
 * Hermes ne les garde pas dans une adresse, et ne les remplit pas.
 */
export function AddressForm({
  origin,
  site: initialSite = "",
  label: initialLabel = "",
  note,
  submit,
  onSubmit,
  children,
}: {
  /** Le site exact donné par l'agent : pas de champ « Site ». */
  origin?: string;
  /** Pour modifier une adresse rangée : son site et son nom, déjà remplis. Le reste est à retaper. */
  site?: string;
  label?: string;
  /** Une phrase au-dessus des champs. */
  note?: string;
  submit: string;
  onSubmit: (input: VaultAddressInput) => Promise<void>;
  children?: ReactNode;
}) {
  const [site, setSite] = useState(initialSite);
  const [fields, setFields] = useState<AddressFields>({ ...EMPTY_ADDRESS, label: initialLabel });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = Boolean((origin ?? site).trim()) && addressReady(fields);
  const set = (key: keyof AddressFields) => (e: { target: { value: string } }) => setFields((f) => ({ ...f, [key]: e.target.value }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(addressOf(origin ?? site, fields));
      setFields({ ...EMPTY_ADDRESS });
    } catch (err) {
      setError(ipcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} autoComplete="on">
      {note && <p className="mt-3 text-[13px] text-muted">{note}</p>}
      {origin === undefined && (
        <label className={labelClass}>
          Site
          <input
            value={site}
            onChange={(e) => setSite(e.target.value)}
            placeholder="fnac.com"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={inputClass}
          />
          <span className="mt-1 block text-[12px] font-normal text-muted">Le site où tes agents la rempliront : une boutique, un formulaire. Ton coffre ne la remplit que sur ce site.</span>
        </label>
      )}
      <label className={labelClass}>
        Nom de l'adresse <span className="font-normal text-muted">(facultatif)</span>
        <input value={fields.label} onChange={set("label")} placeholder="Maison" autoComplete="off" maxLength={80} className={inputClass} />
      </label>
      <label className={labelClass}>
        Adresse
        <input name="address-line1" value={fields.line1} onChange={set("line1")} placeholder="12 rue des Lilas" autoComplete="address-line1" maxLength={200} className={inputClass} />
      </label>
      <label className={labelClass}>
        Complément <span className="font-normal text-muted">(facultatif)</span>
        <input name="address-line2" value={fields.line2} onChange={set("line2")} placeholder="Bâtiment B, 3e étage" autoComplete="address-line2" maxLength={200} className={inputClass} />
      </label>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
        <label className={labelClass}>
          Code postal
          <input name="postal-code" value={fields.postalCode} onChange={set("postalCode")} autoComplete="postal-code" maxLength={200} className={inputClass} />
        </label>
        <label className={labelClass}>
          Ville
          <input name="address-level2" value={fields.city} onChange={set("city")} autoComplete="address-level2" maxLength={200} className={inputClass} />
        </label>
      </div>
      <label className={labelClass}>
        Pays
        <input name="country-name" value={fields.country} onChange={set("country")} autoComplete="country-name" maxLength={200} className={inputClass} />
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="submit" disabled={!ready || busy} className="send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy && <Loader2 size={14} className="animate-spin" />}
          {submit}
        </button>
        {children}
      </div>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </form>
  );
}

/** Un nouveau mot de passe pour une connexion rangée : on ne voit jamais l'ancien, on le remplace. */
export function PasswordForm({ onSubmit, onCancel }: { onSubmit: (password: string) => Promise<void>; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password);
      setPassword("");
    } catch (err) {
      setError(ipcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="mt-3">
      <label className="block text-[13px] font-medium">
        Nouveau mot de passe
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus className={inputClass} />
      </label>
      <div className="mt-3 flex items-center gap-3">
        <button type="submit" disabled={!password || busy} className="send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy && <Loader2 size={14} className="animate-spin" />}
          Remplacer
        </button>
        <button type="button" onClick={onCancel} className="text-[13px] font-medium text-muted hover:text-text">
          Annuler
        </button>
      </div>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </form>
  );
}
