use crate::db::{get_setting, row_to_project, AppState, Project};
use crate::elevenlabs::WordTiming;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn silent_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipEntry {
    pub id: String,
    pub label: String,
    pub original_path: String,
    pub proxy_path: Option<String>,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrepReport {
    pub normalized_audio: Option<String>,
    pub proxies_created: usize,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderResult {
    pub command: String,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn load_project(state: &AppState, project_id: &str) -> Result<Project, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.query_row(
        "SELECT id, title, topic, status, script, storyboard_json, youtube_meta_json,
                audio_path, words_json_path, clips_json, timeline_path, thumbnail_path,
                created_at, updated_at, animations_3d_json
         FROM projects WHERE id = ?1",
        params![project_id],
        row_to_project,
    )
    .map_err(|e| format!("Projet introuvable ({project_id}): {e}"))
}

pub fn prepare_ffmpeg_assets(state: &AppState, project_id: &str) -> Result<PrepReport, String> {
    let project = load_project(state, project_id)?;
    let proj_dir = state.projects_dir.join(project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;
    let proxy_dir = proj_dir.join("proxies");
    std::fs::create_dir_all(&proxy_dir).map_err(|e| format!("Création dossier proxies: {e}"))?;

    let mut logs = Vec::new();
    let mut normalized_audio = None;

    if let Some(audio_str) = &project.audio_path {
        let src = Path::new(audio_str);
        if src.exists() {
            let out_audio = proj_dir.join("voiceover_norm.mp3");
            let status = silent_command("ffmpeg")
                .args([
                    "-y",
                    "-i",
                    audio_str,
                    "-af",
                    "loudnorm=I=-14:TP=-1.5:LRA=11",
                    "-ar",
                    "44100",
                    "-b:a",
                    "192k",
                ])
                .arg(&out_audio)
                .output();
            match status {
                Ok(out) if out.status.success() => {
                    let norm_str = out_audio.to_string_lossy().to_string();
                    logs.push(format!("Audio normalisé à -14 LUFS : {norm_str}"));
                    normalized_audio = Some(norm_str);
                }
                Ok(out) => {
                    logs.push(format!(
                        "Échec normalisation audio : {}",
                        String::from_utf8_lossy(&out.stderr)
                            .lines()
                            .last()
                            .unwrap_or("erreur ffmpeg")
                    ));
                }
                Err(e) => {
                    logs.push(format!("FFmpeg introuvable pour l'audio : {e}"));
                }
            }
        }
    }

    let mut clips: Vec<ClipEntry> = serde_json::from_str(&project.clips_json).unwrap_or_default();
    let mut proxies_created = 0usize;

    for clip in &mut clips {
        let src = Path::new(&clip.original_path);
        if !src.exists() {
            logs.push(format!("Clip manquant : {}", clip.original_path));
            continue;
        }
        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("clip");
        let proxy_file = proxy_dir.join(format!("{stem}_540p.mp4"));
        let out = silent_command("ffmpeg")
            .args([
                "-y",
                "-i",
                &clip.original_path,
                "-vf",
                "scale=-2:540",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                "28",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
            ])
            .arg(&proxy_file)
            .output();
        match out {
            Ok(res) if res.status.success() => {
                clip.proxy_path = Some(proxy_file.to_string_lossy().to_string());
                proxies_created += 1;
                logs.push(format!("Proxy 540p prêt : {}", clip.label));
            }
            Ok(res) => {
                logs.push(format!(
                    "Proxy échoué ({}) : {}",
                    clip.label,
                    String::from_utf8_lossy(&res.stderr)
                        .lines()
                        .last()
                        .unwrap_or("erreur ffmpeg")
                ));
            }
            Err(e) => logs.push(format!("FFmpeg introuvable pour les proxys : {e}")),
        }
    }

    let updated_clips_json = serde_json::to_string(&clips).unwrap_or_else(|_| "[]".to_string());
    let now = Utc::now().to_rfc3339();
    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        conn.execute(
            "UPDATE projects SET clips_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![updated_clips_json, now, project_id],
        )
        .map_err(|e| format!("Mise à jour clips: {e}"))?;
    }

    Ok(PrepReport {
        normalized_audio,
        proxies_created,
        logs,
    })
}

pub fn export_remotion_timeline(state: &AppState, project_id: &str) -> Result<String, String> {
    let project = load_project(state, project_id)?;
    let (tripo_url, eleven_url, remotion_dir) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        (
            get_setting(&conn, "affiliate_tripo_url")?,
            get_setting(&conn, "affiliate_elevenlabs_url")?,
            get_setting(&conn, "remotion_dir")?,
        )
    };

    let proj_dir = state.projects_dir.join(project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;

    let words: Vec<WordTiming> = project
        .words_json_path
        .as_deref()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let duration_sec = words.last().map(|w| w.end).unwrap_or(60.0);
    let storyboard: Value =
        serde_json::from_str(&project.storyboard_json).unwrap_or_else(|_| json!([]));
    let clips: Vec<ClipEntry> = serde_json::from_str(&project.clips_json).unwrap_or_default();
    let animations_3d: Value =
        serde_json::from_str(&project.animations_3d_json).unwrap_or_else(|_| json!([]));

    let norm_audio = proj_dir.join("voiceover_norm.mp3");
    let audio_for_timeline = if norm_audio.exists() {
        norm_audio.to_string_lossy().to_string()
    } else {
        project.audio_path.clone().unwrap_or_default()
    };

    let short_candidates: Vec<Value> = storyboard
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|s| s.get("shortCandidate").and_then(|b| b.as_bool()).unwrap_or(false))
                .cloned()
                .collect()
        })
        .unwrap_or_default();

    let timeline = json!({
        "schemaVersion": "1.0",
        "projectId": project.id,
        "title": project.title,
        "channel": "marcodeur",
        "fps": 30,
        "durationInSeconds": duration_sec,
        "formats": {
            "main": { "width": 1920, "height": 1080, "useProxiesLocally": true },
            "shorts": { "width": 1080, "height": 1920, "candidates": short_candidates }
        },
        "audio": {
            "voiceoverPath": audio_for_timeline,
            "targetLufs": -14,
            "words": words
        },
        "affiliates": {
            "tripoAi": tripo_url,
            "elevenLabs": eleven_url
        },
        "clips": clips,
        "storyboard": storyboard,
        "animations3d": animations_3d,
        "exportedAt": Utc::now().to_rfc3339()
    });

    let timeline_path = proj_dir.join("timeline.json");
    let pretty = serde_json::to_string_pretty(&timeline).map_err(|e| format!("JSON timeline: {e}"))?;
    std::fs::write(&timeline_path, &pretty)
        .map_err(|e| format!("Écriture timeline.json: {e}"))?;

    if !remotion_dir.trim().is_empty() {
        let target_dir = PathBuf::from(remotion_dir.trim());
        if target_dir.exists() {
            let target_file = target_dir.join("timeline.json");
            let _ = std::fs::write(&target_file, &pretty);
        }
    }

    let timeline_str = timeline_path.to_string_lossy().to_string();
    let now = Utc::now().to_rfc3339();
    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        conn.execute(
            "UPDATE projects SET timeline_path = ?1, status = 'pret_rendu', updated_at = ?2 WHERE id = ?3",
            params![timeline_str, now, project_id],
        )
        .map_err(|e| format!("Mise à jour timeline_path: {e}"))?;
    }

    Ok(timeline_str)
}

