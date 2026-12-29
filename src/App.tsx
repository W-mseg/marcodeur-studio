import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  ArrowDownToLine,
  AudioLines,
  BookOpen,
  Box,
  Coins,
  Film,
  Image,
  Plus,
  Radar,
  RefreshCw,
  ScrollText,
  Settings,
  Trash2,
  Video,
  Youtube,
} from "lucide-react";
import type { Project, TabId, UsageSummary } from "./types";
import { RadarView } from "./components/RadarView";
import { SkillsView } from "./components/SkillsView";
import { ScriptView } from "./components/ScriptView";
import { AudioView } from "./components/AudioView";
import { Animations3DView } from "./components/Animations3DView";
import { BrollStudioView } from "./components/BrollStudioView";
import { MontageView } from "./components/MontageView";
import { ThumbnailView } from "./components/ThumbnailView";
import { YouTubeView } from "./components/YouTubeView";
import { SettingsView } from "./components/SettingsView";

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: typeof Radar }> = [
  { id: "radar", label: "Radar (Veille)", icon: Radar },
  { id: "skills", label: "Ingestion & Skills", icon: BookOpen },
  { id: "script", label: "Atelier Script", icon: ScrollText },
  { id: "audio", label: "Audio (ElevenLabs)", icon: AudioLines },
  { id: "animations3d", label: "Animations 3D", icon: Box },
  { id: "broll", label: "Studio B-roll IA", icon: Video },
  { id: "montage", label: "Montage (Remotion)", icon: Film },
  { id: "miniatures", label: "Miniatures", icon: Image },
  { id: "youtube", label: "YouTube", icon: Youtube },
  { id: "settings", label: "Réglages", icon: Settings },
];

