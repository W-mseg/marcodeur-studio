import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Cloud,
  Cpu,
  ExternalLink,
  FileJson,
  Film,
  FolderPlus,
  Play,
  Server,
  Trash2,
} from "lucide-react";
import type { ClipEntry, PrepReport, Project, RenderResult } from "../types";

interface MontageViewProps {
  project: Project | null;
  settings: Record<string, string>;
  onSaveProject: (updated: Project) => Promise<void>;
  onRefreshProjects: () => Promise<void>;
}

type RenderMode = "colab" | "friend_gpu" | "aws_lambda";

export function MontageView({
  project,
  settings,
  onSaveProject,
  onRefreshProjects,
}: MontageViewProps) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [renderResult, setRenderResult] = useState<RenderResult | null>(null);
  const [renderMode, setRenderMode] = useState<RenderMode>(
    (settings.render_mode as RenderMode) || "colab"
  );
  const [colabPath, setColabPath] = useState<string | null>(null);

  useEffect(() => {
    if (settings.render_mode) {
      setRenderMode(settings.render_mode as RenderMode);
    }
  }, [settings.render_mode]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet.
      </div>
    );
  }

  const clips: ClipEntry[] = (() => {
    try {
      return JSON.parse(project.clips_json || "[]");
    } catch {
      return [];
    }
  })();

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
        setStatus(`Clip ajouté : ${label}`);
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
      setStatus(`timeline.json exporté pour Remotion : ${path}`);
      await onRefreshProjects();
    } catch (e) {
      setStatus(`Erreur export timeline : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateColab() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const path = await invoke<string>("cmd_generate_colab_notebook", {
        projectId: project.id,
      });
      setColabPath(path);
      setStatus(`Notebook Colab généré : ${path}`);
      await openUrl("https://colab.research.google.com/");
    } catch (e) {
      setStatus(`Erreur génération notebook Colab : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunRenderMode(mode: "friend_gpu" | "aws_lambda") {
    if (!project) return;
    setBusy(true);
    setRenderResult(null);
    setStatus(
      mode === "aws_lambda"
        ? "Lancement du rendu AWS Remotion Lambda…"
        : "Lancement sur l'outil GPU de ton pote…"
    );
    try {
      const res = await invoke<RenderResult>("cmd_run_remote_render_mode", {
        projectId: project.id,
        mode,
      });
      setRenderResult(res);
      setStatus(`Rendu terminé (code ${res.exit_code}).`);
    } catch (e) {
      setStatus(`Erreur rendu distant : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-white">Montage — FFmpeg, Remotion & GPU Distant</h1>
        <p className="text-xs text-zinc-400">
          Crée des proxys 540p ultra-légers en local, exporte{" "}
          <code className="text-violet-300">timeline.json</code> vers Remotion, puis envoie le rendu
          vers <strong>Google Colab</strong>, <strong>le GPU de ton pote</strong> ou{" "}
          <strong>AWS Lambda</strong>.
        </p>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Film className="h-4 w-4 text-violet-400" />
            Captures & B-roll du projet ({clips.length})
          </h2>
          <div className="flex flex-wrap gap-2">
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
            Ajoute tes 2–3 courtes captures d'écran de démo (TripoAI, ElevenLabs, gameplay).
          </p>
        ) : (
          <div className="space-y-2">
            {clips.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-white">{c.label}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                      {c.kind}
                    </span>
                    {c.proxy_path ? (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        Proxy 540p prêt
                      </span>
                    ) : (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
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
            ))}
          </div>
        )}
      </div>

      {/* Prépa locale */}
      <div className="grid gap-3 md:grid-cols-2">
        <button
          disabled={busy}
          onClick={handlePrepFFmpeg}
          className="flex flex-col items-start gap-1.5 rounded-2xl border border-zinc-800 bg-zinc-900 p-4 text-left transition hover:border-cyan-500/60 disabled:opacity-50"
        >
          <Film className="h-5 w-5 text-cyan-400" />
          <span className="text-sm font-semibold text-white">1. Préparer avec FFmpeg</span>
          <span className="text-[11px] text-zinc-400">
            Normalise la voix off (-14 LUFS) et génère des proxys 540p légers en local.
          </span>
        </button>

        <button
          disabled={busy}
          onClick={handleExportTimeline}
          className="flex flex-col items-start gap-1.5 rounded-2xl border border-zinc-800 bg-zinc-900 p-4 text-left transition hover:border-violet-500/60 disabled:opacity-50"
        >
          <FileJson className="h-5 w-5 text-violet-400" />
          <span className="text-sm font-semibold text-white">2. Exporter timeline.json</span>
          <span className="text-[11px] text-zinc-400">
            Assemble words.json, clips, affiliations et marqueurs Shorts 9:16 pour Remotion.
          </span>
        </button>
      </div>

      {/* 3. Rendu GPU Distant (3 modes) */}
      <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Cpu className="h-4 w-4 text-emerald-400" />
            3. Rendu GPU Distant
          </h2>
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

        {renderMode === "colab" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-white">Mode Google Colab (GPU T4)</div>
              <p className="text-[11px] text-zinc-400">
                Génère un notebook <code className="text-emerald-300">render_marcodeur_colab.ipynb</code>{" "}
                pré-configuré (Node 22, FFmpeg NVENC, Remotion) puis ouvre Colab dans ton navigateur.
              </p>
              {colabPath && (
                <div className="font-mono text-[10px] text-emerald-300">{colabPath}</div>
              )}
            </div>
            <button
              disabled={busy}
              onClick={handleGenerateColab}
              className="flex shrink-0 items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Générer Notebook & Ouvrir Colab
            </button>
          </div>
        )}

        {renderMode === "friend_gpu" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-semibold text-white">Mode Outil GPU du pote</div>
              <p className="text-[11px] text-zinc-400">
                Exécute silencieusement ton script/exe configuré dans Réglages.
              </p>
              <div className="truncate font-mono text-[10px] text-cyan-300">
                {settings.remote_render_cmd || "(Non configuré dans Réglages)"}
              </div>
            </div>
            <button
              disabled={busy}
              onClick={() => handleRunRenderMode("friend_gpu")}
              className="flex shrink-0 items-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Lancer sur le GPU du pote
            </button>
          </div>
        )}

        {renderMode === "aws_lambda" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-white">Mode AWS Remotion Lambda</div>
              <p className="text-[11px] text-zinc-400">
                Région : <code className="text-amber-300">{settings.aws_region || "eu-west-3"}</code>{" "}
                • Composition :{" "}
                <code className="text-amber-300">{settings.aws_composition || "Main"}</code>
              </p>
              <div className="truncate font-mono text-[10px] text-zinc-400">
                Serve URL : {settings.aws_serve_url || "(À renseigner dans Réglages)"}
              </div>
            </div>
            <button
              disabled={busy}
              onClick={() => handleRunRenderMode("aws_lambda")}
              className="flex shrink-0 items-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              <Cloud className="h-3.5 w-3.5" />
              Lancer rendu AWS Lambda
            </button>
          </div>
        )}
      </div>

      {project.timeline_path && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-2.5 font-mono text-[11px] text-violet-300">
          Timeline exportée : {project.timeline_path}
        </div>
      )}

      {(logs.length > 0 || renderResult) && (
        <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-[11px]">
          <div className="flex items-center gap-1.5 text-zinc-300">
            <Play className="h-3.5 w-3.5 text-emerald-400" />
            Journal d'exécution
          </div>
          {logs.map((l, idx) => (
            <div key={idx} className="text-zinc-400">
              {l}
            </div>
          ))}
          {renderResult && (
            <div className="space-y-1 border-t border-zinc-800 pt-2">
              <div className="text-cyan-300">$ {renderResult.command}</div>
              {renderResult.stdout && (
                <pre className="whitespace-pre-wrap text-emerald-300">{renderResult.stdout}</pre>
              )}
              {renderResult.stderr && (
                <pre className="whitespace-pre-wrap text-red-400">{renderResult.stderr}</pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
