import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Box,
  Check,
  Code2,
  Copy,
  Layers,
  LogIn,
  Plus,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
} from "lucide-react";
import type {
  Animation3DProposal,
  ClaudeCliStatus,
  Generated3DCode,
  Project,
  StoryboardScene,
} from "../types";
import { ManualPromptModal } from "./ManualPromptModal";

interface Animations3DViewProps {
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

function normalizeBeats(raw: unknown[], fallbackScene?: StoryboardScene): Animation3DProposal[] {
  return raw.map((entry, idx) => {
    const item = (entry || {}) as Record<string, unknown>;
    const sceneId = String(item.sceneId || fallbackScene?.id || `s${idx + 1}`);
    const beatIndex = Number(item.beatIndex) || idx + 1;
    const beatId = String(item.beatId || `${sceneId}_b${beatIndex}_${idx}`);
    const engine =
      item.engine === "blender-python" || item.engine === "tripo-glb-showcase"
        ? item.engine
        : "remotion-three";
    return {
      beatId,
      sceneId,
      sceneLabel: String(item.sceneLabel || fallbackScene?.label || `Section ${idx + 1}`),
      beatIndex,
      spokenExcerpt: String(item.spokenExcerpt || ""),
      conceptTitle: String(item.conceptTitle || "Micro-animation 3D"),
      engine,
      cameraMove: String(item.cameraMove || ""),
      lighting: String(item.lighting || ""),
      tripoAssetIdea: String(item.tripoAssetIdea || ""),
      durationSec: Number(item.durationSec) || 5,
      transition: String(item.transition || "Zoom cut léger"),
      promptDetails: String(item.promptDetails || ""),
      codeFormat: engine === "blender-python" ? "py" : "tsx",
    };
  });
}

export function Animations3DView({
  project,
  onRefreshProjects,
  onUsageChanged,
}: Animations3DViewProps) {
  const [cliStatus, setCliStatus] = useState<ClaudeCliStatus | null>(null);
  const [cliError, setCliError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [provider, setProvider] = useState<"claude_cli" | "gemini">("claude_cli");
  const [beats, setBeats] = useState<Animation3DProposal[]>([]);
  const [seriesOutputs, setSeriesOutputs] = useState<Record<string, Generated3DCode>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualModal, setManualModal] = useState<{
    title: string;
    prompt: string;
    mode: "all_proposals" | "section_proposals" | "beat_code" | "section_series";
    sceneId?: string;
    beatId?: string;
    codeFormat?: "tsx" | "py";
  } | null>(null);

  async function refreshCliStatus() {
    try {
      const st = await invoke<ClaudeCliStatus>("cmd_check_claude_cli");
      setCliStatus(st);
      setCliError(null);
      if (!st.logged_in) {
        setProvider("gemini");
      } else {
        setProvider("claude_cli");
      }
    } catch (e) {
      setCliStatus(null);
      setCliError(String(e));
      setProvider("gemini");
    }
  }

  useEffect(() => {
    refreshCliStatus();
  }, []);

  useEffect(() => {
    if (!project) {
      setBeats([]);
      return;
    }
    try {
      const parsed = JSON.parse(project.animations_3d_json || "[]");
      setBeats(Array.isArray(parsed) ? normalizeBeats(parsed) : []);
    } catch {
      setBeats([]);
    }
  }, [project?.id, project?.animations_3d_json]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet (et idéalement génère son storyboard dans l'Atelier Script).
      </div>
    );
  }

  const storyboard: StoryboardScene[] = (() => {
    try {
      const arr = JSON.parse(project.storyboard_json || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  })();

  async function handleClaudeLogin() {
    setLoggingIn(true);
    setStatus("Ouverture du navigateur pour renouveler ta session Claude CLI…");
    try {
      const st = await invoke<ClaudeCliStatus>("cmd_claude_login");
      setCliStatus(st);
      if (st.logged_in) {
        setProvider("claude_cli");
        setStatus(`Claude CLI reconnecté (${st.version}) — Abonnement 0 € actif !`);
      } else {
        setStatus("Connexion terminée, mais session non détectée. Vérifie ton navigateur.");
      }
    } catch (e) {
      setStatus(`Erreur reconnexion Claude CLI : ${e}`);
    } finally {
      setLoggingIn(false);
    }
  }

  async function persistBeats(next: Animation3DProposal[]) {
    if (!project) return;
    setBeats(next);
    await invoke("cmd_save_project_animations_3d", {
      projectId: project.id,
      animations3dJson: JSON.stringify(next, null, 2),
    });
    await onRefreshProjects();
  }

  function updateBeat(beatId: string, patch: Partial<Animation3DProposal>) {
    setBeats((prev) => prev.map((b) => (b.beatId === beatId ? { ...b, ...patch } : b)));
  }

  async function handleAddBeat(sceneId: string, sceneLabel: string) {
    const existing = beats.filter((b) => b.sceneId === sceneId);
    const nextIdx = existing.length + 1;
    const newBeat: Animation3DProposal = {
      beatId: `${sceneId}_b${Date.now()}`,
      sceneId,
      sceneLabel,
      beatIndex: nextIdx,
      spokenExcerpt: "",
      conceptTitle: `Plan 3D #${nextIdx}`,
      engine: "remotion-three",
      cameraMove: "Travelling avant lent + orbit 15°",
      lighting: "Rim light cyan #22d3ee + key violet #8b5cf6",
      tripoAssetIdea: "Aucun — géométrie procédurale",
      durationSec: 5,
      transition: "Zoom cut léger",
      promptDetails: "Micro-animation rythmée sur la narration.",
      codeFormat: "tsx",
    };
    await persistBeats([...beats, newBeat]);
  }

  async function handleDeleteBeat(beatId: string) {
    await persistBeats(beats.filter((b) => b.beatId !== beatId));
  }

  async function handleGenerateAllBeats() {
    if (!project) return;
    if (storyboard.length === 0) {
      setStatus("Le storyboard est vide : génère d'abord un script dans Atelier Script.");
      return;
    }
    setBusyKey("__ALL__");
    setStatus(
      `Découpage de ${storyboard.length} section(s) en micro-plans 3D (4–8s / argument) via ${
        provider === "claude_cli" ? "Claude CLI" : "Gemini"
      }…`
    );
    try {
      const raw = await invoke<string>("cmd_generate_3d_proposals", {
        projectTitle: project.title,
        fullScript: project.script || "",
        storyboardJson: project.storyboard_json,
        targetSceneJson: null,
        provider,
      });
      const parsed = JSON.parse(stripFence(raw));
      if (!Array.isArray(parsed)) throw new Error("La réponse doit être un tableau JSON.");
      await persistBeats(normalizeBeats(parsed));
      setStatus(
        `${parsed.length} micro-plans 3D générés (4–8s par argument) via ${
          provider === "claude_cli" ? "Claude CLI (0 € API)" : "Gemini API"
        } !`
      );
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur découpage 3D : ${e}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleGenerateSectionBeats(scene: StoryboardScene) {
    if (!project) return;
    setBusyKey(`sec_${scene.id}`);
    setStatus(
      `Découpage de la section "${scene.label}" en micro-plans 3D (4–8s / argument) via ${
        provider === "claude_cli" ? "Claude CLI" : "Gemini"
      }…`
    );
    try {
      const raw = await invoke<string>("cmd_generate_3d_proposals", {
        projectTitle: project.title,
        fullScript: project.script || "",
        storyboardJson: project.storyboard_json,
        targetSceneJson: JSON.stringify(scene, null, 2),
        provider,
      });
      const parsed = JSON.parse(stripFence(raw));
      if (!Array.isArray(parsed)) throw new Error("La réponse doit être un tableau JSON.");
      const sectionBeats = normalizeBeats(parsed, scene);
      const others = beats.filter((b) => b.sceneId !== scene.id);
      await persistBeats([...others, ...sectionBeats]);
      setStatus(`${sectionBeats.length} micro-plan(s) généré(s) pour "${scene.label}" !`);
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur section "${scene.label}" : ${e}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleGenerateBeatCode(beat: Animation3DProposal) {
    if (!project) return;
    const format: "tsx" | "py" =
      beat.codeFormat || (beat.engine === "blender-python" ? "py" : "tsx");
    const sceneObj = storyboard.find((s) => s.id === beat.sceneId) || {
      id: beat.sceneId,
      label: beat.sceneLabel,
    };
    setBusyKey(beat.beatId);
    setStatus(`Génération du code ${format === "py" ? ".py" : ".tsx"} pour "${beat.conceptTitle}"…`);
    try {
      const res = await invoke<Generated3DCode>("cmd_generate_3d_code", {
        projectId: project.id,
        sceneId: beat.beatId,
        sceneJson: JSON.stringify(sceneObj, null, 2),
        proposalJson: JSON.stringify(beat, null, 2),
        codeFormat: format,
        provider,
      });
      const next = beats.map((b) =>
        b.beatId === beat.beatId
          ? { ...b, codeFormat: format, generatedCode: res.code, savedPath: res.saved_path }
          : b
      );
      await persistBeats(next);
      setStatus(`Code sauvegardé : ${res.saved_path}`);
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur code 3D : ${e}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleGenerateSectionSeries(scene: StoryboardScene, sectionBeats: Animation3DProposal[]) {
    if (!project || sectionBeats.length === 0) return;
    setBusyKey(`series_${scene.id}`);
    setStatus(
      `Génération du composant Remotion <Series> pour "${scene.label}" (${sectionBeats.length} plans)…`
    );
    try {
      const res = await invoke<Generated3DCode>("cmd_generate_3d_section_series_code", {
        projectId: project.id,
        sceneId: scene.id,
        sceneJson: JSON.stringify(scene, null, 2),
        beatsJson: JSON.stringify(sectionBeats, null, 2),
        provider,
      });
      setSeriesOutputs((prev) => ({ ...prev, [scene.id]: res }));
      setStatus(`<Series> Remotion sauvegardé : ${res.saved_path}`);
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur <Series> "${scene.label}" : ${e}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleOpenManualProposals(scene?: StoryboardScene) {
    if (!project) return;
    const prompt = await invoke<string>("cmd_build_3d_proposals_prompt", {
      projectTitle: project.title,
      fullScript: project.script || "",
      storyboardJson: project.storyboard_json || "[]",
      targetSceneJson: scene ? JSON.stringify(scene, null, 2) : null,
    });
    setManualModal({
      title: scene ? `Découper "${scene.label}" (Mode 0 €)` : "Tout découper en plans 3D (Mode 0 €)",
      prompt,
      mode: scene ? "section_proposals" : "all_proposals",
      sceneId: scene?.id,
    });
  }

  async function handleOpenManualBeatCode(beat: Animation3DProposal) {
    const format: "tsx" | "py" =
      beat.codeFormat || (beat.engine === "blender-python" ? "py" : "tsx");
    const sceneObj = storyboard.find((s) => s.id === beat.sceneId) || {
      id: beat.sceneId,
      label: beat.sceneLabel,
    };
    const prompt = await invoke<string>("cmd_build_3d_code_prompt", {
      sceneJson: JSON.stringify(sceneObj, null, 2),
      proposalJson: JSON.stringify(beat, null, 2),
      codeFormat: format,
    });
    setManualModal({
      title: `Code 3D — ${beat.conceptTitle} (Mode 0 €)`,
      prompt,
      mode: "beat_code",
      beatId: beat.beatId,
      codeFormat: format,
    });
  }

  async function handleCopy(id: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  const isAuthError =
    status && (status.includes("Failed to authenticate") || status.includes("OAuth session expired"));

  const sectionIds = new Set(storyboard.map((s) => s.id));
  const orphanBeats = beats.filter((b) => !sectionIds.has(b.sceneId));

  const sectionsToRender: Array<{ scene: StoryboardScene; items: Animation3DProposal[] }> = [
    ...storyboard.map((scene) => ({
      scene,
      items: beats.filter((b) => b.sceneId === scene.id),
    })),
    ...(orphanBeats.length > 0
      ? [
          {
            scene: {
              id: "custom",
              label: "Plans personnalisés / hors storyboard",
              visualType: "CUSTOM",
              narration: "",
            } as StoryboardScene,
            items: orphanBeats,
          },
        ]
      : []),
  ];

  const totalSec = beats.reduce((acc, b) => acc + (b.durationSec || 0), 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">
            Animations 3D — par argument & morceau de phrase
          </h1>
          <p className="text-xs text-zinc-400">
            Découpe chaque section du storyboard en micro-plans rythmés de{" "}
            <strong className="text-zinc-200">4 à 8 secondes</strong> (1 animation par argument clé)
            et génère chaque plan ou toute la section en{" "}
            <code className="text-violet-300">&lt;Series&gt;</code> Remotion.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {cliStatus?.installed && cliStatus.logged_in ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-300">
              <Terminal className="h-3.5 w-3.5" />
              Claude CLI connecté ({cliStatus.version}) — 0 € API
            </span>
          ) : cliStatus?.installed ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-3 py-1.5 text-[11px] font-medium text-amber-300">
                <Terminal className="h-3.5 w-3.5" />
                Session Claude expirée
              </span>
              <button
                disabled={loggingIn}
                onClick={handleClaudeLogin}
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5" />
                {loggingIn ? "Connexion…" : "Reconnecter Claude CLI"}
              </button>
            </div>
          ) : (
            <span
              title={cliError || ""}
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-400"
            >
              <Terminal className="h-3.5 w-3.5" />
              Claude CLI absent (Gemini actif)
            </span>
          )}
          <button
            onClick={refreshCliStatus}
            title="Vérifier le statut Claude CLI"
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setProvider("claude_cli")}
            disabled={!cliStatus?.logged_in}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              provider === "claude_cli"
                ? "bg-emerald-600 text-white"
                : "border border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-white disabled:opacity-40"
            }`}
          >
            Claude CLI (Abonnement)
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
          <span className="ml-2 text-[11px] text-zinc-500">
            Total : <strong className="text-zinc-200">{beats.length} plans</strong> •{" "}
            <strong className="text-zinc-200">{totalSec}s</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleAddBeat(storyboard[0]?.id || "custom", storyboard[0]?.label || "Scène custom")}
            className="flex items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Ajouter un plan
          </button>
          <button
            onClick={() => handleOpenManualProposals()}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Mode 0 €
          </button>
          <button
            disabled={busyKey !== null}
            onClick={handleGenerateAllBeats}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {busyKey === "__ALL__"
              ? "Découpage en cours…"
              : `Tout découper (${storyboard.length} sections)`}
          </button>
        </div>
      </div>

      {status && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          <span>{status}</span>
          {isAuthError && (
            <button
              disabled={loggingIn}
              onClick={handleClaudeLogin}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-amber-400"
            >
              <LogIn className="h-3 w-3" />
              Reconnecter Claude CLI
            </button>
          )}
        </div>
      )}

      {sectionsToRender.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
          <Box className="mx-auto mb-3 h-7 w-7 text-zinc-600" />
          <p>
            Aucune section de storyboard pour ce projet. Génère d'abord un script dans l'
            <strong>Atelier Script</strong> ou clique sur <strong>Ajouter un plan</strong>.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {sectionsToRender.map(({ scene, items }) => {
            const secDuration = items.reduce((a, b) => a + (b.durationSec || 0), 0);
            const seriesRes = seriesOutputs[scene.id];
            return (
              <section
                key={scene.id}
                className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800/80 pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-violet-500/20 px-2.5 py-0.5 text-xs font-semibold text-violet-200">
                        {scene.label}
                      </span>
                      <span className="rounded-md bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                        {scene.visualType}
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        {items.length} plan(s) • {secDuration}s
                      </span>
                    </div>
                    {scene.narration && (
                      <p className="max-w-3xl text-[11px] italic text-zinc-400">
                        « {scene.narration} »
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => handleAddBeat(scene.id, scene.label)}
                      className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-[11px] text-white hover:bg-zinc-700"
                    >
                      <Plus className="h-3 w-3" />
                      + Plan
                    </button>
                    {scene.id !== "custom" && (
                      <>
                        <button
                          onClick={() => handleOpenManualProposals(scene)}
                          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                        >
                          0 €
                        </button>
                        <button
                          disabled={busyKey !== null}
                          onClick={() => handleGenerateSectionBeats(scene)}
                          className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                        >
                          <Wand2 className="h-3 w-3" />
                          {busyKey === `sec_${scene.id}`
                            ? "Découpage…"
                            : "Découper cette section (4–8s)"}
                        </button>
                      </>
                    )}
                    {items.length > 0 && (
                      <button
                        disabled={busyKey !== null}
                        onClick={() => handleGenerateSectionSeries(scene, items)}
                        className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                      >
                        <Layers className="h-3 w-3" />
                        {busyKey === `series_${scene.id}`
                          ? "Codage…"
                          : "Générer <Series> Remotion"}
                      </button>
                    )}
                  </div>
                </div>

                {seriesRes && (
                  <div className="space-y-1.5 rounded-xl border border-cyan-500/30 bg-zinc-950 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-cyan-300">
                        Section complète &lt;Series&gt; : {seriesRes.saved_path}
                      </span>
                      <button
                        onClick={() => handleCopy(`series_${scene.id}`, seriesRes.code)}
                        className="flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 hover:bg-zinc-700"
                      >
                        {copiedId === `series_${scene.id}` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Copier
                      </button>
                    </div>
                    <pre className="max-h-60 overflow-auto font-mono text-[11px] text-zinc-300">
                      {seriesRes.code}
                    </pre>
                  </div>
                )}

                {items.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-zinc-800 p-4 text-center text-[11px] text-zinc-500">
                    Aucun plan 3D encore pour cette section. Clique sur{" "}
                    <strong className="text-zinc-300">Découper cette section (4–8s)</strong>.
                  </p>
                ) : (
                  <div className="grid gap-3">
                    {items.map((beat, idx) => {
                      const activeFormat =
                        beat.codeFormat || (beat.engine === "blender-python" ? "py" : "tsx");
                      return (
                        <div
                          key={beat.beatId}
                          className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                                Plan {idx + 1}
                              </span>
                              <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                                {beat.engine}
                              </span>
                              <label className="flex items-center gap-1 text-[10px] text-zinc-400">
                                Durée
                                <input
                                  type="number"
                                  min={2}
                                  max={20}
                                  value={beat.durationSec}
                                  onChange={(e) =>
                                    updateBeat(beat.beatId, {
                                      durationSec: Math.max(2, Number(e.target.value) || 5),
                                    })
                                  }
                                  onBlur={() => persistBeats(beats)}
                                  className="w-12 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-center font-mono text-[10px] text-white"
                                />
                                s
                              </label>
                              {beat.transition && (
                                <span className="text-[10px] text-amber-300">
                                  → {beat.transition}
                                </span>
                              )}
                            </div>
                            <button
                              onClick={() => handleDeleteBeat(beat.beatId)}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                              title="Supprimer ce plan"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div>
                            <label className="mb-1 block text-[10px] font-medium text-emerald-300">
                              Morceau de phrase / argument illustré
                            </label>
                            <input
                              value={beat.spokenExcerpt}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { spokenExcerpt: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Ex: « En 30 secondes, TripoAI génère le mesh et sa texture… »"
                              className="w-full rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-1.5 text-xs italic text-emerald-100 placeholder-zinc-600"
                            />
                          </div>

                          <div className="grid gap-2 md:grid-cols-2">
                            <input
                              value={beat.conceptTitle}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { conceptTitle: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Titre du concept 3D"
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-semibold text-white"
                            />
                            <input
                              value={beat.tripoAssetIdea}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { tripoAssetIdea: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Idée d'asset TripoAI (.glb)"
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-cyan-200"
                            />
                            <input
                              value={beat.cameraMove}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { cameraMove: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Mouvement caméra"
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200"
                            />
                            <input
                              value={beat.lighting}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { lighting: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Éclairage"
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200"
                            />
                            <textarea
                              rows={2}
                              value={beat.promptDetails}
                              onChange={(e) =>
                                updateBeat(beat.beatId, { promptDetails: e.target.value })
                              }
                              onBlur={() => persistBeats(beats)}
                              placeholder="Détails techniques de ce plan"
                              className="rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-xs text-zinc-200 md:col-span-2"
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <select
                              value={activeFormat}
                              onChange={(e) => {
                                const fmt = e.target.value as "tsx" | "py";
                                const next = beats.map((x) =>
                                  x.beatId === beat.beatId ? { ...x, codeFormat: fmt } : x
                                );
                                persistBeats(next);
                              }}
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-white"
                            >
                              <option value="tsx">Remotion Three.js (.tsx)</option>
                              <option value="py">Blender Python (.py)</option>
                            </select>

                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => handleOpenManualBeatCode(beat)}
                                className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                              >
                                0 €
                              </button>
                              <button
                                disabled={busyKey !== null}
                                onClick={() => handleGenerateBeatCode(beat)}
                                className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                              >
                                <Code2 className="h-3 w-3" />
                                {busyKey === beat.beatId ? "Codage…" : "Générer ce plan"}
                              </button>
                            </div>
                          </div>

                          {beat.generatedCode && (
                            <div className="space-y-1 rounded-lg border border-zinc-800 bg-zinc-900 p-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-mono text-[10px] text-emerald-300">
                                  {beat.savedPath || `Code (${activeFormat})`}
                                </span>
                                <button
                                  onClick={() => handleCopy(beat.beatId, beat.generatedCode || "")}
                                  className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-700"
                                >
                                  {copiedId === beat.beatId ? (
                                    <Check className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  Copier
                                </button>
                              </div>
                              <pre className="max-h-56 overflow-auto font-mono text-[11px] text-zinc-300">
                                {beat.generatedCode}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {manualModal && (
        <ManualPromptModal
          title={manualModal.title}
          prompt={manualModal.prompt}
          onClose={() => setManualModal(null)}
          onApply={async (pasted) => {
            try {
              if (manualModal.mode === "all_proposals") {
                const parsed = JSON.parse(stripFence(pasted));
                if (!Array.isArray(parsed)) throw new Error("Tableau JSON attendu.");
                await persistBeats(normalizeBeats(parsed));
                setStatus("Tous les plans 3D appliqués en Mode 0 € !");
              } else if (manualModal.mode === "section_proposals" && manualModal.sceneId) {
                const scene = storyboard.find((s) => s.id === manualModal.sceneId);
                const parsed = JSON.parse(stripFence(pasted));
                if (!Array.isArray(parsed)) throw new Error("Tableau JSON attendu.");
                const sectionBeats = normalizeBeats(parsed, scene);
                const others = beats.filter((b) => b.sceneId !== manualModal.sceneId);
                await persistBeats([...others, ...sectionBeats]);
                setStatus(`Plans 3D appliqués pour "${scene?.label || manualModal.sceneId}" !`);
              } else if (manualModal.mode === "beat_code" && manualModal.beatId) {
                const cleaned = stripFence(pasted);
                const next = beats.map((x) =>
                  x.beatId === manualModal.beatId
                    ? { ...x, codeFormat: manualModal.codeFormat, generatedCode: cleaned }
                    : x
                );
                await persistBeats(next);
                setStatus("Code 3D appliqué en Mode 0 € !");
              }
              setManualModal(null);
            } catch (e) {
              setStatus(`Erreur réponse collée : ${e}`);
            }
          }}
        />
      )}
    </div>
  );
}
