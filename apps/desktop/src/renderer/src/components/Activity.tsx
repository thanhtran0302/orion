import { useState } from "react";
import {
  Bell,
  BookOpen,
  Brain,
  Calculator,
  Calendar,
  CalendarPlus,
  ChevronDown,
  Contact,
  FileText,
  FolderGit2,
  FolderOpen,
  Globe,
  HardDrive,
  Image,
  Images,
  KeyRound,
  Laptop,
  ListChecks,
  Mail,
  MapPin,
  MessageSquare,
  Monitor,
  Phone,
  Plug,
  Rocket,
  ScrollText,
  Search,
  Send,
  Server,
  Sparkles,
  StickyNote,
  Users,
  type LucideIcon,
} from "lucide-react";
import { AtSign, Hourglass, MailOpen } from "lucide-react";
import type { ToolActivity } from "@shared/types";
import { mailActivity, type MailActivity } from "@shared/agentMail";
import { duration } from "../lib/format";

/** Une famille d'actions : son nom pour le résumé, et ce que l'agent est en train de faire, en mots simples. */
type Kind = { label: string; doing: string; icon: LucideIcon };

const KINDS: Record<string, Kind> = {
  mail: { label: "E-mails", doing: "Lit tes e-mails", icon: Mail },
  agenda: { label: "Agenda", doing: "Consulte ton agenda", icon: Calendar },
  drive: { label: "Documents", doing: "Consulte tes documents", icon: HardDrive },
  google: { label: "Compte Google", doing: "Consulte ton compte Google", icon: Mail },
  apps: { label: "Applications", doing: "Utilise tes applications", icon: Plug },
  computer: { label: "Ordinateur", doing: "Travaille sur son ordinateur", icon: Monitor },
  mac: { label: "Ton Mac", doing: "Travaille sur ton Mac", icon: Laptop },
  browser: { label: "Navigateur", doing: "Navigue sur le web", icon: Globe },
  vault: { label: "Coffre", doing: "Se sert de ton coffre", icon: KeyRound },
  loginCode: { label: "Code de connexion", doing: "Lit ton code de connexion", icon: KeyRound },
  device: { label: "Ton appareil", doing: "Lit ce que tu lui permets", icon: Laptop },
  search: { label: "Recherche web", doing: "Cherche sur le web", icon: Search },
  read: { label: "Lecture", doing: "Lit une page web", icon: FileText },
  files: { label: "Documents", doing: "Prépare ses notes", icon: FileText },
  code: { label: "Calcul", doing: "Fait les calculs", icon: Calculator },
  image: { label: "Image", doing: "Regarde l'image", icon: Image },
  skill: { label: "Méthode", doing: "Revoit sa méthode", icon: BookOpen },
  memory: { label: "Mémoire", doing: "Fait appel à sa mémoire", icon: Brain },
  todo: { label: "Étapes", doing: "Organise ses étapes", icon: ListChecks },
  helper: { label: "Sous-tâches", doing: "Lance des sous-tâches", icon: Users },
  other: { label: "Action", doing: "S'en occupe", icon: Sparkles },
};

/** Ce que l'agent lit (ou change) sur ton Mac ou ton iPhone (apps/sync/src/device.ts), outil par outil. */
const DEVICE: Record<string, Kind> = {
  location: { label: "Position", doing: "Regarde où tu es", icon: MapPin },
  contacts: { label: "Contacts", doing: "Cherche dans tes contacts", icon: Contact },
  calendar: KINDS.agenda,
  reminders: { label: "Rappels", doing: "Regarde tes rappels", icon: Bell },
  photos: { label: "Photos", doing: "Regarde tes photos", icon: Images },
  files: { label: "Tes fichiers", doing: "Cherche dans tes fichiers", icon: FolderOpen },
  notes: { label: "Notes", doing: "Lit tes notes", icon: StickyNote },
  messages: { label: "Messages", doing: "Lit tes messages", icon: MessageSquare },
  send_message: { label: "Envoi d'un message", doing: "Attend ton feu vert pour envoyer", icon: Send },
  calls: { label: "Appels", doing: "Regarde tes appels", icon: Phone },
  // Ce qu'il change (ticket 13) : la carte d'accord s'affiche sous la réponse quand il faut demander.
  calendar_add: { label: "Agenda", doing: "Ajoute un événement à ton agenda", icon: CalendarPlus },
  calendar_update: { label: "Agenda", doing: "Modifie un événement de ton agenda", icon: Calendar },
  calendar_delete: { label: "Agenda", doing: "Supprime un événement de ton agenda", icon: Calendar },
  reminder_add: { label: "Rappels", doing: "Ajoute un rappel", icon: Bell },
  reminder_update: { label: "Rappels", doing: "Met à jour un rappel", icon: ListChecks },
  reminder_delete: { label: "Rappels", doing: "Supprime un rappel", icon: Bell },
  contact_add: { label: "Contacts", doing: "Ajoute un contact", icon: Contact },
};

