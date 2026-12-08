import { siAsana, siCalendly, siGithub, siGmail, siGooglecalendar, siGoogledrive, siLinear, siNotion, siTodoist } from "simple-icons";

/** Logos officiels des marques (Simple Icons, CC0), par clé d'application. Slack n'y est plus : dessiné à part. */
const ICONS: Record<string, { path: string; hex: string }> = {
  gmail: siGmail,
  calendar: siGooglecalendar,
  googlecalendar: siGooglecalendar,
  drive: siGoogledrive,
  googledrive: siGoogledrive,
  notion: siNotion,
  linear: siLinear,
  todoist_mcp: siTodoist,
  calendly: siCalendly,
  asana: siAsana,
  github: siGithub,
};

/** Le logo Slack, en quatre couleurs. */
function SlackMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 54 54" aria-hidden="true">
      <path fill="#36C5F0" d="M19.712.133a5.381 5.381 0 0 0-5.376 5.387 5.381 5.381 0 0 0 5.376 5.386h5.376V5.52A5.381 5.381 0 0 0 19.712.133m0 14.365H5.376A5.381 5.381 0 0 0 0 19.884a5.381 5.381 0 0 0 5.376 5.387h14.336a5.381 5.381 0 0 0 5.376-5.387 5.381 5.381 0 0 0-5.376-5.386" />
      <path fill="#2EB67D" d="M53.76 19.884a5.381 5.381 0 0 0-5.376-5.386 5.381 5.381 0 0 0-5.376 5.386v5.387h5.376a5.381 5.381 0 0 0 5.376-5.387m-14.336 0V5.52A5.381 5.381 0 0 0 34.048.133a5.381 5.381 0 0 0-5.376 5.387v14.364a5.381 5.381 0 0 0 5.376 5.387 5.381 5.381 0 0 0 5.376-5.387" />
      <path fill="#ECB22E" d="M34.048 54a5.381 5.381 0 0 0 5.376-5.387 5.381 5.381 0 0 0-5.376-5.386h-5.376v5.386A5.381 5.381 0 0 0 34.048 54m0-14.365h14.336a5.381 5.381 0 0 0 5.376-5.386 5.381 5.381 0 0 0-5.376-5.387H34.048a5.381 5.381 0 0 0-5.376 5.387 5.381 5.381 0 0 0 5.376 5.386" />
      <path fill="#E01E5A" d="M0 34.249a5.381 5.381 0 0 0 5.376 5.386 5.381 5.381 0 0 0 5.376-5.386v-5.387H5.376A5.381 5.381 0 0 0 0 34.25m14.336-.001v14.364A5.381 5.381 0 0 0 19.712 54a5.381 5.381 0 0 0 5.376-5.387V34.25a5.381 5.381 0 0 0-5.376-5.387 5.381 5.381 0 0 0-5.376 5.387" />
    </svg>
  );
}

/**
 * Logo d'une application sur une tuile blanche, comme une icône d'app. Sans logo dessiné ici : celui de `src` (le
 * catalogue du serveur), sinon son initiale.
 */
export function BrandLogo({ brand, name, size = 40, src }: { brand?: string; name: string; size?: number; src?: string }) {
  const icon = brand ? ICONS[brand] : undefined;
  const glyph = Math.round(size * 0.52);
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-xl border border-border bg-white"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {brand === "slack" ? (
        <SlackMark size={glyph} />
      ) : icon ? (
        <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill={`#${icon.hex}`}>
          <path d={icon.path} />
        </svg>
      ) : src ? (
        <img src={src} alt="" width={glyph} height={glyph} className="object-contain" loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <span className="text-[15px] font-semibold text-[#5b5f73]">{name.trim().charAt(0).toUpperCase()}</span>
      )}
    </span>
  );
}

/** Le logo seul, sans tuile, pour les petites tailles (bouton « Connecter des applications »). */
export function BrandGlyph({ brand, size = 12 }: { brand: string; size?: number }) {
  if (brand === "slack") return <SlackMark size={size} />;
  const icon = ICONS[brand];
  if (!icon) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={`#${icon.hex}`} aria-hidden="true">
      <path d={icon.path} />
    </svg>
  );
}

/** Le logo d'une application en tout petit, sur un rond blanc (une @mention) : le logo dessiné ici, celui du catalogue, sinon l'initiale. */
export function BrandIcon({ brand, name, src, size = 16 }: { brand: string; name: string; src?: string; size?: number }) {
  const glyph = Math.round(size * 0.68);
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-full bg-white" style={{ width: size, height: size }} aria-hidden="true">
      {brand === "slack" || ICONS[brand] ? (
        <BrandGlyph brand={brand} size={glyph} />
      ) : src ? (
        <img src={src} alt="" width={glyph} height={glyph} className="object-contain" loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <span className="font-semibold text-[#5b5f73]" style={{ fontSize: Math.round(size * 0.6), lineHeight: 1 }}>
          {name.trim().charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );
}