export default function App() {
  const [tab, setTab] = useState<TabId>("radar");
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [usage, setUsage] = useState<UsageSummary | null>(null);

  // Auto-updater state
  const [appVersion, setAppVersion] = useState("0.1.9");
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);

  async function refreshProjects(selectId?: string) {
    const list = await invoke<Project[]>("cmd_list_projects");
    setProjects(list);
    if (selectId) {
      setActiveProjectId(selectId);
    } else if (!activeProjectId && list.length > 0) {
      setActiveProjectId(list[0].id);
    }
  }

  async function refreshUsage() {
    try {
      const u = await invoke<UsageSummary>("cmd_get_usage_summary");
      setUsage(u);
    } catch {
      // ignore
    }
  }

  async function refreshSettings() {
    const s = await invoke<Record<string, string>>("cmd_get_settings");
    setSettings(s);
  }

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});
    refreshProjects().catch(() => {});
    refreshSettings().catch(() => {});
    refreshUsage().catch(() => {});
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId) || null;

  async function handleCreateProject(title: string, topic: string) {
    const created = await invoke<Project>("cmd_create_project", { title, topic });
    await refreshProjects(created.id);
    setTab("script");
  }

  async function handleSaveProject(updated: Project) {
    await invoke("cmd_update_project", {
      id: updated.id,
      title: updated.title,
      topic: updated.topic,
      script: updated.script,
      storyboardJson: updated.storyboard_json,
      youtubeMetaJson: updated.youtube_meta_json,
      clipsJson: updated.clips_json,
      thumbnailPath: updated.thumbnail_path,
      facelessMode: updated.faceless_mode,
    });
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }

  async function handleDeleteActiveProject() {
    if (!activeProject) return;
    await invoke("cmd_delete_project", { id: activeProject.id });
    const next = projects.filter((p) => p.id !== activeProject.id);
    setProjects(next);
    setActiveProjectId(next[0]?.id || null);
  }

  async function handleSaveSettings(next: Record<string, string>) {
    await invoke("cmd_save_settings", { settings: next });
    setSettings(next);
    await refreshUsage();
  }

  async function handleCheckForUpdate() {
    setUpdating(true);
    setUpdateMsg("Recherche de mise à jour…");
    try {
      const update = await check();
      if (!update) {
        setUpdateMsg(`Tu es déjà à jour (v${appVersion}).`);
        return;
      }
      setUpdateMsg(`Mise à jour v${update.version} trouvée — téléchargement…`);
      let downloaded = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          setUpdateMsg(
            `Téléchargement v${update.version} (${(downloaded / 1024 / 1024).toFixed(1)} Mo)…`
          );
        } else if (event.event === "Finished") {
          setUpdateMsg("Installation terminée — redémarrage…");
        }
      });
      await relaunch();
    } catch (e) {
      setUpdateMsg(
        `Serveur de mise à jour non configuré ou hors ligne : ${String(e).slice(0, 90)}`
      );
    } finally {
      setUpdating(false);
    }
  }

  const budgetPct = usage && usage.budget_cap_eur > 0
    ? Math.min(100, (usage.month_eur / usage.budget_cap_eur) * 100)
    : 0;

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950 p-4">
        <div className="mb-6 flex items-center gap-2.5 px-1">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-cyan-500 text-sm font-black text-white shadow-lg shadow-violet-900/30">
            M
          </div>
          <div>
            <div className="text-sm font-bold leading-tight text-white">Marcodeur Studio</div>
            <div className="font-mono text-[10px] text-zinc-500">v{appVersion} • Rust + Tauri</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                  active
                    ? "bg-violet-600/20 text-violet-200 ring-1 ring-violet-500/30"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? "text-violet-400" : "text-zinc-500"}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Budget meter */}
        <div className="mb-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1 text-zinc-400">
              <Coins className="h-3 w-3 text-amber-400" />
              API ce mois
            </span>
            <span className="font-mono text-zinc-200">
              {usage ? `${usage.month_eur.toFixed(2)} / ${usage.budget_cap_eur.toFixed(2)} €` : "0.00 €"}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full transition-all ${
                budgetPct > 85 ? "bg-red-500" : budgetPct > 50 ? "bg-amber-400" : "bg-emerald-400"
              }`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
        </div>

        {/* Auto-update panel */}
        <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
          <button
            disabled={updating}
            onClick={handleCheckForUpdate}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-2 text-[11px] font-medium text-white transition hover:bg-zinc-700 disabled:opacity-50"
          >
            {updating ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-cyan-400" />
            ) : (
              <ArrowDownToLine className="h-3.5 w-3.5 text-cyan-400" />
            )}
            Vérifier les mises à jour
          </button>
          {updateMsg && (
            <p className="text-[10px] leading-snug text-zinc-400">{updateMsg}</p>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {/* Top bar project switcher */}
        <header className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-950/90 px-6 py-3">
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] font-medium text-zinc-500">Projet actif :</span>
            <select
              value={activeProjectId || ""}
              onChange={(e) => setActiveProjectId(e.target.value || null)}
              className="max-w-md rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white focus:border-violet-500 focus:outline-none"
            >
              {projects.length === 0 && <option value="">Aucun projet</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} ({p.status})
                </option>
              ))}
            </select>
            <button
              onClick={() => handleCreateProject("Nouvelle vidéo marcodeur", "")}
              className="flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Nouveau
            </button>
            {activeProject && (
              <button
                onClick={handleDeleteActiveProject}
                title="Supprimer le projet actif"
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-900 hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Chaîne : <strong className="text-zinc-300">{settings.youtube_channel_name || "marcodeur"}</strong>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-6xl">
            {tab === "radar" && (
              <RadarView
                onCreateProjectFromNews={handleCreateProject}
                onUsageChanged={refreshUsage}
              />
            )}
            {tab === "skills" && <SkillsView onUsageChanged={refreshUsage} />}
            {tab === "script" && (
              <ScriptView
                project={activeProject}
                onSaveProject={handleSaveProject}
                onCreateBlankProject={() =>
                  handleCreateProject("Nouvelle vidéo marcodeur", "")
                }
                onUsageChanged={refreshUsage}
              />
            )}
            {tab === "audio" && (
              <AudioView
                project={activeProject}
                onRefreshProjects={() => refreshProjects()}
              />
            )}
            {tab === "animations3d" && (
              <Animations3DView
                project={activeProject}
                onRefreshProjects={() => refreshProjects()}
                onUsageChanged={refreshUsage}
              />
            )}
            {tab === "broll" && (
              <BrollStudioView
                project={activeProject}
                onRefreshProjects={() => refreshProjects()}
                onUsageChanged={refreshUsage}
              />
            )}
            {tab === "montage" && (
              <MontageView
                project={activeProject}
                settings={settings}
                onSaveProject={handleSaveProject}
                onRefreshProjects={() => refreshProjects()}
              />
            )}
            {tab === "miniatures" && (
              <ThumbnailView
                project={activeProject}
                onRefreshProjects={() => refreshProjects()}
                onUsageChanged={refreshUsage}
              />
            )}
            {tab === "youtube" && (
              <YouTubeView
                project={activeProject}
                settings={settings}
                onSaveProject={handleSaveProject}
              />
            )}
            {tab === "settings" && (
              <SettingsView
                settings={settings}
                usage={usage}
                onSaveSettings={handleSaveSettings}
              />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
