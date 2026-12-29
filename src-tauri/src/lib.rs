mod broll_bot;
mod claude_cli;
mod db;
mod elevenlabs;
mod feeds;
mod gemini;
mod media;
mod skills;
mod youtube;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use db::{
    get_all_settings, get_setting, get_usage_summary, init_db, row_to_project, set_setting,
    AppState, IngestionLog, NewsItem, Project, Source, UsageSummary,
};
use elevenlabs::{ElevenVoice, VoiceoverResult};
use feeds::FetchReport;
use gemini::{
    build_revision_prompt, build_script_prompt, generate_image, generate_text, strip_json_fence,
    test_api_key, AiTextResponse, GeneratedImageResponse,
};
use media::{ClipEntry, OneClickRenderReport, PrepReport, RenderResult};
use rusqlite::params;
use skills::{build_ingestion_prompt, list_skills, read_skill, save_skill, seed_default_skills, SkillInfo};
use std::collections::HashMap;
use tauri::{Manager, State};
use uuid::Uuid;
use youtube::{YouTubeUploadRequest, YouTubeUploadResponse};

// --- Settings & Usage ---

#[tauri::command]
fn cmd_get_settings(state: State<'_, AppState>) -> Result<HashMap<String, String>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    get_all_settings(&conn)
}

#[tauri::command]
fn cmd_save_settings(
    state: State<'_, AppState>,
    settings: HashMap<String, String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    for (k, v) in settings {
        set_setting(&conn, &k, &v)?;
    }
    Ok(())
}

#[tauri::command]
fn cmd_get_usage_summary(state: State<'_, AppState>) -> Result<UsageSummary, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    get_usage_summary(&conn)
}

// --- Quick Connectors & .env Import ---

pub fn parse_env_content(content: &str) -> HashMap<String, String> {
    let mut mapped = HashMap::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((raw_key, raw_val)) = trimmed.split_once('=') else {
            continue;
        };
        let key = raw_key
            .trim()
            .strip_prefix("export ")
            .unwrap_or(raw_key.trim())
            .trim()
            .to_uppercase();
        let val = raw_val
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .to_string();
        if val.is_empty() {
            continue;
        }
        let target = match key.as_str() {
            "GEMINI_API_KEY" | "GOOGLE_API_KEY" => Some("gemini_api_key"),
            "ELEVENLABS_API_KEY" => Some("elevenlabs_api_key"),
            "ELEVENLABS_VOICE_ID" => Some("elevenlabs_voice_id"),
            "YOUTUBE_CLIENT_ID" => Some("youtube_client_id"),
            "YOUTUBE_CLIENT_SECRET" => Some("youtube_client_secret"),
            "AWS_REGION" => Some("aws_region"),
            "REMOTION_SERVE_URL" => Some("aws_serve_url"),
            "AFFILIATE_TRIPO_URL" => Some("affiliate_tripo_url"),
            "AFFILIATE_ELEVENLABS_URL" => Some("affiliate_elevenlabs_url"),
            _ => None,
        };
        if let Some(setting_key) = target {
            mapped.insert(setting_key.to_string(), val);
        }
    }
    mapped
}

#[tauri::command]
async fn cmd_test_gemini_key(
    state: State<'_, AppState>,
    api_key: String,
) -> Result<Vec<String>, String> {
    let models = test_api_key(&api_key).await?;
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    set_setting(&conn, "gemini_api_key", api_key.trim())?;
    Ok(models)
}

#[tauri::command]
async fn cmd_list_elevenlabs_voices(
    state: State<'_, AppState>,
    api_key_override: Option<String>,
) -> Result<Vec<ElevenVoice>, String> {
    let key = match api_key_override {
        Some(k) if !k.trim().is_empty() => k.trim().to_string(),
        _ => {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "elevenlabs_api_key")?
        }
    };
    let voices = elevenlabs::list_voices(&key).await?;
    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        set_setting(&conn, "elevenlabs_api_key", &key)?;
    }
    Ok(voices)
}

#[tauri::command]
fn cmd_import_youtube_json(state: State<'_, AppState>, path: String) -> Result<String, String> {
    youtube::import_client_secret_file(&state, &path)
}

