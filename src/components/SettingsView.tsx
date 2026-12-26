import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCircle2,
  ClipboardPaste,
  Cloud,
  Coins,
  Cpu,
  ExternalLink,
  FileUp,
  FolderOpen,
  Link2,
  Mic,
  Save,
  Sparkles,
  Youtube,
} from "lucide-react";
import type { ElevenVoice, UsageSummary } from "../types";

interface SettingsViewProps {
  settings: Record<string, string>;
  usage: UsageSummary | null;
  onSaveSettings: (next: Record<string, string>) => Promise<void>;
}

export function SettingsView({ settings, usage, onSaveSettings }: SettingsViewProps) {
  const [form, setForm] = useState<Record<string, string>>(settings);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [geminiModels, setGeminiModels] = useState<string[]>([]);
  const [voices, setVoices] = useState<ElevenVoice[]>([]);
  const [ytConnected, setYtConnected] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    invoke<boolean>("cmd_youtube_auth_status")
      .then(setYtConnected)
      .catch(() => setYtConnected(false));
  }, []);

  async function persistPartial(patch: Record<string, string>) {
    const next = { ...form, ...patch };
    setForm(next);
    await onSaveSettings(next);
  }

  async function handleSave() {
    await onSaveSettings(form);
    setStatus("Réglages enregistrés !");
  }

  async function handleImportEnv() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Fichier environnement", extensions: ["env", "txt"] }],
    });
    if (typeof selected !== "string") return;
    setBusy("env");
    try {
      const keys = await invoke<string[]>("cmd_import_env_file", { path: selected });
      const refreshed = await invoke<Record<string, string>>("cmd_get_settings");
      setForm(refreshed);
      await onSaveSettings(refreshed);
      setStatus(
        keys.length > 0
          ? `Import .env réussi : ${keys.join(", ")}`
          : "Aucune clé reconnue dans ce fichier .env."
      );
    } catch (e) {
      setStatus(`Erreur import .env : ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function handlePasteAndTestGemini() {
    setBusy("gemini");
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        setStatus("Ton presse-papiers est vide. Copie d'abord ta clé sur Google AI Studio.");
        return;
      }
      const models = await invoke<string[]>("cmd_test_gemini_key", { apiKey: clip });
      setGeminiModels(models);
      const preferred =
        models.find((m) => m === "gemini-3.5-flash-lite") || models[0] || "gemini-3.5-flash-lite";
      await persistPartial({ gemini_api_key: clip, gemini_model: form.gemini_model || preferred });
      setStatus(`Gemini connecté ! ${models.length} modèle(s) détecté(s).`);
    } catch (e) {
      setStatus(`Connexion Gemini échouée : ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function handlePasteAndConnectElevenLabs() {
    setBusy("eleven");
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      const key = clip || form.elevenlabs_api_key || "";
      if (!key) {
        setStatus("Copie d'abord ta clé API ElevenLabs dans le presse-papiers.");
        return;
      }
      const list = await invoke<ElevenVoice[]>("cmd_list_elevenlabs_voices", {
        apiKeyOverride: key,
      });
      setVoices(list);
      const firstVoice = form.elevenlabs_voice_id || list[0]?.voice_id || "";
      await persistPartial({ elevenlabs_api_key: key, elevenlabs_voice_id: firstVoice });
      setStatus(`ElevenLabs connecté ! ${list.length} voix chargée(s).`);
    } catch (e) {
      setStatus(`Connexion ElevenLabs échouée : ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function handleImportYoutubeJson() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Google OAuth JSON", extensions: ["json"] }],
    });
    if (typeof selected !== "string") return;
    setBusy("yt_json");
    try {
      const clientId = await invoke<string>("cmd_import_youtube_json", { path: selected });
      const refreshed = await invoke<Record<string, string>>("cmd_get_settings");
      setForm(refreshed);
      await onSaveSettings(refreshed);
      setStatus(`client_secret.json importé (${clientId.slice(0, 24)}…). Clique maintenant sur Connecter ma chaîne.`);
    } catch (e) {
      setStatus(`Erreur import JSON YouTube : ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function handleConnectYoutube() {
    setBusy("yt_oauth");
    setStatus("Ouverture de Google OAuth2 dans ton navigateur…");
    try {
      const msg = await invoke<string>("cmd_youtube_connect");
      setYtConnected(true);
      setStatus(msg);
    } catch (e) {
      setStatus(`Erreur connexion YouTube : ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function handlePickRemotionDir() {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") {
      await persistPartial({ remotion_dir: selected });
      setStatus(`Dossier Remotion sélectionné : ${selected}`);
    }
  }

  async function handlePickFriendScript() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Script / Exécutable", extensions: ["ps1", "bat", "cmd", "exe", "py"] }],
    });
    if (typeof selected === "string") {
      const cmd = selected.toLowerCase().endsWith(".py")
        ? `python "${selected}" "{project_dir}" "{timeline_path}"`
        : `"${selected}" "{project_dir}" "{timeline_path}"`;
      await persistPartial({ remote_render_cmd: cmd, render_mode: "friend_gpu" });
      setStatus(`Outil GPU du pote configuré : ${selected}`);
    }
  }

  const selectedVoice = voices.find((v) => v.voice_id === form.elevenlabs_voice_id);
  const geminiOk = Boolean(form.gemini_api_key?.trim());
  const elevenOk = Boolean(form.elevenlabs_api_key?.trim());
  const ytConfigured = Boolean(form.youtube_client_id?.trim() && form.youtube_client_secret?.trim());

  const StatusDot = ({ ok }: { ok: boolean }) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
        ok
          ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
          : "bg-amber-500/10 text-amber-300 border border-amber-500/20"
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`} />
      {ok ? "Prêt" : "À connecter"}
    </span>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Connexions rapides & Réglages</h1>
          <p className="text-xs text-zinc-400">
            Connecte chaque service en 1 clic — plus besoin de chercher ou recopier des IDs à la main.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            disabled={busy === "env"}
            onClick={handleImportEnv}
            className="flex items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-2 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20"
          >
            <FileUp className="h-3.5 w-3.5" />
            Importer un .env (1 clic)
          </button>
          <button
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-500"
          >
            <Save className="h-3.5 w-3.5" />
            Sauvegarder
          </button>
        </div>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      {/* 4 Connecteurs 1-Click */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* 1. Gemini */}
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-violet-400" />
              1. Google AI Studio (Gemini)
            </div>
            <StatusDot ok={geminiOk} />
          </div>
          <p className="text-[11px] text-zinc-400">
            Tier gratuit généreux. Laisse vide si tu préfères utiliser uniquement le Mode 0 € (Google AI Pro Web).
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => openUrl("https://aistudio.google.com/apikey")}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Ouvrir AI Studio
            </button>
            <button
              disabled={busy === "gemini"}
              onClick={handlePasteAndTestGemini}
              className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              {busy === "gemini" ? "Test…" : "Coller & Tester"}
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[10px] text-zinc-400">Modèle texte</label>
              <select
                value={form.gemini_model || "gemini-3.5-flash-lite"}
                onChange={(e) => setForm({ ...form, gemini_model: e.target.value })}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-white"
              >
                {(geminiModels.length > 0
                  ? geminiModels
                  : ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.5-pro"]
                ).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-zinc-400">Plafond mensuel (€)</label>
              <input
                value={form.monthly_budget_eur || "5.00"}
                onChange={(e) => setForm({ ...form, monthly_budget_eur: e.target.value })}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-white"
              />
            </div>
          </div>
        </div>

        {/* 2. ElevenLabs */}
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Mic className="h-4 w-4 text-cyan-400" />
              2. ElevenLabs (Voix & SFX)
            </div>
            <StatusDot ok={elevenOk} />
          </div>
          <p className="text-[11px] text-zinc-400">
            Colle ta clé une fois : l'app charge automatiquement la liste de toutes tes voix.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => openUrl("https://elevenlabs.io/app/settings/api-keys")}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Ouvrir API Keys
            </button>
            <button
              disabled={busy === "eleven"}
              onClick={handlePasteAndConnectElevenLabs}
              className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              {busy === "eleven" ? "Chargement…" : "Coller & Charger mes voix"}
            </button>
          </div>
          <div className="space-y-1.5">
            <label className="block text-[10px] text-zinc-400">Voix signature marcodeur</label>
            {voices.length > 0 ? (
              <div className="flex gap-2">
                <select
                  value={form.elevenlabs_voice_id || ""}
                  onChange={(e) => persistPartial({ elevenlabs_voice_id: e.target.value })}
                  className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                >
                  {voices.map((v) => (
                    <option key={v.voice_id} value={v.voice_id}>
                      {v.name} ({v.category})
                    </option>
                  ))}
                </select>
                {selectedVoice?.preview_url && (
                  <audio controls src={selectedVoice.preview_url} className="h-8 w-36" />
                )}
              </div>
            ) : (
              <input
                value={form.elevenlabs_voice_id || ""}
                onChange={(e) => setForm({ ...form, elevenlabs_voice_id: e.target.value })}
                placeholder="Clique sur 'Coller & Charger mes voix' ou entre un Voice ID"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-white"
              />
            )}
          </div>
        </div>

        {/* 3. YouTube OAuth */}
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Youtube className="h-4 w-4 text-red-400" />
              3. YouTube ({form.youtube_channel_name || "marcodeur"})
            </div>
            <StatusDot ok={ytConnected} />
          </div>
          <p className="text-[11px] text-zinc-400">
            Télécharge le <code className="text-zinc-200">client_secret.json</code> depuis Google
            Cloud Console (URI : <code className="text-zinc-300">http://127.0.0.1:48921/oauth2callback</code>),
            importe-le, puis connecte ta chaîne en 1 clic.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              disabled={busy === "yt_json"}
              onClick={handleImportYoutubeJson}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <FileUp className="h-3.5 w-3.5" />
              Importer client_secret.json
            </button>
            <button
              disabled={busy === "yt_oauth" || !ytConfigured}
              onClick={handleConnectYoutube}
              className="flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {ytConnected ? "Chaîne connectée (renouveler)" : "Connecter ma chaîne"}
            </button>
          </div>
          <div className="text-[10px] text-zinc-500">
            Client OAuth :{" "}
            {ytConfigured ? (
              <span className="font-mono text-emerald-300">configuré</span>
            ) : (
              <span>non importé</span>
            )}
          </div>
        </div>

        {/* 4. Remotion & GPU Distant */}
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Cpu className="h-4 w-4 text-emerald-400" />
              4. Remotion & GPU Distant
            </div>
            <StatusDot ok={Boolean(form.remotion_dir?.trim())} />
          </div>

          <div className="flex items-center gap-2">
            <input
              value={form.remotion_dir || ""}
              onChange={(e) => setForm({ ...form, remotion_dir: e.target.value })}
              placeholder="Dossier local de ton projet Remotion…"
              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-white"
            />
            <button
              onClick={handlePickRemotionDir}
              className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-white hover:bg-zinc-700"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Parcourir
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {[
              { id: "colab", label: "Google Colab" },
              { id: "friend_gpu", label: "GPU du pote" },
              { id: "aws_lambda", label: "AWS Lambda" },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => persistPartial({ render_mode: m.id })}
                className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                  (form.render_mode || "colab") === m.id
                    ? "bg-emerald-600 text-white"
                    : "border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {(form.render_mode || "colab") === "friend_gpu" && (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <input
                  value={form.remote_render_cmd || ""}
                  onChange={(e) => setForm({ ...form, remote_render_cmd: e.target.value })}
                  placeholder='Commande ({project_dir}, {timeline_path})'
                  className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-white"
                />
                <button
                  onClick={handlePickFriendScript}
                  className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-[11px] text-white hover:bg-zinc-700"
                >
                  Script/.exe
                </button>
              </div>
            </div>
          )}

          {(form.render_mode || "colab") === "aws_lambda" && (
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                value={form.aws_region || "eu-west-3"}
                onChange={(e) => setForm({ ...form, aws_region: e.target.value })}
                placeholder="Région (eu-west-3)"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-white"
              />
              <input
                value={form.aws_composition || "Main"}
                onChange={(e) => setForm({ ...form, aws_composition: e.target.value })}
                placeholder="Composition (Main)"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-white"
              />
              <input
                value={form.aws_serve_url || ""}
                onChange={(e) => setForm({ ...form, aws_serve_url: e.target.value })}
                placeholder="Serve URL Lambda"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-white"
              />
            </div>
          )}

          {(form.render_mode || "colab") === "colab" && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-200">
              <Cloud className="h-3.5 w-3.5 shrink-0" />
              Génère un notebook <code className="font-mono">.ipynb</code> GPU T4 prêt à importer dans
              l'onglet Montage.
            </div>
          )}
        </div>
      </div>

      {/* Liens affiliés */}
      <div className="grid gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 md:grid-cols-2">
        <div className="space-y-1">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Link2 className="h-3.5 w-3.5 text-violet-400" />
            Lien affilié TripoAI
          </label>
          <input
            value={form.affiliate_tripo_url || ""}
            onChange={(e) => setForm({ ...form, affiliate_tripo_url: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-white"
          />
        </div>
        <div className="space-y-1">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Link2 className="h-3.5 w-3.5 text-cyan-400" />
            Lien affilié ElevenLabs
          </label>
          <input
            value={form.affiliate_elevenlabs_url || ""}
            onChange={(e) => setForm({ ...form, affiliate_elevenlabs_url: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-white"
          />
        </div>
      </div>

      {/* Budget API */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Coins className="h-4 w-4 text-amber-400" />
            Estimation consommation API ce mois-ci
          </h2>
          {usage && (
            <span className="font-mono text-xs text-emerald-300">
              {usage.month_eur.toFixed(4)} € / {usage.budget_cap_eur.toFixed(2)} € ({usage.calls_this_month} appels)
            </span>
          )}
        </div>
        <p className="mb-3 text-[11px] text-zinc-400">
          Ces montants estiment le tarif pay-as-you-go hors quota gratuit Google AI Studio. Tant que
          tu restes dans le free tier ou en Mode 0 €, la facture réelle reste à <strong>0,00 €</strong>.
        </p>

        {usage && usage.recent.length > 0 ? (
          <div className="max-h-48 overflow-y-auto rounded-xl border border-zinc-800">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-zinc-950 text-zinc-400">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Modèle</th>
                  <th className="px-3 py-2">Tokens (in/out)</th>
                  <th className="px-3 py-2 text-right">Coût est.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80 bg-zinc-900/40">
                {usage.recent.map((u) => (
                  <tr key={u.id}>
                    <td className="px-3 py-1.5 text-zinc-400">
                      {new Date(u.created_at).toLocaleString("fr-FR")}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-zinc-200">{u.model}</td>
                    <td className="px-3 py-1.5 font-mono text-zinc-400">
                      {u.input_tokens} / {u.output_tokens}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono text-amber-300">
                      {u.estimated_eur.toFixed(4)} €
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-zinc-500">Aucun appel API enregistré ce mois-ci.</p>
        )}
      </div>
    </div>
  );
}
