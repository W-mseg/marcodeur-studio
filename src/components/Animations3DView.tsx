import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Box,
  Check,
  Code2,
  Copy,
  Plus,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
} from "lucide-react";
import type {
  Animation3DProposal,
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

export function Animations3DView({
  project,
  onRefreshProjects,
  onUsageChanged,
}: Animations3DViewProps) {
  const [claudeVersion, setClaudeVersion] = useState<string | null>(null);
  const [claudeError, setClaudeError] = useState<string | null>(null);
  const [provider, setProvider] = useState<"claude_cli" | "gemini">("claude_cli");
  const [proposals, setProposals] = useState<Animation3DProposal[]>([]);
  const [busyScene, setBusyScene] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualModal, setManualModal] = useState<{
    title: string;
    prompt: string;
    mode: "proposals" | "code";
    sceneId?: string;
    codeFormat?: "tsx" | "py";
  } | null>(null);

  useEffect(() => {
    invoke<string>("cmd_check_claude_cli")
      .then((ver) => {
        setClaudeVersion(ver);
        setClaudeError(null);
      })
      .catch((e) => {
        setClaudeVersion(null);
        setClaudeError(String(e));
        setProvider("gemini");
      });
  }, []);

  useEffect(() => {
    if (!project) {
      setProposals([]);
      return;
    }
    try {
      const parsed = JSON.parse(project.animations_3d_json || "[]");
      setProposals(Array.isArray(parsed) ? parsed : []);
    } catch {
      setProposals([]);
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

  async function persistProposals(next: Animation3DProposal[]) {
    if (!project) return;
    setProposals(next);
    await invoke("cmd_save_project_animations_3d", {
      projectId: project.id,
      animations3dJson: JSON.stringify(next, null, 2),
    });
    await onRefreshProjects();
  }

  function updateProposal(sceneId: string, patch: Partial<Animation3DProposal>) {
    const next = proposals.map((p) => (p.sceneId === sceneId ? { ...p, ...patch } : p));
    setProposals(next);
  }

  async function handleSaveProposalBlur() {
    await persistProposals(proposals);
  }

  async function handleAddManualScene() {
    const idx = proposals.length + 1;
    const next: Animation3DProposal[] = [
      ...proposals,
      {
        sceneId: `custom_${idx}`,
        sceneLabel: `Scène 3D #${idx}`,
        conceptTitle: "Nouvelle animation 3D",
        engine: "remotion-three",
        cameraMove: "Travelling avant lent + orbit 15°",
        lighting: "Rim light cyan #22d3ee + key violet #8b5cf6",
        tripoAssetIdea: "Aucun — géométrie procédurale",
        durationSec: 6,
        promptDetails: "Animation fluide synchronisée sur la narration.",
        codeFormat: "tsx",
      },
    ];
    await persistProposals(next);
  }

  async function handleDeleteProposal(sceneId: string) {
    await persistProposals(proposals.filter((p) => p.sceneId !== sceneId));
  }

  async function applyProposalsJson(raw: string) {
    const parsed = JSON.parse(stripFence(raw));
    if (!Array.isArray(parsed)) {
      throw new Error("La réponse doit être un tableau JSON.");
    }
    const normalized: Animation3DProposal[] = parsed.map((item, idx) => ({
      sceneId: item.sceneId || storyboard[idx]?.id || `s${idx + 1}`,
      sceneLabel: item.sceneLabel || storyboard[idx]?.label || `Scène ${idx + 1}`,
      conceptTitle: item.conceptTitle || "Animation 3D",
      engine:
        item.engine === "blender-python" || item.engine === "tripo-glb-showcase"
          ? item.engine
          : "remotion-three",
      cameraMove: item.cameraMove || "",
      lighting: item.lighting || "",
      tripoAssetIdea: item.tripoAssetIdea || "",
      durationSec: Number(item.durationSec) || 6,
      promptDetails: item.promptDetails || "",
      codeFormat: item.engine === "blender-python" ? "py" : "tsx",
    }));
    await persistProposals(normalized);
  }

  async function handleGenerateProposals() {
    if (!project) return;
    if (storyboard.length === 0) {
      setStatus("Le storyboard est vide : génère d'abord un script dans Atelier Script ou ajoute une scène manuellement.");
      return;
    }
    setBusyScene("__ALL__");
    setStatus(
      provider === "claude_cli"
        ? "Claude CLI réfléchit à 1 animation 3D par scène du storyboard…"
        : "Gemini réfléchit à 1 animation 3D par scène…"
    );
    try {
      const raw = await invoke<string>("cmd_generate_3d_proposals", {
        projectTitle: project.title,
        storyboardJson: project.storyboard_json,
        provider,
      });
      await applyProposalsJson(raw);
      setStatus(
        provider === "claude_cli"
          ? "Propositions 3D générées via ton abonnement Claude CLI (0 € API) !"
          : "Propositions 3D générées via Gemini API !"
      );
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur génération propositions 3D : ${e}`);
    } finally {
      setBusyScene(null);
    }
  }

  async function handleOpenManualProposals() {
    if (!project) return;
    const prompt = await invoke<string>("cmd_build_3d_proposals_prompt", {
      projectTitle: project.title,
      storyboardJson: project.storyboard_json || "[]",
    });
    setManualModal({
      title: "Propositions 3D par scène (Mode 0 €)",
      prompt,
      mode: "proposals",
    });
  }

  async function handleGenerateCode(proposal: Animation3DProposal) {
    if (!project) return;
    const format: "tsx" | "py" =
      proposal.codeFormat || (proposal.engine === "blender-python" ? "py" : "tsx");
    const sceneObj = storyboard.find((s) => s.id === proposal.sceneId) || {
      id: proposal.sceneId,
      label: proposal.sceneLabel,
    };
    setBusyScene(proposal.sceneId);
    setStatus(
      `Génération du code ${format === "py" ? "Blender (.py)" : "Remotion Three.js (.tsx)"} pour "${proposal.sceneLabel}" via ${
        provider === "claude_cli" ? "Claude CLI" : "Gemini"
      }…`
    );
    try {
      const res = await invoke<Generated3DCode>("cmd_generate_3d_code", {
        projectId: project.id,
        sceneId: proposal.sceneId,
        sceneJson: JSON.stringify(sceneObj, null, 2),
        proposalJson: JSON.stringify(proposal, null, 2),
        codeFormat: format,
        provider,
      });
      const next = proposals.map((p) =>
        p.sceneId === proposal.sceneId
          ? { ...p, codeFormat: format, generatedCode: res.code, savedPath: res.saved_path }
          : p
      );
      await persistProposals(next);
      setStatus(`Code 3D généré et sauvegardé : ${res.saved_path}`);
      if (provider === "gemini") onUsageChanged();
    } catch (e) {
      setStatus(`Erreur génération code 3D : ${e}`);
    } finally {
      setBusyScene(null);
    }
  }

  async function handleOpenManualCode(proposal: Animation3DProposal) {
    const format: "tsx" | "py" =
      proposal.codeFormat || (proposal.engine === "blender-python" ? "py" : "tsx");
    const sceneObj = storyboard.find((s) => s.id === proposal.sceneId) || {
      id: proposal.sceneId,
      label: proposal.sceneLabel,
    };
    const prompt = await invoke<string>("cmd_build_3d_code_prompt", {
      sceneJson: JSON.stringify(sceneObj, null, 2),
      proposalJson: JSON.stringify(proposal, null, 2),
      codeFormat: format,
    });
    setManualModal({
      title: `Code 3D — ${proposal.sceneLabel} (Mode 0 €)`,
      prompt,
      mode: "code",
      sceneId: proposal.sceneId,
      codeFormat: format,
    });
  }

  async function handleCopyCode(sceneId: string, code: string) {
    await navigator.clipboard.writeText(code);
    setCopiedId(sceneId);
    setTimeout(() => setCopiedId(null), 1800);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Animations 3D — par scène</h1>
          <p className="text-xs text-zinc-400">
            Propose 1 concept 3D par section du storyboard (Remotion Three.js{" "}
            <code className="text-violet-300">.tsx</code>, showcase{" "}
            <code className="text-cyan-300">.glb</code> TripoAI ou Blender{" "}
            <code className="text-amber-300">.py</code>) avec ton{" "}
            <code className="text-violet-300">animations_3d.md</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {claudeVersion ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-300">
              <Terminal className="h-3.5 w-3.5" />
              Claude CLI prêt ({claudeVersion}) — Abonnement 0 €
            </span>
          ) : (
            <span
              title={claudeError || ""}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300"
            >
              <Terminal className="h-3.5 w-3.5" />
              Claude CLI non détecté (fallback Gemini)
            </span>
          )}
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setProvider("claude_cli")}
            disabled={!claudeVersion}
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleAddManualScene}
            className="flex items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Ajouter une scène
          </button>
          <button
            onClick={handleOpenManualProposals}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Mode 0 €
          </button>
          <button
            disabled={busyScene !== null}
            onClick={handleGenerateProposals}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {busyScene === "__ALL__"
              ? "Génération en cours…"
              : `Proposer 1 animation 3D / scène (${storyboard.length})`}
          </button>
        </div>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      {proposals.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
          <Box className="mx-auto mb-3 h-7 w-7 text-zinc-600" />
          <p>
            Aucune animation 3D proposée pour ce projet. Clique sur{" "}
            <strong className="text-white">Proposer 1 animation 3D / scène</strong> pour analyser les{" "}
            <strong>{storyboard.length}</strong> scène(s) du storyboard avec{" "}
            <strong>{provider === "claude_cli" ? "Claude CLI" : "Gemini"}</strong>.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {proposals.map((p) => {
            const scene = storyboard.find((s) => s.id === p.sceneId);
            const activeFormat = p.codeFormat || (p.engine === "blender-python" ? "py" : "tsx");
            const isBusy = busyScene === p.sceneId;

            return (
              <div
                key={p.sceneId}
                className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-violet-500/20 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
                        {p.sceneLabel}
                      </span>
                      <span className="rounded-md bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                        {p.engine}
                      </span>
                      <span className="text-[11px] text-zinc-500">{p.durationSec}s</span>
                    </div>
                    {scene?.narration && (
                      <p className="text-[11px] italic text-zinc-400">« {scene.narration} »</p>
                    )}
                  </div>
                  <button
                    onClick={() => handleDeleteProposal(p.sceneId)}
                    className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                    title="Supprimer cette proposition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid gap-2.5 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Concept 3D</label>
                    <input
                      value={p.conceptTitle}
                      onChange={(e) => updateProposal(p.sceneId, { conceptTitle: e.target.value })}
                      onBlur={handleSaveProposalBlur}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-semibold text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">
                      Idée d'asset TripoAI (.glb)
                    </label>
                    <input
                      value={p.tripoAssetIdea}
                      onChange={(e) =>
                        updateProposal(p.sceneId, { tripoAssetIdea: e.target.value })
                      }
                      onBlur={handleSaveProposalBlur}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-cyan-200"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Mouvement caméra</label>
                    <input
                      value={p.cameraMove}
                      onChange={(e) => updateProposal(p.sceneId, { cameraMove: e.target.value })}
                      onBlur={handleSaveProposalBlur}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Éclairage</label>
                    <input
                      value={p.lighting}
                      onChange={(e) => updateProposal(p.sceneId, { lighting: e.target.value })}
                      onBlur={handleSaveProposalBlur}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-[10px] text-zinc-400">
                      Détails techniques & animation
                    </label>
                    <textarea
                      rows={2}
                      value={p.promptDetails}
                      onChange={(e) => updateProposal(p.sceneId, { promptDetails: e.target.value })}
                      onBlur={handleSaveProposalBlur}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 text-xs text-zinc-200"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <select
                    value={activeFormat}
                    onChange={(e) => {
                      const fmt = e.target.value as "tsx" | "py";
                      const next = proposals.map((x) =>
                        x.sceneId === p.sceneId ? { ...x, codeFormat: fmt } : x
                      );
                      persistProposals(next);
                    }}
                    className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="tsx">Remotion Three.js (.tsx)</option>
                    <option value="py">Blender Python (.py)</option>
                  </select>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleOpenManualCode(p)}
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Mode 0 €
                    </button>
                    <button
                      disabled={busyScene !== null}
                      onClick={() => handleGenerateCode(p)}
                      className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      {isBusy ? "Codage 3D…" : "Générer le code 3D"}
                    </button>
                  </div>
                </div>

                {p.generatedCode && (
                  <div className="space-y-1.5 rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-emerald-300">
                        {p.savedPath ? `Sauvegardé : ${p.savedPath}` : `Code (${activeFormat})`}
                      </span>
                      <button
                        onClick={() => handleCopyCode(p.sceneId, p.generatedCode || "")}
                        className="flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 hover:bg-zinc-700"
                      >
                        {copiedId === p.sceneId ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === p.sceneId ? "Copié !" : "Copier le code"}
                      </button>
                    </div>
                    <pre className="max-h-72 overflow-auto font-mono text-[11px] leading-relaxed text-zinc-300">
                      {p.generatedCode}
                    </pre>
                  </div>
                )}
              </div>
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
              if (manualModal.mode === "proposals") {
                await applyProposalsJson(pasted);
                setStatus("Propositions 3D appliquées en Mode 0 € !");
              } else if (manualModal.sceneId) {
                const cleaned = stripFence(pasted);
                const next = proposals.map((x) =>
                  x.sceneId === manualModal.sceneId
                    ? { ...x, codeFormat: manualModal.codeFormat, generatedCode: cleaned }
                    : x
                );
                await persistProposals(next);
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
