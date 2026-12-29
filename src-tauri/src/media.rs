use crate::db::{get_setting, row_to_project, AppState, Project};
use crate::elevenlabs::WordTiming;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

pub const HOSTED_COLAB_URL: &str =
    "https://colab.research.google.com/github/W-mseg/marcodeur-studio/blob/main/colab/render_marcodeur.ipynb";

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OneClickRenderReport {
    pub timeline_path: String,
    pub bundle_zip_path: Option<String>,
    pub mode_used: String,
    pub gpu_used: String,
    pub used_fallback: bool,
    pub colab_url: Option<String>,
    pub exit_code: i32,
    pub logs: Vec<String>,
    pub stdout: String,
    pub stderr: String,
}

pub fn is_capture_or_facecam_kind(kind: &str) -> bool {
    let upper = kind.trim().to_uppercase();
    upper.starts_with("CAPTURE_") || upper.contains("FACECAM") || upper.contains("WEBCAM")
}

pub fn filter_clips_for_mode(clips: Vec<ClipEntry>, faceless_mode: bool) -> Vec<ClipEntry> {
    if !faceless_mode {
        return clips;
    }
    clips
        .into_iter()
        .filter(|c| !is_capture_or_facecam_kind(&c.kind))
        .collect()
}

pub fn transform_storyboard_for_faceless(storyboard: Value, faceless_mode: bool) -> Value {
    if !faceless_mode {
        return storyboard;
    }
    match storyboard {
        Value::Array(items) => Value::Array(
            items
                .into_iter()
                .map(|mut item| {
                    if let Some(obj) = item.as_object_mut() {
                        if let Some(vt) = obj.get("visualType").and_then(|v| v.as_str()) {
                            if is_capture_or_facecam_kind(vt) {
                                obj.insert(
                                    "visualType".to_string(),
                                    Value::String("ANIMATION_3D_OR_BROLL".to_string()),
                                );
                            }
                        }
                    }
                    item
                })
                .collect(),
        ),
        other => other,
    }
}

