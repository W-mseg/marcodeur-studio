# Marcodeur Studio

Application desktop tout-en-un (**Rust + Tauri v2 + React/TypeScript**) pour piloter la chaîne YouTube **marcodeur** (IA × Jeu Vidéo, affiliations **TripoAI** et **ElevenLabs**).

## Fonctionnalités

1. **Radar (Veille)** : récupère des flux RSS (`80.lv`, `Game Developer`, etc.) et Reddit (`r/aigamedev`, `r/gamedev`, `r/unrealengine`, `r/Unity3D`), puis score chaque actu selon ton skill `veille.md`.
2. **Ingestion & Skills** : éditeur Markdown + pipeline d'ingestion pour tes 4 skills personnels (`veille.md`, `script.md`, `montage.md`, `miniatures.md`). Tu peux coller tes notes, exemples de scripts ou importer un fichier `.txt`/`.md`/`.srt` pour faire évoluer ton style.
3. **Atelier Script** : génération de script voix off, storyboard JSON (avec repères `[CAPTURE_TRIPO]`, `[CAPTURE_ELEVENLABS]`, `[GAMEPLAY]` et découpes `Short 9:16`) et boutons de révision rapide.
4. **Audio (ElevenLabs)** : génération de voix off via `/with-timestamps` (produit `voiceover.mp3` + `words.json` mot-à-mot pour les sous-titres Remotion sans Whisper local) + générateur de bruitages SFX.
5. **Montage (FFmpeg, Remotion & GPU distant)** :
   - normalise la voix off (`-14 LUFS`) et génère des **proxys 540p légers** en local ;
   - exporte `timeline.json` (16:9 + marqueurs Shorts 9:16 + affiliations) vers ton projet Remotion ;
   - déclenche **ta propre commande de rendu GPU distant** (`{project_dir}`, `{timeline_path}`, `{project_id}`).
6. **Thumbnail Lab (1280×720)** : compose ta miniature en direct sur canvas (visuel local TripoAI **0 €** ou fond généré via Imagen), texte gras, badge outil et export PNG en 1 clic.
7. **YouTube** : connexion OAuth2 directe à `marcodeur`, upload `.mp4` + miniature, et option **« Notifier les anciens abonnés »** décochée par défaut pour réussir ta relance.
8. **Budget API & Mode 0 €** : compteur mensuel en euros avec plafond bloquant + bouton **Mode 0 € (Copier le prompt / Coller la réponse)** sur toutes les étapes IA pour utiliser ton abonnement **Google AI Pro** dans le navigateur sans payer d'API.
9. **Auto-mise à jour intégrée** : bouton **« Vérifier les mises à jour »** dans la barre latérale (`tauri-plugin-updater` + redémarrage automatique).

---

## Démarrer en local

Prérequis (déjà présents sur ce poste) : **Rust**, **Node.js 22+**, **FFmpeg**.

```powershell
# Lancer en mode développement
npm run tauri dev

# Compiler l'installateur Windows (.exe / .msi) + artefacts d'auto-update
npm run tauri build
```

---

## Configurer les API & intégrations (onglet Réglages)

- **Google AI Studio (Gemini API)** : crée une clé sur [aistudio.google.com](https://aistudio.google.com/). Le modèle par défaut `gemini-2.5-flash` dispose d'un tier gratuit généreux. Si tu préfères **0 € garanti**, laisse la clé vide et utilise les boutons **Mode 0 €**.
- **ElevenLabs** : renseigne ta clé API et ton `Voice ID` signature.
- **Liens affiliés** : remplace les URLs par défaut **TripoAI** et **ElevenLabs** par tes vrais liens trackés.
- **Remotion & GPU distant** :
  - `Dossier de ton projet Remotion` : si renseigné, `timeline.json` y est copié automatiquement.
  - `Commande de rendu GPU distant` : exemple SSH :
    ```powershell
    scp -r "{project_dir}" user@gpu-server:/renders/{project_id}; ssh user@gpu-server "cd /renders/remotion && npx remotion render Main out.mp4 --props=/renders/{project_id}/timeline.json"
    ```
- **YouTube OAuth2** : dans Google Cloud Console, active **YouTube Data API v3**, crée un identifiant **OAuth 2.0 (Desktop / Web)** avec l'URI de redirection :
  `http://127.0.0.1:48921/oauth2callback`

---

## Configurer l'auto-mise à jour (1 clic + relance)

1. Une paire de clés Ed25519 a été générée à la racine :
   - `marcodeur-updater.key` (**clé privée — NE JAMAIS COMMITTER**, déjà dans `.gitignore`)
   - `marcodeur-updater.key.pub` (clé publique déjà copiée dans `src-tauri/tauri.conf.json`)
2. L'endpoint GitHub Releases est déjà configuré dans `src-tauri/tauri.conf.json` sur `W-mseg/marcodeur-studio` :
   ```json
   "endpoints": [
     "https://github.com/W-mseg/marcodeur-studio/releases/latest/download/latest.json"
   ]
   ```
3. Pour publier une nouvelle version (ex. `0.1.1`) :
   - Incrémente `version` dans `package.json`, `src-tauri/Cargo.toml` et `src-tauri/tauri.conf.json`.
   - Définis la variable d'environnement `TAURI_SIGNING_PRIVATE_KEY` avec le contenu de `marcodeur-updater.key` (et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""` si sans mot de passe).
   - Lance `npm run tauri build` — Tauri produit les installateurs signés (`.nsis.zip` / `.msi.zip`) et les signatures `.sig`.
   - Publie-les sur une GitHub Release avec le fichier `latest.json`.
   - Dans l'app, clique sur **« Vérifier les mises à jour »** : elle télécharge, vérifie la signature, installe et se relance automatiquement.