#[tauri::command]
fn cmd_import_env_file(state: State<'_, AppState>, path: String) -> Result<Vec<String>, String> {
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Lecture .env impossible: {e}"))?;
    let parsed = parse_env_content(&content);
    let mut keys: Vec<String> = parsed.keys().cloned().collect();
    keys.sort();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    for (k, v) in parsed {
        set_setting(&conn, &k, &v)?;
    }
    Ok(keys)
}

#[tauri::command]
fn cmd_generate_colab_notebook(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<String, String> {
    media::generate_colab_notebook(&state, &project_id)
}

#[tauri::command]
fn cmd_run_remote_render_mode(
    state: State<'_, AppState>,
    project_id: String,
    mode: String,
) -> Result<RenderResult, String> {
    media::run_remote_render_mode(&state, &project_id, &mode)
}

#[tauri::command]
fn cmd_check_claude_cli() -> Result<claude_cli::ClaudeCliStatus, String> {
    claude_cli::check_claude_cli()
}

#[tauri::command]
async fn cmd_claude_login() -> Result<claude_cli::ClaudeCliStatus, String> {
    claude_cli::login_claude_cli().await
}

#[tauri::command]
fn cmd_build_3d_proposals_prompt(
    state: State<'_, AppState>,
    project_title: String,
    full_script: String,
    storyboard_json: String,
    target_scene_json: Option<String>,
) -> Result<String, String> {
    let skill_3d = read_skill(&state.skills_dir, "animations_3d")?;
    Ok(claude_cli::build_3d_proposals_prompt(
        &skill_3d,
        &project_title,
        &full_script,
        &storyboard_json,
        target_scene_json.as_deref(),
    ))
}

#[tauri::command]
async fn cmd_generate_3d_proposals(
    state: State<'_, AppState>,
    project_title: String,
    full_script: String,
    storyboard_json: String,
    target_scene_json: Option<String>,
    provider: String,
) -> Result<String, String> {
    let prompt = cmd_build_3d_proposals_prompt(
        state.clone(),
        project_title,
        full_script,
        storyboard_json,
        target_scene_json,
    )?;
    if provider == "gemini" {
        let resp = generate_text(&state, &prompt, 0.5).await?;
        Ok(strip_json_fence(&resp.text).to_string())
    } else {
        let model = {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "claude_cli_model")?
        };
        let raw = claude_cli::run_claude_prompt(prompt, Some(model)).await?;
        Ok(strip_json_fence(&raw).to_string())
    }
}

#[tauri::command]
fn cmd_build_3d_section_series_prompt(
    state: State<'_, AppState>,
    scene_json: String,
    beats_json: String,
) -> Result<String, String> {
    let skill_3d = read_skill(&state.skills_dir, "animations_3d")?;
    Ok(claude_cli::build_section_series_code_prompt(
        &skill_3d,
        &scene_json,
        &beats_json,
    ))
}

#[tauri::command]
async fn cmd_generate_3d_section_series_code(
    state: State<'_, AppState>,
    project_id: String,
    scene_id: String,
    scene_json: String,
    beats_json: String,
    provider: String,
) -> Result<Generated3DCode, String> {
    let prompt = cmd_build_3d_section_series_prompt(state.clone(), scene_json, beats_json)?;
    let raw = if provider == "gemini" {
        generate_text(&state, &prompt, 0.3).await?.text
    } else {
        let model = {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "claude_cli_model")?
        };
        claude_cli::run_claude_prompt(prompt, Some(model)).await?
    };

    let code = strip_code_fence(&raw);
    let saved_path =
        media::save_3d_animation_code(&state, &project_id, &format!("{scene_id}_Series"), "tsx", &code)?;
    Ok(Generated3DCode { code, saved_path })
}

#[tauri::command]
fn cmd_build_3d_code_prompt(
    state: State<'_, AppState>,
    scene_json: String,
    proposal_json: String,
    code_format: String,
) -> Result<String, String> {
    let skill_3d = read_skill(&state.skills_dir, "animations_3d")?;
    Ok(claude_cli::build_3d_code_prompt(
        &skill_3d,
        &scene_json,
        &proposal_json,
        &code_format,
    ))
}

#[derive(serde::Serialize)]
struct Generated3DCode {
    code: String,
    saved_path: String,
}

fn strip_code_fence(raw: &str) -> String {
    let t = raw.trim();
    if let Some(after_open) = t.strip_prefix("```") {
        let body = match after_open.find('\n') {
            Some(idx) => &after_open[idx + 1..],
            None => after_open,
        };
        body.trim_end().trim_end_matches("```").trim().to_string()
    } else {
        t.to_string()
    }
}

