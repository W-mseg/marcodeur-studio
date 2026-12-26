import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clapperboard, Save, Sparkles, Wand2 } from "lucide-react";
import type { AiTextResponse, Project, StoryboardScene, YouTubeMeta } from "../types";
import { ManualPromptModal } from "./ManualPromptModal";

interface ScriptViewProps {
  project: Project | null;
  onSaveProject: (updated: Project) => Promise<void>;
  onCreateBlankProject: () => Promise<void>;
  onUsageChanged: () => void;
}

const QUICK_REVISIONS = [
  "Raccourcis le hook pour qu'il dure moins de 12 secondes et frappe dès la 1re phrase.",
  "Rends le ton plus incisif et concret, enlève tout remplissage.",
  "Renforce l'intégration naturelle de TripoAI (en montrant une limite honnête + un gain de temps).",
  "Renforce la mention naturelle d'ElevenLabs (voix off + SFX).",
];

function stripFence(raw: string): string {
  const t = raw.trim();
  if (t.startsWith("```json")) return t.slice(7).replace(/```$/, "").trim();
  if (t.startsWith("```")) return t.slice(3).replace(/```$/, "").trim();
  return t;
}

export function ScriptView({
  project,
  onSaveProject,
  onCreateBlankProject,
  onUsageChanged,
}: ScriptViewProps) {
  const [angleNotes, setAngleNotes] = useState("");
  const [customInstruction, setCustomInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [manualModal, setManualModal] = useState<{
    title: string;
    prompt: string;
    mode: "generate" | "revise";
  } | null>(null);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center">
        <p className="mb-4 text-sm text-zinc-400">
          Aucun projet sélectionné. Choisis un sujet dans le Radar ou crée un nouveau projet.
        </p>
        <button
          onClick={onCreateBlankProject}
          className="rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500"
        >
          Nouveau projet vidéo
        </button>
      </div>
    );
  }

  const storyboard: StoryboardScene[] = (() => {
    try {
      return JSON.parse(project.storyboard_json || "[]");
    } catch {
      return [];
    }
  })();

  async function applyGeneratedScriptJson(rawText: string) {
    if (!project) return;
    const parsed = JSON.parse(stripFence(rawText));
    const meta: YouTubeMeta = {
      altTitles: parsed.altTitles || [],
      youtubeDescription: parsed.youtubeDescription || "",
      tags: parsed.tags || [],
      privacyStatus: "unlisted",
      notifySubscribers: false,
    };
    const updated: Project = {
      ...project,
      title: parsed.title || project.title,
      script: parsed.script || "",
      storyboard_json: JSON.stringify(parsed.storyboard || [], null, 2),
      youtube_meta_json: JSON.stringify(meta, null, 2),
    };
    await onSaveProject(updated);
    setStatus("Script, storyboard et métadonnées YouTube mis à jour !");
  }

  async function handleGenerateApi() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const resp = await invoke<AiTextResponse>("cmd_generate_script", {
        topic: project.topic || project.title,
        angleNotes,
      });
      await applyGeneratedScriptJson(resp.text);
      onUsageChanged();
    } catch (e) {
      setStatus(`Erreur génération : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenManualGenerate() {
    if (!project) return;
    const prompt = await invoke<string>("cmd_build_script_prompt", {
      topic: project.topic || project.title,
      angleNotes,
    });
    setManualModal({
      title: "Générer le script (Mode 0 €)",
      prompt,
      mode: "generate",
    });
  }

  async function handleReviseApi(instruction: string) {
    if (!project || !project.script.trim() || !instruction.trim()) return;
    setBusy(true);
    setStatus(null);
    try {
      const resp = await invoke<AiTextResponse>("cmd_revise_script", {
        currentScript: project.script,
        instruction,
      });
      await onSaveProject({ ...project, script: resp.text });
      setStatus(`Script révisé (~${resp.estimated_eur.toFixed(4)} €).`);
      onUsageChanged();
    } catch (e) {
      setStatus(`Erreur révision : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenManualRevise(instruction: string) {
    if (!project || !instruction.trim()) return;
    const prompt = await invoke<string>("cmd_build_revision_prompt", {
      currentScript: project.script,
      instruction,
    });
    setManualModal({
      title: "Réviser le script (Mode 0 €)",
      prompt,
      mode: "revise",
    });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Atelier Script</h1>
          <p className="text-xs text-zinc-400">
            Rédige et peaufine ton script avec ton <code className="text-violet-300">script.md</code>{" "}
            et les repères de capture TripoAI / ElevenLabs.
          </p>
        </div>
        <button
          onClick={() => onSaveProject(project).then(() => setStatus("Projet sauvegardé."))}
          className="flex items-center gap-1.5 rounded-xl bg-zinc-800 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-700"
        >
          <Save className="h-3.5 w-3.5" />
          Sauvegarder
        </button>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="grid gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 md:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-400">Titre de travail</label>
          <input
            value={project.title}
            onChange={(e) => onSaveProject({ ...project, title: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-400">
            Angles / consignes spéciales
          </label>
          <input
            value={angleNotes}
            onChange={(e) => setAngleNotes(e.target.value)}
            placeholder="Ex: Focus comparatif TripoAI vs Meshy, 10 min max"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
        <div className="md:col-span-2">
          <label className="mb-1 block text-xs font-medium text-zinc-400">
            Sujet / brief source
          </label>
          <textarea
            value={project.topic}
            onChange={(e) => onSaveProject({ ...project, topic: e.target.value })}
            rows={2}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap justify-end gap-2 md:col-span-2">
          <button
            onClick={handleOpenManualGenerate}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Générer script (Mode 0 €)
          </button>
          <button
            disabled={busy}
            onClick={handleGenerateApi}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {busy ? "Rédaction…" : "Générer script (API Gemini)"}
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 lg:col-span-2">
          <label className="mb-2 text-xs font-semibold text-zinc-300">
            Script voix off (les lignes [CAPTURE_TRIPO] etc. sont retirées automatiquement pour ElevenLabs)
          </label>
          <textarea
            value={project.script}
            onChange={(e) => onSaveProject({ ...project, script: e.target.value })}
            rows={18}
            placeholder="[GAMEPLAY]&#10;Et si tu pouvais créer un boss 3D complet et sa voix en 10 minutes ?..."
            className="w-full flex-1 rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100 focus:border-violet-500 focus:outline-none"
          />

          <div className="mt-3 space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REVISIONS.map((inst) => (
                <button
                  key={inst}
                  disabled={busy || !project.script.trim()}
                  onClick={() => handleReviseApi(inst)}
                  className="rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-violet-500 hover:text-white disabled:opacity-40"
                >
                  {inst.slice(0, 36)}…
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={customInstruction}
                onChange={(e) => setCustomInstruction(e.target.value)}
                placeholder="Instruction de modification sur mesure…"
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
              <button
                onClick={() => handleOpenManualRevise(customInstruction)}
                className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20"
              >
                0 €
              </button>
              <button
                disabled={busy || !customInstruction.trim()}
                onClick={() => handleReviseApi(customInstruction)}
                className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Réviser
              </button>
            </div>
          </div>
        </div>

        {/* Storyboard */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-white">
            <Clapperboard className="h-3.5 w-3.5 text-cyan-400" />
            Storyboard ({storyboard.length} scènes)
          </h3>
          {storyboard.length === 0 ? (
            <p className="text-xs text-zinc-500">
              Génère un script pour voir automatiquement les scènes, tags d'affiliation et
              découpes Shorts 9:16.
            </p>
          ) : (
            <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
              {storyboard.map((scene) => (
                <div
                  key={scene.id}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-white">{scene.label}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                      {scene.visualType}
                    </span>
                    {scene.shortCandidate && (
                      <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                        Short 9:16
                      </span>
                    )}
                    {scene.affiliateTag && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                        {scene.affiliateTag}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] text-zinc-400">{scene.narration}</p>
                  {scene.overlayText && (
                    <p className="mt-1 text-[10px] text-amber-300">
                      Texte écran : {scene.overlayText}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {manualModal && (
        <ManualPromptModal
          title={manualModal.title}
          prompt={manualModal.prompt}
          onClose={() => setManualModal(null)}
          onApply={async (pasted) => {
            try {
              if (manualModal.mode === "generate") {
                await applyGeneratedScriptJson(pasted);
              } else {
                await onSaveProject({ ...project, script: pasted });
                setStatus("Script révisé en Mode 0 € !");
              }
              setManualModal(null);
            } catch (e) {
              setStatus(`Erreur parsing réponse collée : ${e}`);
            }
          }}
        />
      )}
    </div>
  );
}