/** Les outils des projets, pour l'agent Dev (apps/sync, fonction « projects ») : redémarrer ou mettre en ligne attend ton feu vert. */
const PROJECTS: Record<string, Kind> = {
  projets_liste: { label: "Projets", doing: "Regarde l'état de tes projets", icon: FolderGit2 },
  projet_journal: { label: "Journal", doing: "Lit le journal d'un site", icon: ScrollText },
  projet_site: { label: "Site en ligne", doing: "Attend ton feu vert pour toucher au site", icon: Server },
  projet_mettre_en_ligne: { label: "Mise en ligne", doing: "Attend ton feu vert pour mettre en ligne", icon: Rocket },
};

/**
 * Son propre courrier (ticket #50, `agent_mail_*` sur orion-mac) : « Lit son courrier », « Attend un mail de
 * doctolib.fr », « Regarde son adresse ». Une seule famille dans le résumé : « Courrier ».
 */
const MAIL_ICONS: Record<MailActivity["tool"], LucideIcon> = { address: AtSign, list: MailOpen, read: MailOpen, wait: Hourglass };

function mailKind(tool: string, preview: string): Kind | undefined {
  const mail = mailActivity(tool, preview);
  return mail && { label: "Courrier", doing: mail.doing, icon: MAIL_ICONS[mail.tool] };
}

/** Ce que l'agent demande sur un site (`projet_site`) : redémarrer, arrêter ou démarrer. */
const SITE_ACTIONS: Record<string, string> = { restart: "redémarrer le site", stop: "arrêter le site", start: "démarrer le site" };

/** Un champ de l'aperçu (ce que l'outil reçoit) : `"process": "buy-house-web"`, s'il y est. */
function argOf(preview: string, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = new RegExp(`"${key}"\\s*:\\s*"([^"]{1,80})"`).exec(preview)?.[1];
    if (value) return value;
  }
  return undefined;
}

/**
 * Un outil des projets, tel que Hermes le nomme (`mcp_orion_projets_projets_liste`, `mcp__orion_projets__projet_site`…),
 * avec ce que dit l'aperçu quand il le dit : « Lit le journal de buy-house-web », « Attend ton feu vert pour redémarrer
 * le site ».
 */
function projectKind(tool: string, preview: string): Kind | undefined {
  const name = /(?:^|_)(projets_liste|projet_journal|projet_site|projet_mettre_en_ligne)$/.exec(tool)?.[1];
  if (!name) return undefined;
  const kind = PROJECTS[name];
  if (name === "projet_journal") {
    const process = argOf(preview, ["process", "processus", "name", "nom"]);
    return process && /^[\w.@:-]+$/.test(process) ? { ...kind, doing: `Lit le journal de ${process}` } : kind;
  }
  if (name === "projet_site") {
    const action = SITE_ACTIONS[argOf(preview, ["action"]) ?? ""];
    return action ? { ...kind, doing: `Attend ton feu vert pour ${action}` } : kind;
  }
  return kind;
}

/**
 * Range chaque action de l'agent dans une famille compréhensible par tout le monde. L'aperçu technique
 * (commande, code) sert seulement à deviner de quoi il s'agit : il n'est jamais affiché.
 */