#[tauri::command]
async fn cmd_generate_3d_code(
    state: State<'_, AppState>,
    project_id: String,
    scene_id: String,
    scene_json: String,
    proposal_json: String,
    code_format: String,
    provider: String,
) -> Result<Generated3DCode, String> {
    let prompt = cmd_build_3d_code_prompt(state.clone(), scene_json, proposal_json, code_format.clone())?;
    let raw = if provider == "gemini" {
        generate_text(&state, &prompt, 0.3).await?.text
    } else {
        let model = {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "claude_cli_model")?
        };
        claude_cli::run_claude_prompt(prompt, Some(model)).await?
    };

    let code = strip_code_fence(&raw);
    let ext = if code_format == "blender-python" || code_format == "py" {
        "py"
    } else {
        "tsx"
    };
    let saved_path = media::save_3d_animation_code(&state, &project_id, &scene_id, ext, &code)?;
    Ok(Generated3DCode { code, saved_path })
}

#[tauri::command]
fn cmd_save_project_animations_3d(
    state: State<'_, AppState>,
    project_id: String,
    animations_3d_json: String,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "UPDATE projects SET animations_3d_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![animations_3d_json, now, project_id],
    )
    .map_err(|e| format!("Sauvegarde animations 3D: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn cmd_open_broll_login_browser(state: State<'_, AppState>) -> Result<String, String> {
    broll_bot::open_login_browser(state.data_dir.clone()).await
}

#[tauri::command]
fn cmd_build_broll_plan_prompt(
    project_title: String,
    full_script: String,
    storyboard_json: String,
    topic: String,
) -> String {
    broll_bot::build_broll_plan_prompt(&project_title, &full_script, &storyboard_json, &topic)
}

#[tauri::command]
async fn cmd_generate_broll_plan(
    state: State<'_, AppState>,
    project_title: String,
    full_script: String,
    storyboard_json: String,
    topic: String,
    provider: String,
) -> Result<String, String> {
    let prompt = broll_bot::build_broll_plan_prompt(
        &project_title,
        &full_script,
        &storyboard_json,
        &topic,
    );
    if provider == "gemini" {
        let resp = generate_text(&state, &prompt, 0.4).await?;
        Ok(strip_json_fence(&resp.text).to_string())
    } else {
        let model = {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            get_setting(&conn, "claude_cli_model")?
        };
        let raw = claude_cli::run_claude_prompt(prompt, Some(model)).await?;
        Ok(strip_json_fence(&raw).to_string())
    }
}

#[tauri::command]
fn cmd_save_project_broll_plan(
    state: State<'_, AppState>,
    project_id: String,
    broll_plan_json: String,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "UPDATE projects SET broll_plan_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![broll_plan_json, now, project_id],
    )
    .map_err(|e| format!("Sauvegarde plan B-roll: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn cmd_record_broll_shot(
    state: State<'_, AppState>,
    project_id: String,
    shot: broll_bot::BrollShot,
    auto_click_generate: bool,
) -> Result<String, String> {
    broll_bot::record_broll_shot(&state, project_id, shot, auto_click_generate).await
}

// --- Sources & News Radar ---

#[tauri::command]
fn cmd_list_sources(state: State<'_, AppState>) -> Result<Vec<Source>, String> {
    feeds::list_sources(&state)
}

#[tauri::command]
fn cmd_add_source(
    state: State<'_, AppState>,
    name: String,
    url: String,
    kind: String,
) -> Result<Source, String> {
    let id = Uuid::new_v4().to_string();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "INSERT INTO sources (id, name, url, kind, enabled) VALUES (?1, ?2, ?3, ?4, 1)",
        params![id, name.trim(), url.trim(), kind.trim()],
    )
    .map_err(|e| format!("Ajout source impossible: {e}"))?;
    Ok(Source {
        id,
        name: name.trim().to_string(),
        url: url.trim().to_string(),
        kind: kind.trim().to_string(),
        enabled: true,
    })
}

#[tauri::command]
fn cmd_delete_source(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute("DELETE FROM sources WHERE id = ?1", params![id])
        .map_err(|e| format!("Suppression source: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn cmd_fetch_news(state: State<'_, AppState>) -> Result<FetchReport, String> {
    feeds::fetch_all_sources(&state).await
}

#[tauri::command]
fn cmd_list_news(state: State<'_, AppState>, limit: Option<usize>) -> Result<Vec<NewsItem>, String> {
    feeds::list_news(&state, limit.unwrap_or(60))
}

#[tauri::command]
async fn cmd_analyze_news(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<usize, String> {
    feeds::analyze_news_batch(&state, limit.unwrap_or(12)).await
}

#[tauri::command]
fn cmd_build_news_analysis_prompt(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<String, String> {
    let (prompt, _) = feeds::build_unanalyzed_news_prompt(&state, limit.unwrap_or(12))?;
    Ok(prompt)
}

#[tauri::command]
fn cmd_apply_news_analysis(state: State<'_, AppState>, raw_json: String) -> Result<usize, String> {
    feeds::apply_news_analysis_json(&state, &raw_json)
}

// --- Skills & Ingestion ---

#[tauri::command]
fn cmd_list_skills(state: State<'_, AppState>) -> Result<Vec<SkillInfo>, String> {
    list_skills(&state.skills_dir)
}

#[tauri::command]
fn cmd_save_skill(
    state: State<'_, AppState>,
    skill_id: String,
    content: String,
) -> Result<(), String> {
    save_skill(&state.skills_dir, &skill_id, &content)
}

#[tauri::command]
fn cmd_build_ingestion_prompt(
    state: State<'_, AppState>,
    skill_id: String,
    raw_input: String,
) -> Result<String, String> {
    let current = read_skill(&state.skills_dir, &skill_id)?;
    Ok(build_ingestion_prompt(&skill_id, &current, &raw_input))
}

#[tauri::command]
async fn cmd_ingest_into_skill(
    state: State<'_, AppState>,
    skill_id: String,
    raw_input: String,
) -> Result<AiTextResponse, String> {
    let current = read_skill(&state.skills_dir, &skill_id)?;
    let prompt = build_ingestion_prompt(&skill_id, &current, &raw_input);
    let resp = generate_text(&state, &prompt, 0.3).await?;
    let cleaned = strip_json_fence(&resp.text).to_string();
    save_skill(&state.skills_dir, &skill_id, &cleaned)?;

    let log_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let summary: String = raw_input.chars().take(160).collect();
    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        conn.execute(
            "INSERT INTO ingestion_logs (id, target_skill, raw_input, distilled_summary, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![log_id, skill_id, raw_input, summary, now],
        )
        .map_err(|e| format!("Log ingestion: {e}"))?;
    }

    Ok(AiTextResponse {
        text: cleaned,
        ..resp
    })
}

#[tauri::command]
fn cmd_record_manual_ingestion(
    state: State<'_, AppState>,
    skill_id: String,
    raw_input: String,
    updated_markdown: String,
) -> Result<(), String> {
    let cleaned = strip_json_fence(&updated_markdown).to_string();
    save_skill(&state.skills_dir, &skill_id, &cleaned)?;
    let log_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let summary: String = raw_input.chars().take(160).collect();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "INSERT INTO ingestion_logs (id, target_skill, raw_input, distilled_summary, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![log_id, skill_id, raw_input, summary, now],
    )
    .map_err(|e| format!("Log ingestion manuelle: {e}"))?;
    Ok(())
}

#[tauri::command]
fn cmd_list_ingestion_logs(state: State<'_, AppState>) -> Result<Vec<IngestionLog>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, target_skill, raw_input, distilled_summary, created_at
             FROM ingestion_logs ORDER BY created_at DESC LIMIT 30",
        )
        .map_err(|e| format!("Prepare ingestion logs: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(IngestionLog {
                id: row.get(0)?,
                target_skill: row.get(1)?,
                raw_input: row.get(2)?,
                distilled_summary: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Query ingestion logs: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Row ingestion log: {e}"))?);
    }
    Ok(out)
}

// --- Projects & Script Studio ---

#[tauri::command]
fn cmd_list_projects(state: State<'_, AppState>) -> Result<Vec<Project>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, title, topic, status, script, storyboard_json, youtube_meta_json,
                    audio_path, words_json_path, clips_json, timeline_path, thumbnail_path,
                    created_at, updated_at, animations_3d_json, faceless_mode, broll_plan_json
             FROM projects ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Prepare projects: {e}"))?;
    let rows = stmt
        .query_map([], row_to_project)
        .map_err(|e| format!("Query projects: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Row project: {e}"))?);
    }
    Ok(out)
}

#[tauri::command]
fn cmd_create_project(
    state: State<'_, AppState>,
    title: String,
    topic: String,
) -> Result<Project, String> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "INSERT INTO projects (id, title, topic, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'brouillon', ?4, ?4)",
        params![id, title.trim(), topic.trim(), now],
    )
    .map_err(|e| format!("Création projet: {e}"))?;

    Ok(Project {
        id,
        title: title.trim().to_string(),
        topic: topic.trim().to_string(),
        status: "brouillon".to_string(),
        script: String::new(),
        storyboard_json: "[]".to_string(),
        youtube_meta_json: "{}".to_string(),
        audio_path: None,
        words_json_path: None,
        clips_json: "[]".to_string(),
        timeline_path: None,
        thumbnail_path: None,
        created_at: now.clone(),
        updated_at: now,
        animations_3d_json: "[]".to_string(),
        faceless_mode: false,
        broll_plan_json: "[]".to_string(),
    })
}