pub fn save_3d_animation_code(
    state: &AppState,
    project_id: &str,
    scene_id: &str,
    extension: &str,
    code: &str,
) -> Result<String, String> {
    let safe_id: String = scene_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let safe_id = if safe_id.is_empty() { "scene" } else { &safe_id };
    let ext = if extension == "py" { "py" } else { "tsx" };
    let filename = format!("Scene_{safe_id}.{ext}");

    let anim_dir = state.projects_dir.join(project_id).join("animations_3d");
    std::fs::create_dir_all(&anim_dir)
        .map_err(|e| format!("Création dossier animations_3d: {e}"))?;
    let file_path = anim_dir.join(&filename);
    std::fs::write(&file_path, code).map_err(|e| format!("Écriture fichier 3D: {e}"))?;

    if ext == "tsx" {
        let remotion_dir = {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "remotion_dir")?
        };
        if !remotion_dir.trim().is_empty() {
            let rem_anim_dir = PathBuf::from(remotion_dir.trim())
                .join("src")
                .join("animations_3d");
            if std::fs::create_dir_all(&rem_anim_dir).is_ok() {
                let _ = std::fs::write(rem_anim_dir.join(&filename), code);
            }
        }
    }

    Ok(file_path.to_string_lossy().to_string())
}

pub fn build_colab_notebook_json(project_title: &str, timeline_filename: &str) -> Value {
    json!({
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3"
            },
            "accelerator": "GPU"
        },
        "cells": [
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    format!("# Marcodeur Studio — Rendu GPU Colab\n"),
                    format!("**Projet :** {project_title}\n\n"),
                    "Active un runtime GPU (*Exécution → Modifier le type d'exécution → GPU T4*), puis lance les cellules dans l'ordre."
                ]
            },
            {
                "cell_type": "code",
                "execution_count": null,
                "metadata": {},
                "outputs": [],
                "source": [
                    "# 1. Vérifier GPU + installer Node 22 & FFmpeg\n",
                    "!nvidia-smi\n",
                    "!curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs ffmpeg\n",
                    "!node -v && ffmpeg -version | head -n 1"
                ]
            },
            {
                "cell_type": "code",
                "execution_count": null,
                "metadata": {},
                "outputs": [],
                "source": [
                    "# 2. Importer timeline.json + tes médias (ou monter Google Drive)\n",
                    "from google.colab import files\n",
                    "uploaded = files.upload()  # Upload timeline.json + zip Remotion/médias\n",
                    "!ls -la"
                ]
            },
            {
                "cell_type": "code",
                "execution_count": null,
                "metadata": {},
                "outputs": [],
                "source": [
                    "# 3. Rendu Remotion + encodage matériel FFmpeg NVENC\n",
                    format!("!npx remotion render Main raw_out.mp4 --props=\"{timeline_filename}\" --concurrency=100%\n"),
                    "!ffmpeg -y -i raw_out.mp4 -c:v h264_nvenc -preset p5 -cq 20 -c:a aac -b:a 192k final_marcodeur.mp4"
                ]
            },
            {
                "cell_type": "code",
                "execution_count": null,
                "metadata": {},
                "outputs": [],
                "source": [
                    "# 4. Télécharger le .mp4 final\n",
                    "from google.colab import files\n",
                    "files.download('final_marcodeur.mp4')"
                ]
            }
        ]
    })
}

