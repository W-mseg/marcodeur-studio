import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Cloud,
  Cpu,
  EyeOff,
  FileJson,
  Film,
  FolderPlus,
  Play,
  RefreshCw,
  Server,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  ClipEntry,
  OneClickRenderReport,
  PrepReport,
  Project,
} from "../types";

interface MontageViewProps {
  project: Project | null;
  settings: Record<string, string>;
  onSaveProject: (updated: Project) => Promise<void>;
  onRefreshProjects: () => Promise<void>;
}

type RenderMode = "colab" | "friend_gpu" | "aws_lambda";
type FallbackMode = "colab" | "friend_gpu" | "aws_lambda" | "local_cpu";

const GPU_OPTIONS = [
  { id: "auto", label: "Auto (meilleure dispo : T4 → L4 → A100 → CPU)" },
  { id: "t4", label: "NVIDIA T4 (Colab standard)" },
  { id: "l4", label: "NVIDIA L4 (Colab Pro)" },
  { id: "a100", label: "NVIDIA A100 (Colab Pro+)" },
  { id: "friend_rtx", label: "RTX 4090 / 3090 (GPU du pote)" },
  { id: "aws_lambda", label: "AWS Lambda Serverless" },
  { id: "cpu", label: "CPU Fallback (toujours dispo)" },
];

function isCaptureKind(kind: string): boolean {
  const upper = kind.toUpperCase();
  return upper.startsWith("CAPTURE_") || upper.includes("FACECAM") || upper.includes("WEBCAM");
}