#[tauri::command]
fn cmd_update_project(
    state: State<'_, AppState>,
    id: String,
    title: String,
    topic: String,
    script: String,
    storyboard_json: String,
    youtube_meta_json: String,
    clips_json: String,
    thumbnail_path: Option<String>,
    faceless_mode: Option<bool>,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let faceless_int: Option<i64> = faceless_mode.map(|b| if b { 1 } else { 0 });
    conn.execute(
        "UPDATE projects
         SET title = ?1, topic = ?2, script = ?3, storyboard_json = ?4,
             youtube_meta_json = ?5, clips_json = ?6, thumbnail_path = ?7, updated_at = ?8,
             faceless_mode = COALESCE(?10, faceless_mode)
         WHERE id = ?9",
        params![
            title,
            topic,
            script,
            storyboard_json,
            youtube_meta_json,
            clips_json,
            thumbnail_path,
            now,
            id,
            faceless_int
        ],
    )
    .map_err(|e| format!("Mise à jour projet: {e}"))?;
    Ok(())
}

#[tauri::command]
fn cmd_set_project_faceless(
    state: State<'_, AppState>,
    project_id: String,
    faceless_mode: bool,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "UPDATE projects SET faceless_mode = ?1, updated_at = ?2 WHERE id = ?3",
        params![if faceless_mode { 1i64 } else { 0i64 }, now, project_id],
    )
    .map_err(|e| format!("Mise à jour mode Faceless: {e}"))?;
    Ok(())
}

