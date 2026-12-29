import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Copy, ImagePlus, Save, Sparkles } from "lucide-react";
import type { GeneratedImageResponse, Project } from "../types";

interface ThumbnailViewProps {
  project: Project | null;
  onRefreshProjects: () => Promise<void>;
  onUsageChanged: () => void;
}

export function ThumbnailView({
  project,
  onRefreshProjects,
  onUsageChanged,
}: ThumbnailViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [bgDataUrl, setBgDataUrl] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(
    "Dramatic dark cyber-fantasy 3D boss monster glowing with violet and cyan energy inside Unreal Engine viewport"
  );
  const [headline, setHeadline] = useState("BOSS 3D EN 10 MIN");
  const [subTag, setSubTag] = useState("TRIPO AI");
  const [accentColor, setAccentColor] = useState("#22d3ee");
  const [textY, setTextY] = useState(72);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 1280;
    const H = 720;

    const drawOverlay = () => {
      // Dégradé sombre pour la lisibilité
      const grad = ctx.createLinearGradient(0, H * 0.25, 0, H);
      grad.addColorStop(0, "rgba(9,9,11,0.08)");
      grad.addColorStop(1, "rgba(9,9,11,0.88)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      // Liseré subtil en haut
      ctx.fillStyle = accentColor;
      ctx.fillRect(0, 0, W, 10);

      // Badge outil en haut à gauche
      if (subTag.trim()) {
        ctx.save();
        ctx.font = "900 34px Inter, Arial, sans-serif";
        const tw = ctx.measureText(subTag.toUpperCase()).width;
        const bx = 48;
        const by = 48;
        const bw = tw + 44;
        const bh = 62;
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 14);
        ctx.fill();
        ctx.fillStyle = "#09090b";
        ctx.textBaseline = "middle";
        ctx.fillText(subTag.toUpperCase(), bx + 22, by + bh / 2 + 2);
        ctx.restore();
      }

      // Texte principal ultra-lisible
      if (headline.trim()) {
        ctx.save();
        const fontSize = headline.length > 14 ? 98 : 118;
        ctx.font = `900 ${fontSize}px Inter, Impact, Arial Black, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const cy = (H * textY) / 100;
        ctx.lineWidth = 22;
        ctx.strokeStyle = "#09090b";
        ctx.lineJoin = "round";
        ctx.strokeText(headline.toUpperCase(), W / 2, cy);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(headline.toUpperCase(), W / 2, cy);
        ctx.restore();
      }

      // Signature discrète marcodeur
      ctx.save();
      ctx.font = "700 26px Inter, Arial, sans-serif";
      ctx.textAlign = "right";
      ctx.fillStyle = "rgba(255,255,255,0.72)";
      ctx.fillText("MARCODEUR", W - 44, H - 34);
      ctx.restore();
    };

    if (bgDataUrl) {
      const img = new Image();
      img.onload = () => {
        // Cover crop 16:9
        const scale = Math.max(W / img.width, H / img.height);
        const sw = img.width * scale;
        const sh = img.height * scale;
        ctx.drawImage(img, (W - sw) / 2, (H - sh) / 2, sw, sh);
        drawOverlay();
      };
      img.src = bgDataUrl;
    } else {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, "#18181b");
      bgGrad.addColorStop(0.5, "#2e1065");
      bgGrad.addColorStop(1, "#083344");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);
      drawOverlay();
    }
  }, [bgDataUrl, headline, subTag, accentColor, textY]);

  if (!project) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-12 text-center text-sm text-zinc-400">
        Sélectionne d'abord un projet pour créer sa miniature.
      </div>
    );
  }

  async function handleGenerateBg() {
    if (!project) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await invoke<GeneratedImageResponse>("cmd_generate_thumbnail_bg", {
        projectId: project.id,
        prompt,
      });
      setBgDataUrl(res.data_url);
      setStatus(`Fond généré avec ${res.model} (~${res.estimated_eur.toFixed(3)} €).`);
      onUsageChanged();
    } catch (e) {
      setStatus(`Erreur Imagen : ${e}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleImportLocalBg() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (typeof path === "string") {
      try {
        const dataUrl = await invoke<string>("cmd_read_file_data_url", { path });
        setBgDataUrl(dataUrl);
        setStatus("Visuel local chargé (0 €).");
      } catch (e) {
        setStatus(`Erreur lecture image : ${e}`);
      }
    }
  }

  async function handleSavePng() {
    if (!project || !canvasRef.current) return;
    try {
      const dataUrl = canvasRef.current.toDataURL("image/png");
      const savedPath = await invoke<string>("cmd_save_thumbnail_png", {
        projectId: project.id,
        dataUrl,
      });
      setStatus(`Miniature 1280×720 enregistrée : ${savedPath}`);
      await onRefreshProjects();
    } catch (e) {
      setStatus(`Erreur sauvegarde miniature : ${e}`);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Thumbnail Lab (1280×720)</h1>
          <p className="text-xs text-zinc-400">
            Importe un rendu 3D TripoAI / capture locale (0 €) ou génère un fond via Imagen, puis
            compose ta miniature au style <code className="text-violet-300">miniatures.md</code>.
          </p>
        </div>
        <button
          onClick={handleSavePng}
          className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
        >
          <Save className="h-3.5 w-3.5" />
          Enregistrer la miniature PNG
        </button>
      </div>

      {status && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {status}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 lg:col-span-2">
          <canvas ref={canvasRef} width={1280} height={720} className="block h-auto w-full" />
        </div>

        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Texte principal (max 3–4 mots recommandés)
            </label>
            <input
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-bold text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Badge outil</label>
              <select
                value={subTag}
                onChange={(e) => setSubTag(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-white"
              >
                <option value="TRIPO AI">TRIPO AI</option>
                <option value="ELEVENLABS">ELEVENLABS</option>
                <option value="IA x GAMING">IA x GAMING</option>
                <option value="POLÉMIQUE">POLÉMIQUE</option>
                <option value="">Aucun</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Couleur d'accent</label>
              <div className="flex gap-1.5 pt-1">
                {["#22d3ee", "#8b5cf6", "#34d399", "#f59e0b", "#ef4444"].map((c) => (
                  <button
                    key={c}
                    onClick={() => setAccentColor(c)}
                    style={{ backgroundColor: c }}
                    className={`h-7 w-7 rounded-full border-2 ${
                      accentColor === c ? "border-white scale-110" : "border-transparent"
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 flex justify-between text-xs text-zinc-400">
              <span>Hauteur du texte</span>
              <span>{textY}%</span>
            </label>
            <input
              type="range"
              min={25}
              max={88}
              value={textY}
              onChange={(e) => setTextY(parseInt(e.target.value, 10))}
              className="w-full accent-violet-500"
            />
          </div>

          <div className="border-t border-zinc-800 pt-3 space-y-2">
            <button
              onClick={handleImportLocalBg}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              Importer visuel local / TripoAI (0 €)
            </button>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 text-[11px] text-white"
            />
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(
                  `16:9 YouTube thumbnail background artwork without any text, letters, or watermarks. Dark cyber-tech palette (#09090b, violet #8b5cf6, cyan #22d3ee). Scene: ${prompt}`
                );
                setStatus("Prompt copié ! Colle-le dans Gemini Web (Google AI Pro) puis importe l'image générée (0 €).");
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
            >
              <Copy className="h-3.5 w-3.5" />
              Copier le prompt (Mode 0 €)
            </button>
            <button
              disabled={busy}
              onClick={handleGenerateBg}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {busy ? "Génération…" : "Générer fond IA (Auto Gemini/Imagen)"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