function kindOf({ tool, preview = "" }: ToolActivity): Kind {
  // Les données de ton Mac et de ton iPhone (apps/sync/src/device.ts), telles que Hermes nomme les outils
  // (mcp_orion_…_device_messages), dont le code de connexion reçu par SMS. Avant l'aperçu : un message cherché qui
  // parle de « gmail » reste une lecture de tes messages. Un outil de l'appareil encore inconnu ici : « Ton appareil ».
  if (/device_login_code/.test(tool)) return KINDS.loginCode;
  const device = /device_(calendar_add|calendar_update|calendar_delete|reminder_add|reminder_update|reminder_delete|contact_add|location|contacts|calendar|reminders|photos|files|notes|messages|send_message|calls)\b/.exec(tool)?.[1];
  if (device) return DEVICE[device];
  if (/(^|_)device_/.test(tool)) return KINDS.device;
  // Son courrier, avant l'aperçu : un mail attendu de « gmail.com » reste son courrier, pas tes e-mails.
  const mail = mailKind(tool, preview);
  if (mail) return mail;
  // Les projets de l'agent Dev, avant l'aperçu : un journal qui parle de « calendar » reste un journal.
  const project = projectKind(tool, preview);
  if (project) return project;
  if (/gmail/i.test(preview)) return KINDS.mail;
  if (/calendar/i.test(preview)) return KINDS.agenda;
  if (/\b(drive|docs|sheets)\b/i.test(preview)) return KINDS.drive;
  if (/google_api|google-workspace/i.test(preview)) return KINDS.google;
  // Les outils des applications connectées (orion-apps, apps/sync/src/apps.ts) : chercher, lire, exécuter. L'aperçu dit
  // souvent laquelle (GMAIL_FETCH_EMAILS), reconnue plus haut.
  if (tool === "manage_connections" || tool.startsWith("connectors__") || /COMPOSIO_/.test(tool)) return KINDS.apps;
  // L'outil du service pour ton Mac (apps/sync/src/mac.ts), tel que Hermes le nomme (mcp_orion_mac_…).
  if (/mac_terminal/.test(tool)) return KINDS.mac;
  if (tool === "terminal" || tool === "process_manage") return KINDS.computer;
  // Le coffre de Hermes (browser_vault) : il remplit un mot de passe ou une adresse sans les lire (main/vault.ts).
  if (tool === "browser_vault") return KINDS.vault;
  if (tool.startsWith("browser_")) return KINDS.browser;
  if (tool === "web_search") return KINDS.search;
  if (tool === "web_extract") return KINDS.read;
  if (["read_file", "write_file", "patch", "search_files"].includes(tool)) return KINDS.files;
  if (tool === "execute_code") return KINDS.code;
  if (tool.startsWith("vision") || tool.startsWith("image")) return KINDS.image;
  // Ses savoir-faire : l'outil du service (mcp_orion_skills_skill_read, apps/sync/src/skills.ts), ou ceux de Hermes.
  if (tool.startsWith("skill") || /skill_read/.test(tool)) return KINDS.skill;
  // Sa mémoire, dont l'outil du service qui cherche dans « le reste » (mcp_orion_memory_memory_search, ticket #19).
  if (tool.startsWith("memory") || tool === "session_search" || tool.includes("memory_search")) return KINDS.memory;
  if (tool.startsWith("todo")) return KINDS.todo;
  if (tool === "sous-agent" || tool.startsWith("delegat")) return KINDS.helper;
  return KINDS.other;
}

/**
 * Le seul détail montré : ce qu'il cherche sur le web, le site qu'il consulte, ou la description en mots simples
 * qu'il donne à sa navigation (« Ouverture de la recherche Leboncoin »). Jamais de commande ni de code.
 */