export function MontageView({
  project,
  settings,
  onSaveProject,
  onRefreshProjects,
}: MontageViewProps) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [oneClickReport, setOneClickReport] = useState<OneClickRenderReport | null>(null);
  const [renderMode, setRenderMode] = useState<RenderMode>(
    (settings.render_mode as RenderMode) || "colab"
  );
  const [preferredGpu, setPreferredGpu] = useState<string>(settings.preferred_gpu || "auto");
  const [autoFallback, setAutoFallback] = useState<boolean>(
    settings.fallback_gpu_enabled !== "false"
  );
  const [fallbackMode, setFallbackMode] = useState<FallbackMode>(
    (settings.fallback_render_mode as FallbackMode) || "local_cpu"
  );

  useEffect(() => {
    if (settings.render_mode && ["colab", "friend_gpu", "aws_lambda"].includes(settings.render_mode)) {
      setRenderMode(settings.render_mode as RenderMode);
    }
    if (settings.preferred_gpu) setPreferredGpu(settings.preferred_gpu);
    if (settings.fallback_gpu_enabled !== undefined) {
      setAutoFallback(settings.fallback_gpu_enabled !== "false");
    }
    if (
      settings.fallback_render_mode &&
      ["colab", "friend_gpu", "aws_lambda", "local_cpu"].includes(settings.fallback_render_mode)
    ) {
      setFallbackMode(settings.fallback_render_mode as FallbackMode);
    }
  }, [
    settings.render_mode,
    settings.preferred_gpu,
    settings.fallback_gpu_enabled,
    settings.fallback_render_mode,
  ]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet.
      </div>
    );
  }

  const faceless = Boolean(project.faceless_mode);

  const clips: ClipEntry[] = (() => {
    try {
      return JSON.parse(project.clips_json || "[]");
    } catch {
      return [];
    }
  })();

  async function handleToggleFaceless(nextVal: boolean) {
    if (!project) return;
    try {
      await invoke("cmd_set_project_faceless", {
        projectId: project.id,
        facelessMode: nextVal,
      });
      await onRefreshProjects();
      setStatus(
        nextVal
          ? "Mode 100 % FACELESS activé : aucune capture d'écran ni facecam ne sera incluse dans le montage ni dans timeline.json."
          : "Mode standard réactivé : captures d'écran et B-roll autorisés."
      );
    } catch (e) {
      setStatus(`Erreur bascule Faceless : ${e}`);
    }
  }

  async function handleAddClip(kind: string) {
    if (!project) return;
    const selected = await open({
      multiple: false,
      filters: [{ name: "Vidéos", extensions: ["mp4", "mov", "mkv", "webm"] }],
    });
    if (typeof selected === "string") {
      const label = selected.split(/[/\\]/).pop() || "clip.mp4";
      try {
        await invoke<ClipEntry[]>("cmd_add_clip_to_project", {
          projectId: project.id,
          label,
          originalPath: selected,
          kind,
        });
        setStatus(`Clip ajouté : ${label} [${kind}]`);
        await onRefreshProjects();
      } catch (e) {
        setStatus(`Erreur ajout clip : ${e}`);
      }
    }
  }

  async function handleRemoveClip(clipId: string) {
    if (!project) return;
    const next = clips.filter((c) => c.id !== clipId);
    await onSaveProject({ ...project, clips_json: JSON.stringify(next) });
  }

  async function handleOneClickRender() {
    if (!project) return;
    setBusy(true);
    setOneClickReport(null);
    setLogs([]);
    setStatus(
      "Pipeline 1-clic en cours : FFmpeg → timeline.json → render_bundle.zip → rendu GPU distant…"
    );
    try {
      const report = await invoke<OneClickRenderReport>("cmd_one_click_remote_render", {
        projectId: project.id,
        primaryMode: renderMode,
        preferredGpu,
        autoFallback,
        fallbackMode,
      });
      setOneClickReport(report);
      setLogs(report.logs);
      if (report.used_fallback) {
        setStatus(
          `Moteur principal indisponible — bascule auto réussie vers ${report.mode_used} (${report.gpu_used}) !`
        );
      } else if (report.mode_used === "colab") {
        setStatus(
          "Prêt ! Notebook Colab déjà hébergé ouvert + Explorateur ouvert sur render_bundle.zip (0 notebook à créer)."
        );
      } else {
        setStatus(
          `Rendu 1-clic terminé (${report.mode_used} / ${report.gpu_used}, code ${report.exit_code}).`
        );
      }
      await onRefreshProjects();
    } catch (e) {
      setStatus(`Erreur rendu 1-clic : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePrepFFmpeg() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const report = await invoke<PrepReport>("cmd_prepare_ffmpeg_assets", {
        projectId: project.id,
      });
      setLogs(report.logs);
      setStatus(
        `FFmpeg terminé : ${report.proxies_created} proxy(s) 540p créé(s)${
          report.normalized_audio ? " + audio normalisé (-14 LUFS)" : ""
        }.`
      );
      await onRefreshProjects();
    } catch (e) {
      setStatus(`Erreur FFmpeg : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleExportTimeline() {
    if (!project) return;
    setBusy(true);
    try {
      const path = await invoke<string>("cmd_export_remotion_timeline", {
        projectId: project.id,
      });
      setStatus(`timeline.json exporté : ${path}`);
      await onRefreshProjects();
    } catch (e) {
      setStatus(`Erreur export timeline : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-white">Montage — Faceless & Rendu GPU 1-Clic</h1>
        <p className="text-xs text-zinc-400">
          Choisis ta carte graphique (avec bascule automatique si indisponible) et lance tout le
          pipeline <strong>en 1 seul clic</strong> — zéro notebook à créer toi-même.
        </p>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      {/* Mode 100% Faceless (NON coché par défaut) */}
      <label
        className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition ${
          faceless
            ? "border-violet-500/60 bg-violet-500/15"
            : "border-zinc-800 bg-zinc-900/70 hover:border-zinc-700"
        }`}
      >
        <input
          type="checkbox"
          checked={faceless}
          onChange={(e) => handleToggleFaceless(e.target.checked)}
          className="mt-1 h-4 w-4 accent-violet-500"
        />
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
            <EyeOff className={`h-4 w-4 ${faceless ? "text-violet-300" : "text-zinc-400"}`} />
            Mode 100 % Faceless (décoché par défaut)
            {faceless && (
              <span className="rounded-full border border-violet-400/40 bg-violet-500/20 px-2.5 py-0.5 text-[10px] font-bold text-violet-200">
                100 % FACELESS ACTIF
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            {faceless
              ? "Garanti zéro capture d'écran ni facecam : FFmpeg ignore les captures, et timeline.json indique uniquement B-roll + Animations 3D + Motion Graphics."
              : "Coche cette case uniquement pour une vidéo 100 % Faceless sans aucune capture d'écran ni facecam (uniquement B-roll, Animations 3D et Motion Graphics)."}
          </p>
        </div>
      </label>

      {/* Médias & B-roll */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Film className="h-4 w-4 text-violet-400" />
            Médias & B-roll du projet ({clips.length})
          </h2>
          <div className="flex flex-wrap gap-2">
            {!faceless && (
              <>
                <button
                  onClick={() => handleAddClip("CAPTURE_TRIPO")}
                  className="flex items-center gap-1 rounded-lg bg-violet-600/20 px-2.5 py-1.5 text-xs font-medium text-violet-300 hover:bg-violet-600/30"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  + Capture TripoAI
                </button>
                <button
                  onClick={() => handleAddClip("CAPTURE_ELEVENLABS")}
                  className="flex items-center gap-1 rounded-lg bg-cyan-600/20 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-600/30"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  + Capture ElevenLabs
                </button>
              </>
            )}
            <button
              onClick={() => handleAddClip("FACELESS_BROLL")}
              className="flex items-center gap-1 rounded-lg bg-emerald-600/20 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-600/30"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              + B-roll Faceless
            </button>
            <button
              onClick={() => handleAddClip("GAMEPLAY")}
              className="flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              + Gameplay / B-roll
            </button>
          </div>
        </div>

        {clips.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
            {faceless
              ? "Mode Faceless actif : ajoute tes B-roll / gameplays libres (ou laisse vide si tu utilises 100 % Animations 3D Remotion)."
              : "Ajoute tes captures d'écran de démo (TripoAI, ElevenLabs) et tes B-roll / gameplays."}
          </p>
        ) : (
          <div className="space-y-2">
            {clips.map((c) => {
              const ignored = faceless && isCaptureKind(c.kind);
              return (
                <div
                  key={c.id}
                  className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs ${
                    ignored
                      ? "border-amber-500/25 bg-amber-500/5 opacity-70"
                      : "border-zinc-800 bg-zinc-950"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{c.label}</span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {c.kind}
                      </span>
                      {ignored ? (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          Ignoré (mode Faceless)
                        </span>
                      ) : c.proxy_path ? (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          Proxy 540p prêt
                        </span>
                      ) : (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          HD seul
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[10px] text-zinc-500">
                      {c.original_path}
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemoveClip(c.id)}
                    className="ml-2 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Rendu GPU Distant — 1 SEUL CLIC */}
      <div className="space-y-4 rounded-2xl border border-emerald-500/30 bg-zinc-900/80 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Zap className="h-4 w-4 text-emerald-400" />
              Rendu GPU Distant — 1 SEUL CLIC
            </h2>
            <p className="text-[11px] text-zinc-400">
              Prépare FFmpeg (-14 LUFS + proxys), exporte <code className="text-violet-300">timeline.json</code>,
              crée <code className="text-cyan-300">render_bundle.zip</code> et lance le rendu
              (notebook Colab déjà hébergé — zéro création manuelle).
            </p>
          </div>
          <div className="flex gap-1.5">
            {[
              { id: "colab" as RenderMode, label: "Google Colab", icon: Cloud },
              { id: "friend_gpu" as RenderMode, label: "GPU du pote", icon: Server },
              { id: "aws_lambda" as RenderMode, label: "AWS Lambda", icon: Cpu },
            ].map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  onClick={() => setRenderMode(m.id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    renderMode === m.id
                      ? "bg-emerald-600 text-white"
                      : "border border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-[10px] font-medium text-zinc-400">
              Carte graphique préférée
            </label>
            <select
              value={preferredGpu}
              onChange={(e) => setPreferredGpu(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white"
            >
              {GPU_OPTIONS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end pb-1.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={autoFallback}
                onChange={(e) => setAutoFallback(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              Bascule auto si GPU indispo
            </label>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-medium text-zinc-400">
              Secours si indisponible
            </label>
            <select
              disabled={!autoFallback}
              value={fallbackMode}
              onChange={(e) => setFallbackMode(e.target.value as FallbackMode)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white disabled:opacity-40"
            >
              <option value="colab">Google Colab (notebook hébergé)</option>
              <option value="aws_lambda">AWS Lambda</option>
              <option value="friend_gpu">GPU du pote</option>
              <option value="local_cpu">CPU local (FFmpeg libx264)</option>
            </select>
          </div>
        </div>

        <button
          disabled={busy}
          onClick={handleOneClickRender}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 disabled:opacity-50"
        >
          {busy ? (
            <RefreshCw className="h-4 w-4 animate-spin" />
          ) : (
            <Zap className="h-4 w-4" />
          )}
          {busy ? "Pipeline 1-clic en cours…" : "Lancer le rendu GPU (1 clic)"}
        </button>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3 text-[11px] text-zinc-400">
          <div className="flex flex-wrap gap-3">
            <button
              disabled={busy}
              onClick={handlePrepFFmpeg}
              className="inline-flex items-center gap-1 hover:text-white disabled:opacity-40"
            >
              <Film className="h-3.5 w-3.5 text-cyan-400" />
              Préparer FFmpeg seul
            </button>
            <button
              disabled={busy}
              onClick={handleExportTimeline}
              className="inline-flex items-center gap-1 hover:text-white disabled:opacity-40"
            >
              <FileJson className="h-3.5 w-3.5 text-violet-400" />
              Exporter timeline.json seul
            </button>
          </div>
          {oneClickReport?.colab_url && (
            <button
              onClick={() => openUrl(oneClickReport.colab_url!)}
              className="text-emerald-300 underline hover:text-emerald-200"
            >
              Rouvrir le notebook Colab
            </button>
          )}
        </div>
      </div>

      {project.timeline_path && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-2.5 font-mono text-[11px] text-violet-300">
          Timeline exportée : {project.timeline_path}
        </div>
      )}

      {(logs.length > 0 || oneClickReport) && (
        <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-[11px]">
          <div className="flex items-center justify-between text-zinc-300">
            <span className="flex items-center gap-1.5">
              <Play className="h-3.5 w-3.5 text-emerald-400" />
              Journal d'exécution 1-clic
            </span>
            {oneClickReport && (
              <span className="text-[10px] text-emerald-300">
                Mode : {oneClickReport.mode_used} • GPU : {oneClickReport.gpu_used}
                {oneClickReport.used_fallback ? " (bascule auto)" : ""}
              </span>
            )}
          </div>
          {logs.map((l, idx) => (
            <div key={idx} className="text-zinc-400">
              {l}
            </div>
          ))}
          {oneClickReport?.bundle_zip_path && (
            <div className="text-cyan-300">Bundle : {oneClickReport.bundle_zip_path}</div>
          )}
          {oneClickReport?.stdout && (
            <pre className="whitespace-pre-wrap border-t border-zinc-800 pt-2 text-emerald-300">
              {oneClickReport.stdout}
            </pre>
          )}
          {oneClickReport?.stderr && (
            <pre className="whitespace-pre-wrap text-red-400">{oneClickReport.stderr}</pre>
          )}
        </div>
      )}
    </div>
  );
}