#[tauri::command]
fn cmd_one_click_remote_render(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    primary_mode: String,
    preferred_gpu: String,
    auto_fallback: bool,
    fallback_mode: String,
) -> Result<OneClickRenderReport, String> {
    media::one_click_remote_render(
        &app,
        &state,
        &project_id,
        &primary_mode,
        &preferred_gpu,
        auto_fallback,
        &fallback_mode,
    )
}

#[tauri::command]
fn cmd_delete_project(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute("DELETE FROM projects WHERE id = ?1", params![id])
        .map_err(|e| format!("Suppression projet: {e}"))?;
    let _ = std::fs::remove_dir_all(state.projects_dir.join(id));
    Ok(())
}

#[tauri::command]
fn cmd_build_script_prompt(
    state: State<'_, AppState>,
    topic: String,
    angle_notes: String,
) -> Result<String, String> {
    let script_skill = read_skill(&state.skills_dir, "script")?;
    let (tripo_url, eleven_url) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        (
            get_setting(&conn, "affiliate_tripo_url")?,
            get_setting(&conn, "affiliate_elevenlabs_url")?,
        )
    };
    Ok(build_script_prompt(
        &script_skill,
        &topic,
        &angle_notes,
        &tripo_url,
        &eleven_url,
    ))
}

#[tauri::command]
async fn cmd_generate_script(
    state: State<'_, AppState>,
    topic: String,
    angle_notes: String,
) -> Result<AiTextResponse, String> {
    let prompt = cmd_build_script_prompt(state.clone(), topic, angle_notes)?;
    generate_text(&state, &prompt, 0.7).await
}

#[tauri::command]
fn cmd_build_revision_prompt(
    state: State<'_, AppState>,
    current_script: String,
    instruction: String,
) -> Result<String, String> {
    let script_skill = read_skill(&state.skills_dir, "script")?;
    Ok(build_revision_prompt(&script_skill, &current_script, &instruction))
}