function detailOf({ tool, preview }: ToolActivity): string | undefined {
  if (!preview) return undefined;
  if (/device_login_code/.test(tool)) return /"site"\s*:\s*"(?:https?:\/\/)?(?:www\.)?([^"/]+)/.exec(preview)?.[1];
  if (tool === "web_search") return `« ${preview.replace(/^[\s"«]+|[\s"»]+$/g, "").slice(0, 80)} »`;
  if (tool === "web_extract" || (tool.startsWith("browser_") && tool !== "browser_vault")) {
    const site = /https?:\/\/(?:www\.)?([^/\s"']+)/.exec(preview)?.[1];
    if (site) return site;
    if (tool.startsWith("browser_") && PLAIN.test(preview)) return preview.slice(0, 90);
  }
  return undefined;
}

/** Une phrase ordinaire : des mots, sans symboles de code (ni « page.goto », ni « click( »). */
const PLAIN = /^(?=.*\p{L}\s\p{L})(?!.*\.\p{L})(?!.*[\p{L}\p{N}_]\()[\p{L}\p{N}\s'’,.:!?«»()…-]+$/u;

/**
 * Ce que l'agent a fait, en une ligne centrée entre les messages : l'action en cours pendant
 * le travail, un résumé à la fin. Le détail se déplie au clic, sous forme de chronologie.
 * Une étape ne clignote que pendant la réponse : restée ouverte après (une réponse d'avant, un autre appareil qui ne
 * l'a pas close), elle est « sans résultat », comme `unknown`, et ne compte pas parmi les échecs.
 */
export function Activity({ tools: raw, running }: { tools: ToolActivity[]; running: boolean }) {
  const [open, setOpen] = useState(false);
  if (raw.length === 0) return null;

  const tools = running ? raw : raw.map((t) => (t.status === "running" ? { ...t, status: "unknown" as const } : t));
  const current = running ? (tools.findLast((t) => t.status === "running") ?? tools.at(-1)) : undefined;
  const kinds = [...new Map(tools.map((t) => [kindOf(t).label, kindOf(t)])).values()];
  const failures = tools.filter((t) => t.status === "error").length;
  const count = `${tools.length} étape${tools.length > 1 ? "s" : ""}`;
  const detail = current && detailOf(current);

  return (
    <div className="flex flex-col items-center text-[12px]">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex max-w-[90%] items-center gap-1.5 rounded-full px-2.5 py-1 text-muted hover:bg-hover hover:text-text"
      >
        {current ? (
          <>
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
            <span className="shrink-0">{kindOf(current).doing}</span>
            {detail && <span className="min-w-0 truncate text-faint">{detail}</span>}
            <span className="shrink-0 text-faint">· {count}</span>
          </>
        ) : (
          <>
            {kinds.slice(0, 3).map(({ label, icon: Icon }) => (
              <Icon key={label} size={12} className="shrink-0 text-faint" />
            ))}
            <span className="shrink-0">{count}</span>
            <span className="min-w-0 truncate text-faint">· {kinds.map((k) => k.label).join(", ")}</span>
            {failures > 0 && <span className="shrink-0 text-faint">· {failures} sans succès</span>}
          </>
        )}
        <ChevronDown size={13} className={`shrink-0 text-faint transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <ol className="fade-in mt-1.5 w-full max-w-md rounded-2xl border border-border bg-surface px-3 py-2" aria-label="Détail des actions">
          {tools.map((t) => {
            const { doing, icon: Icon } = kindOf(t);
            const detail = detailOf(t);
            return (
              <li key={t.id} className="flex items-center gap-2 py-1">
                <span className={`size-1.5 shrink-0 rounded-full ${t.status === "running" ? "animate-pulse bg-accent" : t.status === "error" ? "bg-danger" : "bg-faint/60"}`} />
                <Icon size={13} className="shrink-0 text-faint" />
                <span className="shrink-0 font-medium text-text">{doing}</span>
                {detail && <span className="min-w-0 truncate text-muted">{detail}</span>}
                {t.status === "unknown" ? (
                  <span className="ml-auto shrink-0 pl-2 text-xs text-faint">Pas de résultat</span>
                ) : (
                  t.durationS !== undefined && <span className="ml-auto shrink-0 pl-2 text-xs text-faint">{duration(Math.round(t.durationS * 1000))}</span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