pub fn generate_colab_notebook(state: &AppState, project_id: &str) -> Result<String, String> {
    let project = load_project(state, project_id)?;
    let proj_dir = state.projects_dir.join(project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;
    let nb_path = proj_dir.join("render_marcodeur_colab.ipynb");
    let nb = build_colab_notebook_json(&project.title, "timeline.json");
    let pretty = serde_json::to_string_pretty(&nb).map_err(|e| format!("JSON notebook: {e}"))?;
    std::fs::write(&nb_path, pretty).map_err(|e| format!("Écriture notebook Colab: {e}"))?;
    Ok(nb_path.to_string_lossy().to_string())
}

pub fn run_remote_render_mode(
    state: &AppState,
    project_id: &str,
    mode: &str,
) -> Result<RenderResult, String> {
    match mode {
        "aws_lambda" => {
            let project = load_project(state, project_id)?;
            let (aws_region, aws_serve_url, aws_composition, remotion_dir) = {
                let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
                (
                    get_setting(&conn, "aws_region")?,
                    get_setting(&conn, "aws_serve_url")?,
                    get_setting(&conn, "aws_composition")?,
                    get_setting(&conn, "remotion_dir")?,
                )
            };
            if aws_serve_url.trim().is_empty() {
                return Err("Serve URL Remotion Lambda manquante (configurer dans Connexions rapides → GPU Distant / AWS).".to_string());
            }
            let timeline_path = project.timeline_path.unwrap_or_default();
            if timeline_path.trim().is_empty() {
                return Err("Exporte d'abord timeline.json avant de lancer un rendu AWS Lambda.".to_string());
            }
            let region = if aws_region.trim().is_empty() {
                "eu-west-3"
            } else {
                aws_region.trim()
            };
            let comp = if aws_composition.trim().is_empty() {
                "Main"
            } else {
                aws_composition.trim()
            };
            let final_cmd = format!(
                "npx remotion lambda render \"{}\" \"{}\" --props=\"{}\" --region={}",
                aws_serve_url.trim(),
                comp,
                timeline_path,
                region
            );

            let work_dir = if !remotion_dir.trim().is_empty() && Path::new(remotion_dir.trim()).exists() {
                PathBuf::from(remotion_dir.trim())
            } else {
                state.projects_dir.join(project_id)
            };

            #[cfg(target_os = "windows")]
            let output = silent_command("powershell")
                .args(["-NoProfile", "-Command", &final_cmd])
                .current_dir(&work_dir)
                .output()
                .map_err(|e| format!("Lancement rendu AWS Lambda impossible: {e}"))?;

            #[cfg(not(target_os = "windows"))]
            let output = silent_command("sh")
                .args(["-c", &final_cmd])
                .current_dir(&work_dir)
                .output()
                .map_err(|e| format!("Lancement rendu AWS Lambda impossible: {e}"))?;

            Ok(RenderResult {
                command: final_cmd,
                exit_code: output.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&output.stdout).to_string(),
                stderr: String::from_utf8_lossy(&output.stderr).to_string(),
            })
        }
        _ => run_remote_render(state, project_id),
    }
}

