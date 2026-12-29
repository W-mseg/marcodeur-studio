use crate::db::AppState;
use crate::media::ClipEntry;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use uuid::Uuid;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const WORKER_SCRIPT: &str = include_str!("broll_worker.mjs");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrollShot {
    pub id: String,
    pub scene_id: String,
    pub scene_label: String,
    pub title: String,
    /// "tripo" | "elevenlabs" | "web_scroll" | "custom_url"
    pub target_type: String,
    pub url: String,
    pub prompt_to_type: String,
    pub duration_sec: u32,
    pub notes: String,
    pub status: String,
    pub clip_path: Option<String>,
}

fn silent_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn ensure_worker_ready(data_dir: &Path) -> Result<PathBuf, String> {
    let worker_dir = data_dir.join("broll_worker");
    std::fs::create_dir_all(&worker_dir)
        .map_err(|e| format!("Création dossier broll_worker impossible: {e}"))?;

    let pkg_path = worker_dir.join("package.json");
    if !pkg_path.exists() {
        let pkg = json!({
            "name": "marcodeur-broll-worker",
            "private": true,
            "type": "module",
            "dependencies": {
                "playwright-core": "^1.50.0"
            }
        });
        std::fs::write(&pkg_path, serde_json::to_string_pretty(&pkg).unwrap())
            .map_err(|e| format!("Écriture package.json worker: {e}"))?;
    }

    let script_path = worker_dir.join("capture.mjs");
    std::fs::write(&script_path, WORKER_SCRIPT)
        .map_err(|e| format!("Écriture capture.mjs: {e}"))?;

    let pw_dir = worker_dir.join("node_modules").join("playwright-core");
    if !pw_dir.exists() {
        #[cfg(target_os = "windows")]
        let out = silent_cmd("cmd")
            .args(["/C", "npm", "install", "--omit=dev", "--no-audit", "--no-fund"])
            .current_dir(&worker_dir)
            .output()
            .map_err(|e| format!("Installation playwright-core impossible (Node.js requis): {e}"))?;

        #[cfg(not(target_os = "windows"))]
        let out = silent_cmd("npm")
            .args(["install", "--omit=dev", "--no-audit", "--no-fund"])
            .current_dir(&worker_dir)
            .output()
            .map_err(|e| format!("Installation playwright-core impossible: {e}"))?;

        if !out.status.success() {
            return Err(format!(
                "Échec installation playwright-core : {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }

    Ok(worker_dir)
}

pub fn build_broll_plan_prompt(
    project_title: &str,
    full_script: &str,
    storyboard_json: &str,
    topic: &str,
) -> String {
    let script_excerpt: String = full_script.chars().take(5000).collect();
    format!(
        r#"Tu es le réalisateur B-roll de la chaîne YouTube francophone **marcodeur** (IA + Jeu Vidéo, affiliations TripoAI & ElevenLabs).

Analyse le script, le sujet et le storyboard ci-dessous, puis propose une **shotlist de B-roll filmables automatiquement dans un onglet navigateur 1920×1080** :
- `tripo` : démo sur `https://studio.tripo3d.ai/` (tape un prompt 3D précis, tourne autour du modèle).
- `elevenlabs` : démo sur `https://elevenlabs.io/app/speech-synthesis/text-to-speech` (tape une réplique courte du script).
- `web_scroll` : scroll cinématique sur un article, une doc ou la source mentionnée dans le sujet.
- `custom_url` : toute autre page web utile à montrer.

Projet : {project_title}
Sujet / sources : {topic}
Storyboard :
{storyboard_json}
Script :
{script_excerpt}

Réponds **UNIQUEMENT** avec un tableau JSON strict (aucun texte autour, pas de bloc ```json) :
[
  {{
    "id": "br1",
    "scene_id": "s1",
    "scene_label": "Hook",
    "title": "Titre court du B-roll",
    "target_type": "tripo",
    "url": "https://studio.tripo3d.ai/",
    "prompt_to_type": "Prompt précis à saisir dans l'outil (vide si web_scroll)",
    "duration_sec": 7,
    "notes": "Ce que ce plan doit montrer",
    "status": "pending",
    "clip_path": null
  }}
]
"#
    )
}

pub async fn open_login_browser(data_dir: PathBuf) -> Result<String, String> {
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let worker_dir = ensure_worker_ready(&data_dir)?;
        let profile_dir = data_dir.join("broll_profile");
        let job_path = worker_dir.join(format!("login_{}.json", Uuid::new_v4()));
        let job = json!({
            "mode": "login",
            "profileDir": profile_dir.to_string_lossy().to_string(),
        });
        std::fs::write(&job_path, serde_json::to_string(&job).unwrap())
            .map_err(|e| format!("Écriture job login: {e}"))?;

        let out = silent_cmd("node")
            .arg(worker_dir.join("capture.mjs"))
            .arg(&job_path)
            .output()
            .map_err(|e| format!("Lancement navigateur login impossible: {e}"))?;
        let _ = std::fs::remove_file(&job_path);

        if !out.status.success() {
            return Err(format!(
                "Navigateur login terminé en erreur : {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        Ok("Sessions TripoAI / ElevenLabs enregistrées dans ton profil Marcodeur Studio !".to_string())
    })
    .await
    .map_err(|e| format!("Tâche login interrompue: {e}"))?
}

pub async fn record_broll_shot(
    state: &AppState,
    project_id: String,
    shot: BrollShot,
    auto_click_generate: bool,
) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    let proj_dir = state.projects_dir.join(&project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;

    let shot_id_clone = shot.id.clone();
    let shot_clone = shot.clone();
    let proj_dir_clone = proj_dir.clone();

    let mp4_path = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let worker_dir = ensure_worker_ready(&data_dir)?;
        let profile_dir = data_dir.join("broll_profile");
        let temp_dir = proj_dir_clone.join("broll_tmp").join(&shot_id_clone);
        std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Création temp B-roll: {e}"))?;

        let job_path = worker_dir.join(format!("rec_{}.json", Uuid::new_v4()));
        let job = json!({
            "mode": "record",
            "profileDir": profile_dir.to_string_lossy().to_string(),
            "tempDir": temp_dir.to_string_lossy().to_string(),
            "autoClickGenerate": auto_click_generate,
            "shot": shot_clone,
        });
        std::fs::write(&job_path, serde_json::to_string(&job).unwrap())
            .map_err(|e| format!("Écriture job capture: {e}"))?;

        let out = silent_cmd("node")
            .arg(worker_dir.join("capture.mjs"))
            .arg(&job_path)
            .output()
            .map_err(|e| format!("Exécution worker B-roll impossible: {e}"))?;
        let _ = std::fs::remove_file(&job_path);

        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        if !out.status.success() {
            return Err(format!(
                "Capture B-roll échouée : {}",
                if !stderr.trim().is_empty() { stderr.trim() } else { stdout.trim() }
            ));
        }

        let webm_path = stdout
            .lines()
            .find_map(|l| l.strip_prefix("RESULT_VIDEO="))
            .map(|s| s.trim().to_string())
            .ok_or_else(|| "Le worker n'a renvoyé aucun chemin RESULT_VIDEO.".to_string())?;

        let clips_dir = proj_dir_clone.join("clips");
        std::fs::create_dir_all(&clips_dir).map_err(|e| format!("Création dossier clips: {e}"))?;
        let safe_id: String = shot_id_clone
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let safe_id = if safe_id.is_empty() { "shot" } else { &safe_id };
        let mp4_file = clips_dir.join(format!("broll_{safe_id}.mp4"));

        let ff = silent_cmd("ffmpeg")
            .args([
                "-y",
                "-i",
                &webm_path,
                "-vf",
                "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&mp4_file)
            .output()
            .map_err(|e| format!("FFmpeg conversion .webm -> .mp4 impossible: {e}"))?;

        let _ = std::fs::remove_dir_all(&temp_dir);

        if !ff.status.success() {
            return Err(format!(
                "Conversion FFmpeg échouée : {}",
                String::from_utf8_lossy(&ff.stderr).lines().last().unwrap_or("erreur")
            ));
        }
        Ok(mp4_file.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Tâche capture interrompue: {e}"))??;

    // Auto-import dans clips_json du projet pour Montage
    let clip_kind = match shot.target_type.as_str() {
        "tripo" => "CAPTURE_TRIPO",
        "elevenlabs" => "CAPTURE_ELEVENLABS",
        _ => "FACELESS_BROLL",
    };
    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        let current_json: String = conn
            .query_row(
                "SELECT clips_json FROM projects WHERE id = ?1",
                params![project_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "[]".to_string());
        let mut clips: Vec<ClipEntry> = serde_json::from_str(&current_json).unwrap_or_default();
        clips.push(ClipEntry {
            id: Uuid::new_v4().to_string(),
            label: format!("[Auto B-roll] {}", shot.title),
            original_path: mp4_path.clone(),
            proxy_path: None,
            kind: clip_kind.to_string(),
        });
        let updated_clips = serde_json::to_string(&clips).unwrap_or_else(|_| "[]".to_string());
        let now = Utc::now().to_rfc3339();
        let _ = conn.execute(
            "UPDATE projects SET clips_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![updated_clips, now, project_id],
        );
    }

    Ok(mp4_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_broll_plan_prompt_builder() {
        let p = build_broll_plan_prompt(
            "Créer un boss 3D",
            "On utilise TripoAI puis ElevenLabs.",
            r#"[{"id":"s1","label":"Hook"}]"#,
            "https://80.lv/article",
        );
        assert!(p.contains("Créer un boss 3D"));
        assert!(p.contains("studio.tripo3d.ai"));
        assert!(p.contains("elevenlabs.io"));
        assert!(p.contains("web_scroll"));
    }
}