fn load_project(state: &AppState, project_id: &str) -> Result<Project, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.query_row(
        "SELECT id, title, topic, status, script, storyboard_json, youtube_meta_json,
                audio_path, words_json_path, clips_json, timeline_path, thumbnail_path,
                created_at, updated_at, animations_3d_json, faceless_mode, broll_plan_json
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
        if project.faceless_mode && is_capture_or_facecam_kind(&clip.kind) {
            logs.push(format!("Clip ignoré (Mode 100% Faceless) : {} [{}]", clip.label, clip.kind));
            continue;
        }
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
    let (tripo_url, eleven_url, remotion_dir, preferred_gpu, fallback_enabled, fallback_mode) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        (
            get_setting(&conn, "affiliate_tripo_url")?,
            get_setting(&conn, "affiliate_elevenlabs_url")?,
            get_setting(&conn, "remotion_dir")?,
            get_setting(&conn, "preferred_gpu")?,
            get_setting(&conn, "fallback_gpu_enabled")? != "false",
            get_setting(&conn, "fallback_render_mode")?,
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
    let raw_storyboard: Value =
        serde_json::from_str(&project.storyboard_json).unwrap_or_else(|_| json!([]));
    let storyboard = transform_storyboard_for_faceless(raw_storyboard, project.faceless_mode);
    let raw_clips: Vec<ClipEntry> = serde_json::from_str(&project.clips_json).unwrap_or_default();
    let clips = filter_clips_for_mode(raw_clips, project.faceless_mode);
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

    let visual_sources = if project.faceless_mode {
        json!(["BROLL", "ANIMATION_3D", "MOTION_GRAPHICS"])
    } else {
        json!(["CAPTURE_TRIPO", "CAPTURE_ELEVENLABS", "BROLL", "ANIMATION_3D", "MOTION_GRAPHICS"])
    };

    let timeline = json!({
        "schemaVersion": "1.1",
        "projectId": project.id,
        "title": project.title,
        "channel": "marcodeur",
        "facelessMode": project.faceless_mode,
        "renderRules": {
            "allowScreenCaptures": !project.faceless_mode,
            "allowFacecam": !project.faceless_mode,
            "visualSources": visual_sources
        },
        "gpuConfig": {
            "preferredGpu": preferred_gpu,
            "autoFallback": fallback_enabled,
            "fallbackMode": fallback_mode
        },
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

pub fn package_render_bundle(state: &AppState, project_id: &str) -> Result<String, String> {
    let proj_dir = state.projects_dir.join(project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;
    let zip_path = proj_dir.join("render_bundle.zip");

    let mut include_paths: Vec<String> = Vec::new();
    for name in ["timeline.json", "voiceover_norm.mp3", "voiceover.mp3", "words.json"] {
        let p = proj_dir.join(name);
        if p.exists() {
            include_paths.push(format!("'{}'", p.to_string_lossy().replace('\'', "''")));
        }
    }
    let anim_dir = proj_dir.join("animations_3d");
    if anim_dir.exists() {
        include_paths.push(format!("'{}'", anim_dir.to_string_lossy().replace('\'', "''")));
    }

    if include_paths.is_empty() {
        return Err("Aucun fichier à empaqueter dans render_bundle.zip.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let ps_cmd = format!(
            "Compress-Archive -Path {} -DestinationPath '{}' -Force",
            include_paths.join(","),
            zip_path.to_string_lossy().replace('\'', "''")
        );
        let out = silent_command("powershell")
            .args(["-NoProfile", "-Command", &ps_cmd])
            .output()
            .map_err(|e| format!("Création zip impossible: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "Échec création render_bundle.zip : {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut args = vec!["-r".to_string(), zip_path.to_string_lossy().to_string()];
        for name in ["timeline.json", "voiceover_norm.mp3", "voiceover.mp3", "words.json", "animations_3d"] {
            if proj_dir.join(name).exists() {
                args.push(name.to_string());
            }
        }
        let out = silent_command("zip")
            .current_dir(&proj_dir)
            .args(&args)
            .output()
            .map_err(|e| format!("Création zip impossible: {e}"))?;
        if !out.status.success() {
            return Err(format!("Échec zip: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
    }

    Ok(zip_path.to_string_lossy().to_string())
}

fn try_execute_mode(
    app: &AppHandle,
    state: &AppState,
    project_id: &str,
    mode: &str,
    preferred_gpu: &str,
    bundle_zip: Option<&str>,
    faceless_mode: bool,
    timeline_path: &str,
) -> Result<(i32, String, String, Option<String>), String> {
    match mode {
        "colab" => {
            app.opener()
                .open_url(HOSTED_COLAB_URL, None::<&str>)
                .map_err(|e| format!("Ouverture Colab impossible: {e}"))?;
            #[cfg(target_os = "windows")]
            if let Some(zip) = bundle_zip {
                let _ = silent_command("explorer")
                    .arg(format!("/select,{zip}"))
                    .spawn();
            }
            Ok((
                0,
                format!("Notebook hébergé ouvert dans ton navigateur : {HOSTED_COLAB_URL}\nBundle prêt : {}", bundle_zip.unwrap_or("")),
                String::new(),
                Some(HOSTED_COLAB_URL.to_string()),
            ))
        }
        "local_cpu" => {
            let proj_dir = state.projects_dir.join(project_id);
            let out_mp4 = proj_dir.join("final_local_cpu.mp4");
            let audio_norm = proj_dir.join("voiceover_norm.mp3");
            let audio_raw = proj_dir.join("voiceover.mp3");
            let audio = if audio_norm.exists() {
                audio_norm
            } else {
                audio_raw
            };
            if !audio.exists() {
                return Err("Aucun fichier voiceover.mp3 pour le rendu CPU de secours.".to_string());
            }
            let out = silent_command("ffmpeg")
                .args([
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=#09090b:s=1920x1080:r=30",
                    "-i",
                ])
                .arg(&audio)
                .args(["-shortest", "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-c:a", "aac", "-b:a", "192k"])
                .arg(&out_mp4)
                .output()
                .map_err(|e| format!("FFmpeg CPU fallback impossible: {e}"))?;
            Ok((
                out.status.code().unwrap_or(-1),
                format!("Rendu CPU de secours généré : {}", out_mp4.to_string_lossy()),
                String::from_utf8_lossy(&out.stderr).to_string(),
                None,
            ))
        }
        "friend_gpu" => {
            let cmd_template = {
                let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
                get_setting(&conn, "remote_render_cmd")?
            };
            if cmd_template.trim().is_empty() {
                return Err("Commande GPU du pote non configurée.".to_string());
            }
            let proj_dir = state.projects_dir.join(project_id).to_string_lossy().to_string();
            let final_cmd = cmd_template
                .replace("{project_dir}", &proj_dir)
                .replace("{timeline_path}", timeline_path)
                .replace("{project_id}", project_id)
                .replace("{gpu}", preferred_gpu)
                .replace("{bundle_zip}", bundle_zip.unwrap_or(""))
                .replace("{faceless}", if faceless_mode { "true" } else { "false" });
            #[cfg(target_os = "windows")]
            let out = silent_command("powershell")
                .args(["-NoProfile", "-Command", &final_cmd])
                .output()
                .map_err(|e| format!("Lancement GPU du pote impossible: {e}"))?;
            #[cfg(not(target_os = "windows"))]
            let out = silent_command("sh")
                .args(["-c", &final_cmd])
                .output()
                .map_err(|e| format!("Lancement GPU du pote impossible: {e}"))?;
            Ok((
                out.status.code().unwrap_or(-1),
                String::from_utf8_lossy(&out.stdout).to_string(),
                String::from_utf8_lossy(&out.stderr).to_string(),
                None,
            ))
        }
        _ => {
            let res = run_remote_render_mode(state, project_id, mode)?;
            Ok((res.exit_code, res.stdout, res.stderr, None))
        }
    }
}

pub fn one_click_remote_render(
    app: &AppHandle,
    state: &AppState,
    project_id: &str,
    primary_mode: &str,
    preferred_gpu: &str,
    auto_fallback: bool,
    fallback_mode: &str,
) -> Result<OneClickRenderReport, String> {
    let project = load_project(state, project_id)?;

    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        let _ = crate::db::set_setting(&conn, "render_mode", primary_mode);
        let _ = crate::db::set_setting(&conn, "preferred_gpu", preferred_gpu);
        let _ = crate::db::set_setting(
            &conn,
            "fallback_gpu_enabled",
            if auto_fallback { "true" } else { "false" },
        );
        let _ = crate::db::set_setting(&conn, "fallback_render_mode", fallback_mode);
    }

    let mut logs = Vec::new();
    if project.faceless_mode {
        logs.push("Mode 100 % FACELESS actif : toutes les captures écran / facecam sont exclues.".to_string());
    }

    // 1. FFmpeg prep
    let prep = prepare_ffmpeg_assets(state, project_id)?;
    logs.extend(prep.logs);

    // 2. Export timeline.json
    let timeline_path = export_remotion_timeline(state, project_id)?;
    logs.push(format!("timeline.json exporté : {timeline_path}"));

    // 3. Package render_bundle.zip
    let bundle_zip_path = match package_render_bundle(state, project_id) {
        Ok(p) => {
            logs.push(format!("Bundle prêt : {p}"));
            Some(p)
        }
        Err(e) => {
            logs.push(format!("Bundle zip ignoré : {e}"));
            None
        }
    };

    // 4. Primary mode execution
    let mut mode_used = primary_mode.to_string();
    let mut gpu_used = preferred_gpu.to_string();
    let mut used_fallback = false;
    let mut colab_url = None;
    let mut exit_code = -1;
    let mut stdout = String::new();
    let mut stderr;

    match try_execute_mode(
        app,
        state,
        project_id,
        primary_mode,
        preferred_gpu,
        bundle_zip_path.as_deref(),
        project.faceless_mode,
        &timeline_path,
    ) {
        Ok((code, out, err, url)) if code == 0 => {
            exit_code = code;
            stdout = out;
            stderr = err;
            colab_url = url;
            logs.push(format!("Rendu lancé avec succès ({primary_mode} / {preferred_gpu})."));
        }
        Ok((code, out, err, _)) => {
            exit_code = code;
            stdout = out;
            stderr = err;
            logs.push(format!("Échec {primary_mode} (code {code})."));
        }
        Err(e) => {
            stderr = e.clone();
            logs.push(format!("Moteur/GPU principal indisponible ({primary_mode}) : {e}"));
        }
    }

    // 5. Automatic fallback if unavailable
    if exit_code != 0 && auto_fallback && fallback_mode != primary_mode {
        logs.push(format!(
            "Bascule automatique vers le secours : {fallback_mode} (GPU auto / fallback)."
        ));
        match try_execute_mode(
            app,
            state,
            project_id,
            fallback_mode,
            "auto",
            bundle_zip_path.as_deref(),
            project.faceless_mode,
            &timeline_path,
        ) {
            Ok((code, out, err, url)) => {
                mode_used = fallback_mode.to_string();
                gpu_used = if fallback_mode == "local_cpu" {
                    "cpu".to_string()
                } else {
                    "auto".to_string()
                };
                used_fallback = true;
                colab_url = url;
                exit_code = code;
                stdout = out;
                stderr = err;
                logs.push(format!("Bascule réussie vers {fallback_mode} (code {code})."));
            }
            Err(e) => {
                logs.push(format!("Échec du secours {fallback_mode} : {e}"));
            }
        }
    }

    Ok(OneClickRenderReport {
        timeline_path,
        bundle_zip_path,
        mode_used,
        gpu_used,
        used_fallback,
        colab_url,
        exit_code,
        logs,
        stdout,
        stderr,
    })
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

    #[test]
    fn test_faceless_clip_filtering() {
        let clips = vec![
            ClipEntry {
                id: "1".into(),
                label: "tripo.mp4".into(),
                original_path: "a".into(),
                proxy_path: None,
                kind: "CAPTURE_TRIPO".into(),
            },
            ClipEntry {
                id: "2".into(),
                label: "face.mp4".into(),
                original_path: "b".into(),
                proxy_path: None,
                kind: "FACECAM".into(),
            },
            ClipEntry {
                id: "3".into(),
                label: "broll.mp4".into(),
                original_path: "c".into(),
                proxy_path: None,
                kind: "FACELESS_BROLL".into(),
            },
            ClipEntry {
                id: "4".into(),
                label: "game.mp4".into(),
                original_path: "d".into(),
                proxy_path: None,
                kind: "GAMEPLAY".into(),
            },
        ];

        assert_eq!(filter_clips_for_mode(clips.clone(), false).len(), 4);
        let filtered = filter_clips_for_mode(clips, true);
        assert_eq!(filtered.len(), 2);
        assert_eq!(filtered[0].id, "3");
        assert_eq!(filtered[1].id, "4");

        let sb = json!([
            { "id": "s1", "visualType": "CAPTURE_TRIPO" },
            { "id": "s2", "visualType": "GAMEPLAY" }
        ]);
        let tf = transform_storyboard_for_faceless(sb, true);
        assert_eq!(tf[0]["visualType"], "ANIMATION_3D_OR_BROLL");
        assert_eq!(tf[1]["visualType"], "GAMEPLAY");
    }
}
