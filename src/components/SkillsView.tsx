import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { BookOpen, FileUp, Save, Sparkles, Wand2 } from "lucide-react";
import type { AiTextResponse, IngestionLog, SkillInfo } from "../types";
import { ManualPromptModal } from "./ManualPromptModal";

interface SkillsViewProps {
  onUsageChanged: () => void;
}

export function SkillsView({ onUsageChanged }: SkillsViewProps) {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [selectedId, setSelectedId] = useState("script");
  const [draftContent, setDraftContent] = useState("");
  const [rawInput, setRawInput] = useState("");
  const [logs, setLogs] = useState<IngestionLog[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [manualPrompt, setManualPrompt] = useState<string | null>(null);

  async function loadSkills() {
    const [list, history] = await Promise.all([
      invoke<SkillInfo[]>("cmd_list_skills"),
      invoke<IngestionLog[]>("cmd_list_ingestion_logs"),
    ]);
    setSkills(list);
    setLogs(history);
    const active = list.find((s) => s.id === selectedId) || list[0];
    if (active) {
      setSelectedId(active.id);
      setDraftContent(active.content);
    }
  }

  useEffect(() => {
    loadSkills().catch((e) => setStatus(`Erreur chargement skills : ${e}`));
  }, []);

  function selectSkill(id: string) {
    setSelectedId(id);
    const found = skills.find((s) => s.id === id);
    setDraftContent(found?.content || "");
    setStatus(null);
  }

  async function handleSaveSkill() {
    try {
      await invoke("cmd_save_skill", { skillId: selectedId, content: draftContent });
      setStatus(`Skill "${selectedId}.md" sauvegardé !`);
      await loadSkills();
    } catch (e) {
      setStatus(`Erreur sauvegarde : ${e}`);
    }
  }

  async function handlePickFile() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Notes / Scripts", extensions: ["txt", "md", "srt"] }],
    });
    if (typeof path === "string") {
      try {
        const text = await readTextFile(path);
        setRawInput((prev) => (prev ? `${prev}\n\n${text}` : text));
        setStatus(`Fichier chargé : ${path}`);
      } catch (e) {
        setStatus(`Lecture fichier impossible : ${e}`);
      }
    }
  }

  async function handleIngestApi() {
    if (!rawInput.trim()) return;
    setBusy(true);
    setStatus(null);
    try {
      const resp = await invoke<AiTextResponse>("cmd_ingest_into_skill", {
        skillId: selectedId,
        rawInput,
      });
      setDraftContent(resp.text);
      setRawInput("");
      setStatus(
        `Ingestion terminée dans ${selectedId}.md (~${resp.estimated_eur.toFixed(4)} €).`
      );
      await loadSkills();
      onUsageChanged();
    } catch (e) {
      setStatus(`Erreur ingestion : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenManualIngest() {
    if (!rawInput.trim()) {
      setStatus("Colle d'abord tes notes, exemples de scripts ou préférences à ingérer.");
      return;
    }
    const prompt = await invoke<string>("cmd_build_ingestion_prompt", {
      skillId: selectedId,
      rawInput,
    });
    setManualPrompt(prompt);
  }

  async function handleApplyManualIngest(pasted: string) {
    try {
      await invoke("cmd_record_manual_ingestion", {
        skillId: selectedId,
        rawInput,
        updatedMarkdown: pasted,
      });
      setDraftContent(pasted);
      setRawInput("");
      setManualPrompt(null);
      setStatus(`Skill "${selectedId}.md" mis à jour en Mode 0 € !`);
      await loadSkills();
    } catch (e) {
      setStatus(`Erreur application ingestion : ${e}`);
    }
  }

  const currentSkill = skills.find((s) => s.id === selectedId);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-white">Ingestion & Skills marcodeur</h1>
        <p className="text-xs text-zinc-400">
          Centralise ton style personnel en Markdown. Chaque fois que tu ingères une note, un script
          ou un retour, le skill correspondant évolue et alimente automatiquement les autres onglets.
        </p>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {skills.map((s) => (
          <button
            key={s.id}
            onClick={() => selectSkill(s.id)}
            className={`rounded-xl border p-3 text-left transition ${
              selectedId === s.id
                ? "border-violet-500 bg-violet-500/15"
                : "border-zinc-800 bg-zinc-900/70 hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <BookOpen className="h-3.5 w-3.5 text-violet-400" />
              {s.label}
            </div>
            <p className="mt-1 line-clamp-2 text-[11px] text-zinc-400">{s.description}</p>
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Éditeur Markdown */}
        <div className="flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs font-semibold text-violet-300">
              {selectedId}.md — {currentSkill?.label}
            </span>
            <button
              onClick={handleSaveSkill}
              className="flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <Save className="h-3.5 w-3.5" />
              Sauvegarder
            </button>
          </div>
          <textarea
            value={draftContent}
            onChange={(e) => setDraftContent(e.target.value)}
            rows={18}
            className="w-full flex-1 rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-violet-500 focus:outline-none"
          />
        </div>

        {/* Panneau Ingestion */}
        <div className="flex flex-col space-y-4">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Ingérer de nouvelles préférences
              </h2>
              <button
                onClick={handlePickFile}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white"
              >
                <FileUp className="h-3.5 w-3.5" />
                Importer .txt / .md
              </button>
            </div>
            <p className="mb-3 text-[11px] text-zinc-400">
              Colle un extrait de script réussi, tes remarques après un montage, une règle sur les
              miniatures ou un transcript que tu aimes. L'IA fusionne les règles dans{" "}
              <code className="text-violet-300">{selectedId}.md</code>.
            </p>
            <textarea
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              rows={9}
              placeholder="Ex: J'aime quand mes hooks commencent directement par une question provocatrice de moins de 12 mots, sans dire 'Bonjour'. Pour TripoAI, toujours montrer le wireframe 3D à l'écran…"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-100 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
            />
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                onClick={handleOpenManualIngest}
                className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Ingérer (Mode 0 €)
              </button>
              <button
                disabled={busy || !rawInput.trim()}
                onClick={handleIngestApi}
                className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {busy ? "Distillation…" : "Ingérer (API Gemini)"}
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
            <h3 className="mb-2 text-xs font-semibold text-zinc-300">
              Historique d'ingestion récent
            </h3>
            {logs.length === 0 ? (
              <p className="text-[11px] text-zinc-500">Aucune ingestion enregistrée.</p>
            ) : (
              <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-violet-300">{log.target_skill}.md</span>
                      <span className="text-zinc-500">
                        {new Date(log.created_at).toLocaleDateString("fr-FR")}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-zinc-400">{log.distilled_summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {manualPrompt && (
        <ManualPromptModal
          title={`Ingérer dans ${selectedId}.md (Mode 0 €)`}
          prompt={manualPrompt}
          placeholder="Colle ici le nouveau fichier Markdown retourné par Gemini Web…"
          onClose={() => setManualPrompt(null)}
          onApply={handleApplyManualIngest}
        />
      )}
    </div>
  );
}
