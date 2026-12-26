import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, Link2, UploadCloud, Youtube } from "lucide-react";
import type { Project, YouTubeMeta, YouTubeUploadResponse } from "../types";

interface YouTubeViewProps {
  project: Project | null;
  settings: Record<string, string>;
  onSaveProject: (updated: Project) => Promise<void>;
}

export function YouTubeView({ project, settings, onSaveProject }: YouTubeViewProps) {
  const [connected, setConnected] = useState(false);
  const [videoPath, setVideoPath] = useState("");
  const [title, setTitle] = useState(project?.title || "");
  const [description, setDescription] = useState("");
  const [tagsText, setTagsText] = useState("ia jeu video, tripoai, elevenlabs, gamedev, marcodeur");
  const [privacy, setPrivacy] = useState("unlisted");
  const [notifySubs, setNotifySubs] = useState(false); // Recommandé false pour la relance !
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    invoke<boolean>("cmd_youtube_auth_status")
      .then(setConnected)
      .catch(() => setConnected(false));
  }, []);

  useEffect(() => {
    if (!project) return;
    setTitle(project.title);
    try {
      const meta: YouTubeMeta = JSON.parse(project.youtube_meta_json || "{}");
      if (meta.youtubeDescription) {
        setDescription(meta.youtubeDescription);
      } else {
        setDescription(
          `🔗 Outils présentés (liens affiliés — merci pour le soutien !) :\n` +
            `• TripoAI (3D IA) : ${settings.affiliate_tripo_url || ""}\n` +
            `• ElevenLabs (Voix & SFX IA) : ${settings.affiliate_elevenlabs_url || ""}\n\n` +
            `ℹ️ Transparence : certains liens sont affiliés.\n`
        );
      }
      if (meta.tags?.length) setTagsText(meta.tags.join(", "));
      if (meta.privacyStatus) setPrivacy(meta.privacyStatus);
      setNotifySubs(meta.notifySubscribers ?? false);
    } catch {
      // ignore
    }
  }, [project?.id]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet à publier.
      </div>
    );
  }

  async function handleConnect() {
    setBusy(true);
    setStatus("Ouverture de Google OAuth2 dans ton navigateur…");
    try {
      const msg = await invoke<string>("cmd_youtube_connect");
      setConnected(true);
      setStatus(msg);
    } catch (e) {
      setStatus(`Erreur connexion YouTube : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePickVideo() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Vidéo finale", extensions: ["mp4", "mov"] }],
    });
    if (typeof selected === "string") setVideoPath(selected);
  }

  async function handleCopyMetadata() {
    await navigator.clipboard.writeText(
      `TITRE:\n${title}\n\nDESCRIPTION:\n${description}\n\nTAGS:\n${tagsText}`
    );
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleUpload() {
    if (!project || !videoPath) {
      setStatus("Sélectionne d'abord le fichier .mp4 rendu par tes GPUs.");
      return;
    }
    setBusy(true);
    setStatus("Upload vers YouTube en cours (patience pour les gros fichiers)…");
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await invoke<YouTubeUploadResponse>("cmd_youtube_upload", {
        request: {
          project_id: project.id,
          video_path: videoPath,
          title,
          description,
          tags,
          privacy_status: privacy,
          notify_subscribers: notifySubs,
          thumbnail_path: project.thumbnail_path,
        },
      });
      setUploadedUrl(res.watch_url);
      setStatus(
        `Vidéo uploadée ! ${res.watch_url} ${
          res.thumbnail_uploaded ? "(miniature appliquée)" : "(pense à vérifier la miniature)"
        }`
      );
      await onSaveProject({
        ...project,
        title,
        youtube_meta_json: JSON.stringify(
          { youtubeDescription: description, tags, privacyStatus: privacy, notifySubscribers: notifySubs },
          null,
          2
        ),
      });
    } catch (e) {
      setStatus(`Erreur upload YouTube : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Publication YouTube — marcodeur</h1>
          <p className="text-xs text-zinc-400">
            Envoie directement la vidéo rendue en Non répertorié / Privé / Public avec la case
            « Notifier les abonnés » décochée par défaut pour bien relancer la chaîne.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={handleConnect}
          className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            connected
              ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              : "bg-red-600 text-white hover:bg-red-500"
          }`}
        >
          <Youtube className="h-4 w-4" />
          {connected ? "Chaîne connectée (reconnecter)" : "Connecter ma chaîne"}
        </button>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
          {uploadedUrl && (
            <button
              onClick={() => openUrl(uploadedUrl)}
              className="ml-2 inline-flex items-center gap-1 text-cyan-400 underline"
            >
              <Link2 className="h-3 w-3" />
              Ouvrir sur YouTube
            </button>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 lg:col-span-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Titre YouTube</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-semibold text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Description (inclut tes liens affiliés TripoAI & ElevenLabs)
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={10}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Tags (séparés par virgules)</label>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Fichier vidéo final (.mp4)</label>
            <button
              onClick={handlePickVideo}
              className="w-full rounded-xl border border-dashed border-zinc-700 bg-zinc-950 px-3 py-3 text-left text-xs text-zinc-300 hover:border-violet-500"
            >
              {videoPath ? (
                <span className="break-all font-mono text-[11px] text-emerald-300">
                  {videoPath}
                </span>
              ) : (
                "Choisir le .mp4 final…"
              )}
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Visibilité</label>
            <select
              value={privacy}
              onChange={(e) => setPrivacy(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white"
            >
              <option value="unlisted">Non répertorié (recommandé)</option>
              <option value="private">Privé</option>
              <option value="public">Public immédiatement</option>
            </select>
          </div>

          <label className="flex items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={notifySubs}
              onChange={(e) => setNotifySubs(e.target.checked)}
              className="mt-0.5 accent-amber-400"
            />
            <span>
              <strong>Notifier les anciens abonnés</strong>
              <span className="block text-[11px] text-amber-200/80">
                Laisse décoché pour tes 3–5 premières vidéos de relance sur marcodeur.
              </span>
            </span>
          </label>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
            Miniature liée :{" "}
            {project.thumbnail_path ? (
              <span className="text-emerald-300">prête</span>
            ) : (
              <span className="text-zinc-500">aucune (onglet Miniatures)</span>
            )}
          </div>

          <button
            disabled={busy || !connected}
            onClick={handleUpload}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40"
          >
            <UploadCloud className="h-4 w-4" />
            {busy ? "Envoi en cours…" : "Uploader sur YouTube"}
          </button>

          <button
            onClick={handleCopyMetadata}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-700"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Métadonnées copiées !" : "Copier titre + description + tags"}
          </button>
        </div>
      </div>
    </div>
  );
}
