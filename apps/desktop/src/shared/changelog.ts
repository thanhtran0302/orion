/**
 * Le journal des nouveautés (apps/desktop/CHANGELOG.md) : une section `## <version> · <date>` par version, la plus
 * récente en premier, puis ses notes en Markdown. Après une mise à jour, l'app montre une fois ce qui est nouveau
 * (« Quoi de neuf ») ; Réglages les montre toutes. La même section accompagne la version publiée dans orion-releases.
 *
 * La version de référence est celle de la première section, pas celle de l'app : sur iPhone, le numéro de l'app reste
 * 0.1.0 (TestFlight compte les builds), alors que son code est celui de la version du Mac du même jour.
 */
export type Release = { version: string; date: string; notes: string };

const HEADING = /^## +(\d+\.\d+\.\d+)(?: +· +(.+?))? *$/;

export function parseChangelog(text: string): Release[] {
  const releases: Release[] = [];
  let current: { version: string; date: string; lines: string[] } | null = null;
  const close = () => {
    if (current) releases.push({ version: current.version, date: current.date, notes: current.lines.join("\n").trim() });
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      current = { version: heading[1], date: heading[2] ?? "", lines: [] };
    } else if (current) current.lines.push(line);
  }
  close();
  return releases.filter((r) => r.notes);
}

/** Négatif si `a` est plus ancienne que `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Les versions plus récentes que `seen`, la plus récente en premier ; `max` au plus. */
export function newSince(releases: Release[], seen: string, max = 5): Release[] {
  return releases.filter((r) => compareVersions(r.version, seen) > 0).slice(0, max);
}

/**
 * Ce que « Quoi de neuf » montre au lancement :
 * - rien si cette version a déjà été vue ;
 * - la première fois (`seen` absent), seulement la dernière version, et seulement pour quelqu'un qui se servait déjà
 *   d'Orion (`used`) : une première installation n'a rien de « nouveau » à lire ;
 * - sinon, ce qui est arrivé depuis la dernière version vue.
 */
export function toShow(releases: Release[], seen: string | null, used: boolean): Release[] {
  const latest = releases[0];
  if (!latest || seen === latest.version) return [];
  if (seen === null) return used ? [latest] : [];
  return newSince(releases, seen);
}