#[tauri::command]
async fn cmd_revise_script(
    state: State<'_, AppState>,
    current_script: String,
    instruction: String,
) -> Result<AiTextResponse, String> {
    let prompt = cmd_build_revision_prompt(state.clone(), current_script, instruction)?;
    generate_text(&state, &prompt, 0.55).await
}

// --- ElevenLabs Audio ---

#[tauri::command]
async fn cmd_generate_voiceover(
    state: State<'_, AppState>,
    project_id: String,
    script_text: String,
    voice_id_override: Option<String>,
) -> Result<VoiceoverResult, String> {
    elevenlabs::generate_voiceover(&state, &project_id, &script_text, voice_id_override).await
}

#[tauri::command]
async fn cmd_generate_sfx(
    state: State<'_, AppState>,
    project_id: String,
    prompt: String,
    duration_seconds: f32,
) -> Result<String, String> {
    elevenlabs::generate_sfx(&state, &project_id, &prompt, duration_seconds).await
}

// --- Media, FFmpeg, Remotion & Remote Render ---

#[tauri::command]
fn cmd_add_clip_to_project(
    state: State<'_, AppState>,
    project_id: String,
    label: String,
    original_path: String,
    kind: String,
) -> Result<Vec<ClipEntry>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let current_json: String = conn
        .query_row(
            "SELECT clips_json FROM projects WHERE id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .map_err(|e| format!("Projet introuvable: {e}"))?;
    let mut clips: Vec<ClipEntry> = serde_json::from_str(&current_json).unwrap_or_default();
    clips.push(ClipEntry {
        id: Uuid::new_v4().to_string(),
        label,
        original_path,
        proxy_path: None,
        kind,
    });
    let updated = serde_json::to_string(&clips).unwrap_or_else(|_| "[]".to_string());
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE projects SET clips_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![updated, now, project_id],
    )
    .map_err(|e| format!("Sauvegarde clip: {e}"))?;
    Ok(clips)
}

