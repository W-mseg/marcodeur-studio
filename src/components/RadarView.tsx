import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ExternalLink,
  Flame,
  Plus,
  RefreshCw,
  Rss,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { FetchReport, NewsItem, Source } from "../types";
import { ManualPromptModal } from "./ManualPromptModal";

interface RadarViewProps {
  onCreateProjectFromNews: (title: string, topic: string) => Promise<void>;
  onUsageChanged: () => void;
}

export function RadarView({ onCreateProjectFromNews, onUsageChanged }: RadarViewProps) {
  const [news, setNews] = useState<NewsItem[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [loading, setLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [filterCat, setFilterCat] = useState<string>("tous");
  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newSourceKind, setNewSourceKind] = useState("rss");
  const [manualPrompt, setManualPrompt] = useState<string | null>(null);

  async function loadAll() {
    const [n, s] = await Promise.all([
      invoke<NewsItem[]>("cmd_list_news", { limit: 60 }),
      invoke<Source[]>("cmd_list_sources"),
    ]);
    setNews(n);
    setSources(s);
  }

  useEffect(() => {
    loadAll().catch((e) => setStatus(`Erreur chargement : ${e}`));
  }, []);

  async function handleFetch() {
    setLoading(true);
    setStatus(null);
    try {
      const report = await invoke<FetchReport>("cmd_fetch_news");
      let msg = `${report.new_items} nouvelles actus récupérées (${report.sources_checked} sources vérifiées).`;
      if (report.errors.length > 0) {
        msg += ` Erreurs : ${report.errors.join(" | ")}`;
      }
      setStatus(msg);
      await loadAll();
    } catch (e) {
      setStatus(`Erreur fetch : ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function handleAnalyzeApi() {
    setAnalyzing(true);
    setStatus(null);
    try {
      const count = await invoke<number>("cmd_analyze_news", { limit: 12 });
      setStatus(`${count} actus analysées et scorées avec ton Skill Veille.`);
      await loadAll();
      onUsageChanged();
    } catch (e) {
      setStatus(`Erreur analyse : ${e}`);
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleOpenManualAnalyze() {
    try {
      const prompt = await invoke<string>("cmd_build_news_analysis_prompt", { limit: 12 });
      setManualPrompt(prompt);
    } catch (e) {
      setStatus(`Erreur génération prompt : ${e}`);
    }
  }

  async function handleApplyManualAnalyze(pasted: string) {
    try {
      const count = await invoke<number>("cmd_apply_news_analysis", { rawJson: pasted });
      setManualPrompt(null);
      setStatus(`${count} actus scorées en Mode 0 € !`);
      await loadAll();
    } catch (e) {
      setStatus(`Erreur JSON collé : ${e}`);
    }
  }

  async function handleAddSource() {
    if (!newSourceName.trim() || !newSourceUrl.trim()) return;
    try {
      await invoke("cmd_add_source", {
        name: newSourceName,
        url: newSourceUrl,
        kind: newSourceKind,
      });
      setNewSourceName("");
      setNewSourceUrl("");
      await loadAll();
    } catch (e) {
      setStatus(`Erreur ajout source : ${e}`);
    }
  }

  async function handleDeleteSource(id: string) {
    await invoke("cmd_delete_source", { id });
    await loadAll();
  }

  const filteredNews =
    filterCat === "tous"
      ? news
      : news.filter((item) => (item.ai_category || "Non analysé") === filterCat);

  const badgeColor = (score: number | null) => {
    if (score === null) return "bg-zinc-800 text-zinc-400";
    if (score >= 80) return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    if (score >= 55) return "bg-amber-500/20 text-amber-300 border border-amber-500/30";
    return "bg-zinc-800 text-zinc-400";
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Radar Veille — IA x Jeu Vidéo</h1>
          <p className="text-xs text-zinc-400">
            Récupère RSS & Reddit, note chaque sujet selon ton Skill Veille et crée un projet en 1 clic.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowSources(!showSources)}
            className="flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
          >
            <Rss className="h-3.5 w-3.5" />
            Sources ({sources.length})
          </button>
          <button
            onClick={handleFetch}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-xl bg-zinc-800 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "Récupération…" : "Actualiser les flux"}
          </button>
          <button
            onClick={handleOpenManualAnalyze}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Analyser (Mode 0 €)
          </button>
          <button
            onClick={handleAnalyzeApi}
            disabled={analyzing}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {analyzing ? "Analyse…" : "Analyser (API Gemini)"}
          </button>
        </div>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/90 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      {showSources && (
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex flex-wrap gap-2">
            <input
              value={newSourceName}
              onChange={(e) => setNewSourceName(e.target.value)}
              placeholder="Nom (ex: Blog TripoAI)"
              className="flex-1 min-w-[160px] rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
            <input
              value={newSourceUrl}
              onChange={(e) => setNewSourceUrl(e.target.value)}
              placeholder="URL RSS ou Reddit .json"
              className="flex-[2] min-w-[240px] rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
            <select
              value={newSourceKind}
              onChange={(e) => setNewSourceKind(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-white"
            >
              <option value="rss">RSS / Atom</option>
              <option value="reddit">Reddit JSON</option>
            </select>
            <button
              onClick={handleAddSource}
              className="flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Ajouter
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {sources.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-200">{s.name}</div>
                  <div className="truncate text-[11px] text-zinc-500">{s.url}</div>
                </div>
                <button
                  onClick={() => handleDeleteSource(s.id)}
                  className="ml-2 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {["tous", "Tuto affiliable", "News chaude", "Polémique", "Outil à tester", "Non analysé"].map(
          (cat) => (
            <button
              key={cat}
              onClick={() => setFilterCat(cat)}
              className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                filterCat === cat
                  ? "bg-violet-600 text-white"
                  : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              {cat}
            </button>
          )
        )}
      </div>

      {filteredNews.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center">
          <p className="text-sm text-zinc-400">
            Aucune actualité pour le moment. Clique sur{" "}
            <span className="font-semibold text-white">Actualiser les flux</span> pour remplir ton radar.
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {filteredNews.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-zinc-800/90 bg-zinc-900/70 p-4 transition hover:border-zinc-700"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-zinc-300">
                      {item.source_name}
                    </span>
                    {item.ai_category && (
                      <span className="rounded-md bg-violet-500/20 px-2 py-0.5 font-medium text-violet-300">
                        {item.ai_category}
                      </span>
                    )}
                    <span className={`rounded-md px-2 py-0.5 font-semibold ${badgeColor(item.ai_score)}`}>
                      {item.ai_score !== null ? (
                        <span className="inline-flex items-center gap-1">
                          <Flame className="h-3 w-3" /> {item.ai_score}/100
                        </span>
                      ) : (
                        "Non scoré"
                      )}
                    </span>
                  </div>

                  <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                  {item.ai_angle && (
                    <p className="rounded-lg border border-cyan-500/20 bg-cyan-500/10 px-2.5 py-1.5 text-xs text-cyan-200">
                      Angle vidéo : {item.ai_angle}
                    </p>
                  )}
                  {item.summary && (
                    <p className="line-clamp-2 text-xs text-zinc-400">{item.summary}</p>
                  )}
                </div>

                <div className="flex shrink-0 flex-col items-end gap-2">
                  <button
                    onClick={() =>
                      onCreateProjectFromNews(
                        item.title.slice(0, 72),
                        `${item.title}\n${item.ai_angle || ""}\nSource: ${item.url}`
                      )
                    }
                    className="rounded-xl bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-violet-500"
                  >
                    Créer le projet
                  </button>
                  <button
                    onClick={() => openUrl(item.url)}
                    className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Lire la source
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {manualPrompt && (
        <ManualPromptModal
          title="Analyser les actus (Mode 0 €)"
          prompt={manualPrompt}
          placeholder="Colle ici le tableau JSON retourné par Gemini Web…"
          onClose={() => setManualPrompt(null)}
          onApply={handleApplyManualAnalyze}
        />
      )}
    </div>
  );
}
