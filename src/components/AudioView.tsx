import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AudioLines, Mic, RefreshCw, Volume2 } from "lucide-react";
import type { ElevenVoice, Project, VoiceoverResult } from "../types";

interface AudioViewProps {
  project: Project | null;
  onRefreshProjects: () => Promise<void>;
}

export function AudioView({ project, onRefreshProjects }: AudioViewProps) {
  const [voiceIdOverride, setVoiceIdOverride] = useState("");
  const [voices, setVoices] = useState<ElevenVoice[]>([]);
  const [audioDataUrl, setAudioDataUrl] = useState<string | null>(null);
  const [sfxPrompt, setSfxPrompt] = useState("Metallic sci-fi power up sound effect, crisp game audio");
  const [sfxDuration, setSfxDuration] = useState(2.5);
  const [sfxPath, setSfxPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function loadVoices() {
    try {
      const list = await invoke<ElevenVoice[]>("cmd_list_elevenlabs_voices", {
        apiKeyOverride: null,
      });
      setVoices(list);
    } catch {
      // ignore if key isn't configured yet
    }
  }

  useEffect(() => {
    loadVoices();
  }, []);

  useEffect(() => {
    setAudioDataUrl(null);
    if (project?.audio_path) {
      invoke<string>("cmd_read_file_data_url", { path: project.audio_path })
        .then(setAudioDataUrl)
        .catch(() => setAudioDataUrl(null));
    }
  }, [project?.audio_path]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne ou crée d'abord un projet dans l'Atelier Script.
      </div>
    );
  }

  async function handleGenerateVoiceover() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await invoke<VoiceoverResult>("cmd_generate_voiceover", {
        projectId: project.id,
        scriptText: project.script,
        voiceIdOverride: voiceIdOverride.trim() || null,
      });
      setStatus(
        `Voix off générée ! ${res.word_count} mots alignés (${res.duration_sec.toFixed(1)} s). words.json prêt pour Remotion.`
      );
      await onRefreshProjects();
      const dataUrl = await invoke<string>("cmd_read_file_data_url", { path: res.audio_path });
      setAudioDataUrl(dataUrl);
    } catch (e) {
      setStatus(`Erreur ElevenLabs : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateSfx() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const path = await invoke<string>("cmd_generate_sfx", {
        projectId: project.id,
        prompt: sfxPrompt,
        durationSeconds: sfxDuration,
      });
      setSfxPath(path);
      setStatus(`Effet sonore sauvegardé : ${path}`);
    } catch (e) {
      setStatus(`Erreur SFX ElevenLabs : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-white">Audio & Timings — ElevenLabs</h1>
        <p className="text-xs text-zinc-400">
          Utilise l'endpoint <code className="text-violet-300">/with-timestamps</code> pour générer
          ta voix off <strong>ET</strong> les sous-titres mot-à-mot sans utiliser Whisper sur ta CG.
        </p>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Mic className="h-4 w-4 text-violet-400" />
            Voix off du projet ({project.title})
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs text-zinc-400">
                Voix ElevenLabs (menu auto ou override manuel)
              </label>
              <button
                onClick={loadVoices}
                className="flex items-center gap-1 text-[10px] text-cyan-400 hover:text-cyan-300"
              >
                <RefreshCw className="h-3 w-3" />
                Actualiser
              </button>
            </div>
            {voices.length > 0 ? (
              <select
                value={voiceIdOverride}
                onChange={(e) => setVoiceIdOverride(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              >
                <option value="">Voix par défaut (Réglages)</option>
                {voices.map((v) => (
                  <option key={v.voice_id} value={v.voice_id}>
                    {v.name} ({v.category})
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={voiceIdOverride}
                onChange={(e) => setVoiceIdOverride(e.target.value)}
                placeholder="Connecte ElevenLabs dans Réglages pour charger la liste"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            )}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400">
            <div className="mb-1 font-medium text-zinc-300">Aperçu du texte envoyé :</div>
            <p className="line-clamp-6 whitespace-pre-wrap text-[11px]">
              {project.script || "(Script vide — remplis d'abord l'Atelier Script)"}
            </p>
          </div>

          <button
            disabled={busy || !project.script.trim()}
            onClick={handleGenerateVoiceover}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
          >
            <AudioLines className="h-4 w-4" />
            {busy ? "Génération en cours…" : "Générer voix off + words.json"}
          </button>

          {audioDataUrl && (
            <div className="space-y-1.5 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
              <div className="text-[11px] font-medium text-emerald-300">
                Écouter la voix off générée
              </div>
              <audio controls src={audioDataUrl} className="w-full" />
              {project.words_json_path && (
                <div className="truncate font-mono text-[10px] text-zinc-400">
                  Timings : {project.words_json_path}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Volume2 className="h-4 w-4 text-cyan-400" />
            Générateur d'effets sonores (SFX)
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Description du bruitage</label>
            <textarea
              value={sfxPrompt}
              onChange={(e) => setSfxPrompt(e.target.value)}
              rows={4}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-xs text-white focus:border-cyan-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 flex justify-between text-xs text-zinc-400">
              <span>Durée</span>
              <span className="font-mono text-white">{sfxDuration.toFixed(1)} s</span>
            </label>
            <input
              type="range"
              min={0.5}
              max={10}
              step={0.5}
              value={sfxDuration}
              onChange={(e) => setSfxDuration(parseFloat(e.target.value))}
              className="w-full accent-cyan-400"
            />
          </div>
          <button
            disabled={busy || !sfxPrompt.trim()}
            onClick={handleGenerateSfx}
            className="w-full rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
          >
            Générer le bruitage (.mp3)
          </button>
          {sfxPath && (
            <div className="truncate rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[11px] text-zinc-300">
              {sfxPath}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