pub fn run_remote_render(state: &AppState, project_id: &str) -> Result<RenderResult, String> {
    let project = load_project(state, project_id)?;
    let cmd_template = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        get_setting(&conn, "remote_render_cmd")?
    };

    if cmd_template.trim().is_empty() {
        return Err("Aucune commande de rendu GPU configurée dans Réglages.".to_string());
    }

    let proj_dir = state.projects_dir.join(project_id).to_string_lossy().to_string();
    let timeline_path = project.timeline_path.unwrap_or_default();
    let final_cmd = cmd_template
        .replace("{project_dir}", &proj_dir)
        .replace("{timeline_path}", &timeline_path)
        .replace("{project_id}", project_id);

    #[cfg(target_os = "windows")]
    let output = silent_command("powershell")
        .args(["-NoProfile", "-Command", &final_cmd])
        .output()
        .map_err(|e| format!("Lancement commande rendu impossible: {e}"))?;

    #[cfg(not(target_os = "windows"))]
    let output = silent_command("sh")
        .args(["-c", &final_cmd])
        .output()
        .map_err(|e| format!("Lancement commande rendu impossible: {e}"))?;

    Ok(RenderResult {
        command: final_cmd,
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_colab_notebook_json_structure() {
        let nb = build_colab_notebook_json("Test Boss 3D", "timeline.json");
        assert_eq!(nb["nbformat"], 4);
        assert_eq!(nb["metadata"]["accelerator"], "GPU");
        let cells = nb["cells"].as_array().expect("cells array");
        assert_eq!(cells.len(), 5);
        assert_eq!(cells[0]["cell_type"], "markdown");
        assert_eq!(cells[1]["cell_type"], "code");
    }
}
