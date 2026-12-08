/**
 * « Fait » et « Plus tard » sur un rappel (src/shared/reminders.ts, tickets 31 et 8) : les choix de « Plus tard », ce
 * que montre la bulle d'un rappel qui arrive, et la ligne qui dit quand il revient. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import type { ChatMessage, Routine } from "../src/shared/types.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ».
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { dueReminderAt, isReminderRoutine, laterChoices, laterLine, onceAt, REMINDER_PROMPT, reminderState } = await import("../src/shared/reminders.ts");

const PARIS = "Europe/Paris";

function routine(fields: Partial<Routine> = {}): Routine {
  return {
    key: "default:j1",
    jobId: "j1",
    name: "Appeler la CAF",
    reminder: "Appeler la CAF",
    schedule: { kind: "once", at: "2026-11-08T09:00:00+01:00" },
    timeZone: PARIS,
    state: "completed",
    technical: false,
    nextRunAt: null,
    lastRunAt: 1_000,
    lastOutcome: "done",
    failureStreak: 0,
    missed: null,
    repeat: null,
    conversationId: "c1",
    createdAt: 0,
    ...fields,
  };
}

function message(reminder: Partial<NonNullable<ChatMessage["reminder"]>> = {}, createdAt = 2_000): Pick<ChatMessage, "reminder" | "createdAt" | "status"> {
  return { createdAt, status: "done", reminder: { jobId: "j1", name: "Appeler la CAF", key: "default:j1", ...reminder } };
}

describe("les choix de « Plus tard »", () => {
  it("dans 15 min, dans 1 h, ce soir s'il reste le temps, demain matin à 9 h", () => {
    const morning = laterChoices(new Date(2026, 10, 8, 10, 0));
    assert.deepEqual(
      morning.map((c) => c.label),
      ["In 15 min", "In 1 hour", "This evening", "Tomorrow morning"],
    );
    assert.equal(morning[0].at.getTime(), new Date(2026, 10, 8, 10, 15).getTime());
    assert.equal(morning[2].at.getTime(), new Date(2026, 10, 8, 19, 0).getTime());
    assert.equal(morning[3].at.getTime(), new Date(2026, 10, 9, 9, 0).getTime());
    // À 18 h, « This evening » n'a plus de sens.
    assert.deepEqual(
      laterChoices(new Date(2026, 10, 8, 18, 0)).map((c) => c.label),
      ["In 15 min", "In 1 hour", "Tomorrow morning"],
    );
  });
});

describe("un rappel", () => {
  it("un message de rappel ou une heure unique ; ni une tâche qui revient, ni une routine sur événement", () => {
    assert.equal(isReminderRoutine(routine()), true);
    assert.equal(isReminderRoutine(routine({ reminder: "Loyer", schedule: { kind: "cron", expr: "0 9 5 * *" } })), true);
    assert.equal(isReminderRoutine(routine({ reminder: undefined, prompt: "Résume mes mails.", schedule: { kind: "cron", expr: "0 8 * * *" } })), false);
    assert.equal(isReminderRoutine(routine({ key: "@trigger:t1", reminder: undefined, schedule: null })), false);
  });

  it("le début de sa consigne est celui que le service reconnaît", () => {
    const service = readFileSync(new URL("../../sync/src/routines.ts", import.meta.url), "utf8");
    assert.ok(service.includes(`export const REMINDER = "${REMINDER_PROMPT}";`));
  });
});

describe("la bulle d'un rappel qui arrive", () => {
  it("le dernier passage : les boutons, sur un serveur qui sait les faire", () => {
    assert.deepEqual(reminderState(message(), routine(), true), { kind: "open" });
    assert.deepEqual(reminderState(message(), routine(), false), { kind: "none" }, "un serveur d'avant");
  });

  it("ce qu'on en a fait, écrit sur le message, même sans fiche ni serveur à jour", () => {
    assert.deepEqual(reminderState(message({ done: 3_000 }), undefined, false), { kind: "done" });
    assert.deepEqual(reminderState(message({ later: { at: 9_000, key: "default:j2" } }), routine(), true), { kind: "later", at: 9_000 });
  });

  it("coché dans la vue Rappels : « Fait » sur le dernier passage seulement", () => {
    const daily = routine({ schedule: { kind: "cron", expr: "0 9 * * *" }, state: "scheduled", doneAt: 2_500 });
    assert.deepEqual(reminderState(message(), daily, true), { kind: "done" });
    assert.deepEqual(reminderState(message({}, 3_000), daily, true), { kind: "open" }, "coché avant que ce passage arrive");
  });

  it("rien de plus : un passage dépassé, une tâche qui n'est pas un rappel, une ligne discrète, un échec", () => {
    assert.deepEqual(reminderState(message(), routine({ lastRunAt: 5_000 }), true), { kind: "none" });
    assert.deepEqual(reminderState(message(), routine({ reminder: undefined, prompt: "Résume.", schedule: { kind: "cron", expr: "0 8 * * *" } }), true), { kind: "none" });
    assert.deepEqual(reminderState(message({ outcome: "missed" }), routine(), true), { kind: "none" });
    assert.deepEqual(reminderState(message({ outcome: "failed" }), routine(), true), { kind: "none" });
    assert.deepEqual(reminderState(message(), undefined, true), { kind: "none" }, "la fiche n'est plus là");
    assert.deepEqual(reminderState(message({ key: undefined }), routine(), true), { kind: "none" });
  });
});

describe("quand il revient", () => {
  // Dimanche 8 novembre 2026, 14 h 55 à Paris.
  const NOW = Date.parse("2026-11-08T14:55:00+01:00");
  it("à venir, puis passé", () => {
    assert.equal(laterLine(Date.parse("2026-11-08T15:10:00+01:00"), PARIS, NOW), "I'll remind you at 3:10 PM");
    assert.equal(laterLine(Date.parse("2026-11-09T09:00:00+01:00"), PARIS, NOW), "I'll remind you tomorrow at 9 AM");
    assert.equal(laterLine(Date.parse("2026-11-08T14:10:00+01:00"), PARIS, NOW), "Postponed to 2:10 PM");
  });
});

describe("« Me le rappeler » sur une chose d'une liste (ticket 28)", () => {
  const now = new Date(2026, 10, 9, 14, 0);

  it("à l'échéance : 9 h pour un jour sans heure, l'heure écrite sinon", () => {
    assert.equal(onceAt(dueReminderAt("2026-11-14", now)!), "2026-11-14T09:00");
    assert.equal(onceAt(dueReminderAt("2026-11-09T18:30", now)!), "2026-11-09T18:30");
  });

  it("pas d'échéance à proposer si elle est passée, ou absente", () => {
    assert.equal(dueReminderAt("2026-11-09", now), null, "aujourd'hui 9 h est déjà passé");
    assert.equal(dueReminderAt("2026-11-01T10:00", now), null);
    assert.equal(dueReminderAt(undefined, now), null);
    assert.equal(dueReminderAt("vendredi", now), null);
  });
});
