import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bot,
  CheckCircle2,
  KeyRound,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Video,
  Wand2,
} from "lucide-react";
import type { BrollShot, Project } from "../types";
import { ManualPromptModal } from "./ManualPromptModal";

interface BrollStudioViewProps {
  project: Project | null;
  onRefreshProjects: () => Promise<void>;
  onUsageChanged: () => void;
}

function stripFence(raw: string): string {
  const t = raw.trim();
  if (t.startsWith("```")) {
    const nl = t.indexOf("\n");
    const body = nl >= 0 ? t.slice(nl + 1) : t.slice(3);
    return body.replace(/```\s*$/, "").trim();
  }
  return t;
}

function normalizeShots(raw: unknown[]): BrollShot[] {
  return raw.map((entry, idx) => {
    const item = (entry || {}) as Record<string, unknown>;
    const tt = String(item.target_type || "tripo");
    const target_type: BrollShot["target_type"] =
      tt === "elevenlabs" || tt === "web_scroll" || tt === "custom_url" ? tt : "tripo";
    const defaultUrl =
      target_type === "elevenlabs"
        ? "https://elevenlabs.io/app/speech-synthesis/text-to-speech"
        : "https://studio.tripo3d.ai/";
    return {
      id: String(item.id || `br_${Date.now()}_${idx}`),
      scene_id: String(item.scene_id || "s1"),
      scene_label: String(item.scene_label || `Plan ${idx + 1}`),
      title: String(item.title || "B-roll auto"),
      target_type,
      url: String(item.url || defaultUrl),
      prompt_to_type: String(item.prompt_to_type || ""),
      duration_sec: Math.max(3, Math.min(45, Number(item.duration_sec) || 7)),
      notes: String(item.notes || ""),
      status: String(item.status || "pending"),
      clip_path: item.clip_path ? String(item.clip_path) : null,
    };
  });
}

export function BrollStudioView({
  project,
  onRefreshProjects,
  onUsageChanged,
}: BrollStudioViewProps) {
  const [provider, setProvider] = useState<"claude_cli" | "gemini">("claude_cli");
  const [shots, setShots] = useState<BrollShot[]>([]);
  const [autoClickGenerate, setAutoClickGenerate] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [manualPrompt, setManualPrompt] = useState<string | null>(null);

  useEffect(() => {
    if (!project) {
      setShots([]);
      return;
    }
    try {
      const parsed = JSON.parse(project.broll_plan_json || "[]");
      setShots(Array.isArray(parsed) ? normalizeShots(parsed) : []);
    } catch {
      setShots([]);
    }
  }, [project?.id, project?.broll_plan_json]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet pour générer et filmer ses B-roll automatiquement.
      </div>
    );
  }

  async function persistShots(next: BrollShot[]) {
    if (!project) return;
    setShots(next);
    await invoke("cmd_save_project_broll_plan", {
      projectId: project.id,
      brollPlanJson: JSON.stringify(next, null, 2),
    });
    await onRefreshProjects();
  }

  function updateShot(id: string, patch: Partial<BrollShot>) {
    setShots((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  async function handleOpenLogin() {
    setBusyId("__LOGIN__");
    setStatus(
      "Ouverture du navigateur dédié Marcodeur Studio (Edge/Chrome) : connecte-toi 1 fois à TripoAI et ElevenLabs, puis ferme la fenêtre."
    );
    try {
      const msg = await invoke<string>("cmd_open_broll_login_browser");
      setStatus(msg);
    } catch (e) {
      setStatus(`Erreur ouverture navigateur : ${e}`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleAnalyzeNeeds() {
    if (!project) return;
    setBusyId("__PLAN__");
    setStatus(
      `Analyse IA des besoins B-roll via ${provider === "claude_cli" ? "Claude CLI" : "Gemini"}…`
    );
    try {
      const raw = await invoke<string>("cmd_generate_broll_plan", {
        projectTitle: project.title,
        fullScript: project.script || "",
        storyboardJson: project.storyboard_json || "[]",
        topic: project.topic || "",
        provider,
      });
      const parsed = JSON.parse(stripFence(raw));
      if (!Array.isArray(parsed)) throw new Error("Tableau JSON attendu.");
      await persistShots(normalizeShots(parsed));
      setStatus(`${parsed.length} B-roll proposés ! Tu peux modifier ou lancer le filmage auto.`);
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur analyse B-roll : ${e}`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenManualPlan() {
    if (!project) return;
    const prompt = await invoke<string>("cmd_build_broll_plan_prompt", {
      projectTitle: project.title,
      fullScript: project.script || "",
      storyboardJson: project.storyboard_json || "[]",
      topic: project.topic || "",
    });
    setManualPrompt(prompt);
  }

  async function handleAddShot() {
    const newShot: BrollShot = {
      id: `br_${Date.now()}`,
      scene_id: "custom",
      scene_label: "Custom",
      title: "Démo TripoAI",
      target_type: "tripo",
      url: "https://studio.tripo3d.ai/",
      prompt_to_type: "dark cyber-fantasy boss monster, game ready 3D model",
      duration_sec: 8,
      notes: "",
      status: "pending",
      clip_path: null,
    };
    await persistShots([...shots, newShot]);
  }

  async function handleDeleteShot(id: string) {
    await persistShots(shots.filter((s) => s.id !== id));
  }

  async function recordSingleShot(shot: BrollShot): Promise<BrollShot | null> {
    if (!project) return null;
    setBusyId(shot.id);
    setStatus(
      `Filmage automatique 1080p en cours : "${shot.title}" (${shot.duration_sec}s)… Si un login ou CAPTCHA apparaît, valide-le manuellement dans la fenêtre.`
    );
    try {
      const mp4Path = await invoke<string>("cmd_record_broll_shot", {
        projectId: project.id,
        shot,
        autoClickGenerate,
      });
      const updated: BrollShot = { ...shot, status: "done", clip_path: mp4Path };
      setStatus(`B-roll filmé et ajouté automatiquement dans Montage : ${mp4Path}`);
      return updated;
    } catch (e) {
      setStatus(`Erreur filmage "${shot.title}" : ${e}`);
      return null;
    } finally {
      setBusyId(null);
    }
  }

  async function handleRecordOne(shot: BrollShot) {
    const updated = await recordSingleShot(shot);
    if (updated) {
      await persistShots(shots.map((s) => (s.id === updated.id ? updated : s)));
    }
  }

  async function handleRecordAll() {
    const pending = shots.filter((s) => s.status !== "done");
    if (pending.length === 0) {
      setStatus("Tous les B-roll sont déjà filmés !");
      return;
    }
    let current = [...shots];
    for (const shot of pending) {
      const updated = await recordSingleShot(shot);
      if (updated) {
        current = current.map((s) => (s.id === updated.id ? updated : s));
        await persistShots(current);
      } else {
        break;
      }
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Studio B-roll IA — Capture d'onglet auto</h1>
          <p className="text-xs text-zinc-400">
            L'IA analyse ta vidéo, pilote un navigateur dédié (Edge/Chrome) en{" "}
            <strong className="text-zinc-200">1920×1080</strong>, filme <strong>TripoAI</strong>,{" "}
            <strong>ElevenLabs</strong> ou des pages web et envoie les <code>.mp4</code> directement
            dans <strong>Montage</strong>.
          </p>
        </div>

        <button
          disabled={busyId !== null}
          onClick={handleOpenLogin}
          className="flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
        >
          <KeyRound className="h-3.5 w-3.5" />
          {busyId === "__LOGIN__"
            ? "Navigateur ouvert…"
            : "Connecter mes comptes (1 fois)"}
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1.5">
            <button
              onClick={() => setProvider("claude_cli")}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                provider === "claude_cli"
                  ? "bg-emerald-600 text-white"
                  : "border border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-white"
              }`}
            >
              Claude CLI
            </button>
            <button
              onClick={() => setProvider("gemini")}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                provider === "gemini"
                  ? "bg-violet-600 text-white"
                  : "border border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-white"
              }`}
            >
              API Gemini
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
            <input
              type="checkbox"
              checked={autoClickGenerate}
              onChange={(e) => setAutoClickGenerate(e.target.checked)}
              className="accent-amber-400"
            />
            Cliquer auto sur « Générer » (consomme des crédits)
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleAddShot}
            className="flex items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Ajouter un B-roll
          </button>
          <button
            onClick={handleOpenManualPlan}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Mode 0 €
          </button>
          <button
            disabled={busyId !== null}
            onClick={handleAnalyzeNeeds}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {busyId === "__PLAN__" ? "Analyse…" : "Analyser les besoins B-roll"}
          </button>
          {shots.length > 0 && (
            <button
              disabled={busyId !== null}
              onClick={handleRecordAll}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Bot className="h-3.5 w-3.5" />
              Tout filmer auto
            </button>
          )}
        </div>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 px-4 py-2.5 text-[11px] text-zinc-400">
        ℹ️ <strong>Premier lancement :</strong> l'app installe automatiquement{" "}
        <code>playwright-core</code> une seule fois en arrière-plan (utilise ton Edge/Chrome
        existant, zéro gros téléchargement). Si un site affiche un CAPTCHA, la fenêtre reste
        ouverte pour que tu puisses le valider toi-même avant la capture.
      </div>

      {shots.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
          <Video className="mx-auto mb-3 h-7 w-7 text-zinc-600" />
          <p>
            Aucun B-roll planifié. Clique sur{" "}
            <strong className="text-white">Analyser les besoins B-roll</strong> pour laisser l'IA
            proposer les captures idéales (TripoAI, ElevenLabs, articles web).
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {shots.map((shot) => (
            <div
              key={shot.id}
              className="space-y-2.5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
                    {shot.scene_label}
                  </span>
                  {shot.status === "done" ? (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      Filmé & ajouté au Montage
                    </span>
                  ) : (
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-400">
                      À filmer
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    disabled={busyId !== null}
                    onClick={() => handleRecordOne(shot)}
                    className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" />
                    {busyId === shot.id ? "Filmage…" : "Filmer ce B-roll"}
                  </button>
                  <button
                    onClick={() => handleDeleteShot(shot.id)}
                    className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid gap-2 md:grid-cols-4">
                <input
                  value={shot.title}
                  onChange={(e) => updateShot(shot.id, { title: e.target.value })}
                  onBlur={() => persistShots(shots)}
                  placeholder="Titre du B-roll"
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-semibold text-white md:col-span-2"
                />
                <select
                  value={shot.target_type}
                  onChange={(e) => {
                    const tt = e.target.value as BrollShot["target_type"];
                    const autoUrl =
                      tt === "tripo"
                        ? "https://studio.tripo3d.ai/"
                        : tt === "elevenlabs"
                          ? "https://elevenlabs.io/app/speech-synthesis/text-to-speech"
                          : shot.url;
                    const next = shots.map((s) =>
                      s.id === shot.id ? { ...s, target_type: tt, url: autoUrl } : s
                    );
                    persistShots(next);
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="tripo">TripoAI (3D)</option>
                  <option value="elevenlabs">ElevenLabs (Voix)</option>
                  <option value="web_scroll">Article / Page web</option>
                  <option value="custom_url">URL personnalisée</option>
                </select>
                <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                  <span>Durée</span>
                  <input
                    type="number"
                    min={3}
                    max={45}
                    value={shot.duration_sec}
                    onChange={(e) =>
                      updateShot(shot.id, {
                        duration_sec: Math.max(3, Math.min(45, Number(e.target.value) || 7)),
                      })
                    }
                    onBlur={() => persistShots(shots)}
                    className="w-16 rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-center font-mono text-xs text-white"
                  />
                  <span>s</span>
                </div>
                <input
                  value={shot.url}
                  onChange={(e) => updateShot(shot.id, { url: e.target.value })}
                  onBlur={() => persistShots(shots)}
                  placeholder="https://..."
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200 md:col-span-2"
                />
                <input
                  value={shot.prompt_to_type}
                  onChange={(e) => updateShot(shot.id, { prompt_to_type: e.target.value })}
                  onBlur={() => persistShots(shots)}
                  placeholder="Prompt / texte à taper automatiquement (optionnel)"
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 md:col-span-2"
                />
              </div>

              {shot.clip_path && (
                <div className="truncate font-mono text-[10px] text-emerald-300">
                  Clip enregistré : {shot.clip_path}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {manualPrompt && (
        <ManualPromptModal
          title="Analyser les besoins B-roll (Mode 0 €)"
          prompt={manualPrompt}
          onClose={() => setManualPrompt(null)}
          onApply={async (pasted) => {
            try {
              const parsed = JSON.parse(stripFence(pasted));
              if (!Array.isArray(parsed)) throw new Error("Tableau JSON attendu.");
              await persistShots(normalizeShots(parsed));
              setManualPrompt(null);
              setStatus("Shotlist B-roll appliquée en Mode 0 € !");
            } catch (e) {
              setStatus(`Erreur JSON collé : ${e}`);
            }
          }}
        />
      )}
    </div>
  );
}
