import { CircleStop, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import { frenchVoices, matchVoice, voiceLabel, voiceQuality } from "@shared/speech";
import type { AgentVoice } from "@shared/types";
import { SAMPLE, listenSample, stopListening, stopSample, useReading, useVoices } from "../lib/speech";
import { fieldClass, labelClass } from "./Modal";

const keyOf = (v: { name?: string; language?: string }) => `${v.language ?? ""}|${v.name ?? ""}`;

/**
 * La voix d'un agent (ticket 23), dans sa fiche : « Sa voix » parmi les voix françaises de cet appareil, avec un exemple,
 * et « Lire ses réponses à voix haute ». Le choix suit les autres appareils ; celui qui n'a pas cette voix prend la même
 * d'une autre qualité, sinon la voix française par défaut. Une voix choisie ailleurs reste choisie, même absente d'ici.
 */
export function AgentVoiceFields({ value, onChange, agentName }: { value: AgentVoice; onChange: (voice: AgentVoice) => void; agentName: string }) {
  const voices = frenchVoices(useVoices());
  const sampling = useReading()?.messageId === SAMPLE;
  const [you, setYou] = useState<{ name: string; vous: boolean }>({ name: "", vous: false });
  useEffect(() => {
    void window.orion.preferences.get().then((p) => setYou({ name: p.name, vous: p.address === "vous" }), () => {});
  }, []);
  // L'exemple s'arrête avec la fiche.
  useEffect(() => stopSample, []);

  const chosen = value.name ? voices.find((v) => v.name === value.name && (!value.language || v.language === value.language)) : undefined;
  const here = value.name && !chosen ? matchVoice(voices, value) : undefined;
  const elsewhere = Boolean(value.name && !chosen);
  const sample = `Bonjour${you.name ? ` ${you.name}` : ""}, c'est ${agentName}. Je ${you.vous ? "vous" : "te"} lirai mes réponses avec cette voix.`;

  return (
    <>
      <label className={labelClass} htmlFor="agent-voice">Sa voix</label>
      <div className="mt-1.5 flex items-center gap-2 phone:flex-wrap">
        <select
          id="agent-voice"
          value={value.name ? keyOf(value) : ""}
          onChange={(e) => {
            // « Voix par défaut » : plus de nom. La voix choisie ailleurs : inchangée.
            const picked = voices.find((v) => keyOf(v) === e.target.value);
            const { name: _name, language: _language, ...rest } = value;
            if (picked) onChange({ ...rest, name: picked.name, language: picked.language });
            else if (!e.target.value) onChange(rest);
          }}
          className={fieldClass("mt-0 min-w-0 flex-1")}
        >
          <option value="">Voix par défaut</option>
          {elsewhere && <option value={keyOf(value)}>{voiceLabel({ id: "", name: value.name ?? "", language: value.language ?? "fr-FR", quality: voiceQuality(value.name ?? "") })} · choisie sur un autre appareil</option>}
          {voices.map((v) => (
            <option key={keyOf(v)} value={keyOf(v)}>
              {voiceLabel(v)}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => (sampling ? stopListening() : listenSample(sample, value))}
          className="flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-[13px] font-medium hover:bg-hover"
        >
          {sampling ? <CircleStop size={14} /> : <Volume2 size={14} />}
          {sampling ? "Arrêter" : "Écouter un exemple"}
        </button>
      </div>
      {elsewhere && (
        <p className="mt-1 text-[12px] text-muted">
          {here ? `Absente de cet appareil : ${agentName} y parle avec « ${voiceLabel(here)} ».` : `Absente de cet appareil : ${agentName} y parle avec la voix par défaut.`}
        </p>
      )}

      <label className="mt-4 flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          checked={value.speakReplies === true}
          onChange={(e) => {
            const { speakReplies: _, ...rest } = value;
            onChange(e.target.checked ? { ...rest, speakReplies: true } : rest);
          }}
          className="mt-1"
        />
        <span>
          <span className="block text-[13px] font-medium">Lire ses réponses à voix haute</span>
          <span className="block text-[12px] text-muted">Sur l'appareil où la conversation est ouverte.</span>
        </span>
      </label>
    </>
  );
}
