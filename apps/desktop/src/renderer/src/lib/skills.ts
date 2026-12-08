import { useEffect, useState } from "react";
import type { Agent, Skill } from "@shared/types";

const orion = window.orion;

/** Un savoir-faire arrivé il y a moins de 7 jours porte « Nouveau ». */
const FRESH_MS = 7 * 24 * 3600_000;

/**
 * La bibliothèque des savoir-faire du serveur (main/skills.ts), suivie en direct. `available` : le serveur en tient une
 * (Orion Sync 0.37.0) ; `ready` : la première lecture est faite.
 */
export function useSkills(): { list: Skill[]; available: boolean; ready: boolean } {
  const [list, setList] = useState<Skill[]>([]);
  const [available, setAvailable] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    const reread = () => void orion.skills.available().then((a) => live && (setAvailable(a), setReady(true)), () => live && setReady(true));
    void orion.skills.list().then((l) => live && setList(l));
    reread();
    const off = orion.onSkills((l) => {
      setList(l);
      reread();
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return { list, available, ready };
}

export const isFresh = (skill: Skill, now = Date.now()) => skill.addedAt > 0 && now - skill.addedAt < FRESH_MS;

/** Les agents qui ont ce savoir-faire, Orion d'abord. */
export function holdersOf(name: string, agents: Agent[]): Agent[] {
  return agents.filter((a) => a.skills?.includes(name));
}

/** « amazon-fr-shopping » → « Amazon fr shopping » : le nom d'un savoir-faire de catalogue, lisible. */
export function readableName(name: string): string {
  const words = name.split("/").pop()!.replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/** Les catalogues, en mots simples. */
export function sourceLabel(source: string, official: boolean): string {
  if (official) return "Official";
  return { "skills-sh": "skills.sh", "skills.sh": "skills.sh", clawhub: "ClawHub", lobehub: "LobeHub", github: "GitHub" }[source] ?? "Community";
}

/** « Léa sait maintenant… », « Léa et Marc savent… », « Tes agents… ». */
export function whoKnows(agents: Agent[]): string {
  if (agents.length === 0) return "No agent uses it yet";
  if (agents.length === 1) return `${agents[0].name} uses it`;
  if (agents.length <= 3) return `${agents.slice(0, -1).map((a) => a.name).join(", ")} and ${agents.at(-1)!.name} use it`;
  return `${agents.length} agents use it`;
}

/** Les catégories du catalogue officiel qui servent tous les jours ; les autres sont « techniques » (code, serveurs, IA). */
export const EVERYDAY = new Set(["productivity", "research", "finance", "health", "communication", "email", "smart-home", "creative", "gaming", "note-taking", "media", "social-media", "payments"]);

const CATEGORIES: Record<string, string> = {
  productivity: "Productivity",
  research: "Research",
  finance: "Money",
  payments: "Payments",
  health: "Health",
  communication: "Communication",
  email: "E-mails",
  "smart-home": "Smart home",
  creative: "Creative",
  gaming: "Games",
  "note-taking": "Notes",
  media: "Media",
  "social-media": "Social media",
  mlops: "Artificial intelligence",
  "data-science": "Data",
  devops: "Servers",
  security: "Security",
  "software-development": "Development",
  "web-development": "Websites",
  blockchain: "Blockchain",
  mcp: "Connectors",
  dogfood: "App testing",
  "autonomous-ai-agents": "Agents",
  general: "Misc",
};

/** Une catégorie du catalogue, en français. */
export function categoryLabel(category: string | null): string {
  if (!category) return "Misc";
  return CATEGORIES[category] ?? readableName(category);
}