#[tauri::command]
fn cmd_prepare_ffmpeg_assets(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<PrepReport, String> {
    media::prepare_ffmpeg_assets(&state, &project_id)
}

#[tauri::command]
fn cmd_export_remotion_timeline(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<String, String> {
    media::export_remotion_timeline(&state, &project_id)
}

#[tauri::command]
fn cmd_run_remote_render(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<RenderResult, String> {
    media::run_remote_render(&state, &project_id)
}

// --- Thumbnails ---

#[tauri::command]
async fn cmd_generate_thumbnail_bg(
    state: State<'_, AppState>,
    project_id: String,
    prompt: String,
) -> Result<GeneratedImageResponse, String> {
    let mini_skill = read_skill(&state.skills_dir, "miniatures")?;
    let enriched = format!(
        "16:9 YouTube thumbnail background artwork without any text, letters, or watermarks. Follow these visual rules:\n{mini_skill}\n\nScene:\n{prompt}"
    );
    let out_dir = state.projects_dir.join(&project_id).join("thumbnails");
    generate_image(&state, &enriched, &out_dir).await
}

#[tauri::command]
fn cmd_save_thumbnail_png(
    state: State<'_, AppState>,
    project_id: String,
    data_url: String,
) -> Result<String, String> {
    let b64 = data_url
        .split(',')
        .nth(1)
        .ok_or_else(|| "Format data URL invalide".to_string())?;
    let bytes = BASE64
        .decode(b64)
        .map_err(|e| format!("Décodage PNG miniature: {e}"))?;
    let dir = state.projects_dir.join(&project_id).join("thumbnails");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Création dossier thumbnails: {e}"))?;
    let file_path = dir.join("thumbnail_final.png");
    std::fs::write(&file_path, &bytes).map_err(|e| format!("Sauvegarde miniature: {e}"))?;
    let path_str = file_path.to_string_lossy().to_string();
    let now = Utc::now().to_rfc3339();
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    conn.execute(
        "UPDATE projects SET thumbnail_path = ?1, updated_at = ?2 WHERE id = ?3",
        params![path_str, now, project_id],
    )
    .map_err(|e| format!("Mise à jour thumbnail_path: {e}"))?;
    Ok(path_str)
}

#[tauri::command]
fn cmd_read_file_data_url(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Lecture fichier {path}: {e}"))?;
    let lower = path.to_lowercase();
    let mime = if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else {
        "image/png"
    };
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

// --- YouTube ---

#[tauri::command]
fn cmd_youtube_auth_status(state: State<'_, AppState>) -> Result<bool, String> {
    youtube::get_auth_status(&state)
}

#[tauri::command]
async fn cmd_youtube_connect(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    youtube::start_oauth_flow(&app, &state).await
}

#[tauri::command]
async fn cmd_youtube_upload(
    state: State<'_, AppState>,
    request: YouTubeUploadRequest,
) -> Result<YouTubeUploadResponse, String> {
    youtube::upload_video(&state, request).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::current_dir().unwrap().join("data"));
            let skills_dir = data_dir.join("skills");
            let projects_dir = data_dir.join("projects");

            let conn = init_db(&data_dir).expect("Initialisation SQLite");
            seed_default_skills(&skills_dir).expect("Initialisation skills par défaut");
            std::fs::create_dir_all(&projects_dir).expect("Création dossier projects");

            app.manage(AppState {
                db: std::sync::Mutex::new(conn),
                data_dir,
                skills_dir,
                projects_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cmd_get_settings,
            cmd_save_settings,
            cmd_get_usage_summary,
            cmd_test_gemini_key,
            cmd_list_elevenlabs_voices,
            cmd_import_youtube_json,
            cmd_import_env_file,
            cmd_generate_colab_notebook,
            cmd_run_remote_render_mode,
            cmd_check_claude_cli,
            cmd_claude_login,
            cmd_build_3d_proposals_prompt,
            cmd_generate_3d_proposals,
            cmd_build_3d_section_series_prompt,
            cmd_generate_3d_section_series_code,
            cmd_build_3d_code_prompt,
            cmd_generate_3d_code,
            cmd_save_project_animations_3d,
            cmd_open_broll_login_browser,
            cmd_build_broll_plan_prompt,
            cmd_generate_broll_plan,
            cmd_save_project_broll_plan,
            cmd_record_broll_shot,
            cmd_list_sources,
            cmd_add_source,
            cmd_delete_source,
            cmd_fetch_news,
            cmd_list_news,
            cmd_analyze_news,
            cmd_build_news_analysis_prompt,
            cmd_apply_news_analysis,
            cmd_list_skills,
            cmd_save_skill,
            cmd_build_ingestion_prompt,
            cmd_ingest_into_skill,
            cmd_record_manual_ingestion,
            cmd_list_ingestion_logs,
            cmd_list_projects,
            cmd_create_project,
            cmd_update_project,
            cmd_set_project_faceless,
            cmd_one_click_remote_render,
            cmd_delete_project,
            cmd_build_script_prompt,
            cmd_generate_script,
            cmd_build_revision_prompt,
            cmd_revise_script,
            cmd_generate_voiceover,
            cmd_generate_sfx,
            cmd_add_clip_to_project,
            cmd_prepare_ffmpeg_assets,
            cmd_export_remotion_timeline,
            cmd_run_remote_render,
            cmd_generate_thumbnail_bg,
            cmd_save_thumbnail_png,
            cmd_read_file_data_url,
            cmd_youtube_auth_status,
            cmd_youtube_connect,
            cmd_youtube_upload,
        ])
        .run(tauri::generate_context!())
        .expect("Erreur au lancement de Marcodeur Studio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_env_content() {
        let sample = r#"
# Commentaire
GEMINI_API_KEY="AIzaTestKey"
export ELEVENLABS_API_KEY='sk_test_123'
ELEVENLABS_VOICE_ID=voice_abc
AWS_REGION=eu-west-1
REMOTION_SERVE_URL=https://remotionlambda.example/index.html
UNRELATED_KEY=ignore_me
"#;
        let map = parse_env_content(sample);
        assert_eq!(map.get("gemini_api_key").map(String::as_str), Some("AIzaTestKey"));
        assert_eq!(map.get("elevenlabs_api_key").map(String::as_str), Some("sk_test_123"));
        assert_eq!(map.get("elevenlabs_voice_id").map(String::as_str), Some("voice_abc"));
        assert_eq!(map.get("aws_region").map(String::as_str), Some("eu-west-1"));
        assert_eq!(
            map.get("aws_serve_url").map(String::as_str),
            Some("https://remotionlambda.example/index.html")
        );
        assert!(!map.contains_key("unrelated_key"));
    }
}
