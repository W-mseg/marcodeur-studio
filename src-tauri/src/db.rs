use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub struct AppState {
    pub db: Mutex<Connection>,
    #[allow(dead_code)]
    pub data_dir: PathBuf,
    pub skills_dir: PathBuf,
    pub projects_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Source {
    pub id: String,
    pub name: String,
    pub url: String,
    pub kind: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewsItem {
    pub id: String,
    pub source_name: String,
    pub title: String,
    pub url: String,
    pub summary: String,
    pub published_at: String,
    pub ai_category: Option<String>,
    pub ai_score: Option<i64>,
    pub ai_angle: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub title: String,
    pub topic: String,
    pub status: String,
    pub script: String,
    pub storyboard_json: String,
    pub youtube_meta_json: String,
    pub audio_path: Option<String>,
    pub words_json_path: Option<String>,
    pub clips_json: String,
    pub timeline_path: Option<String>,
    pub thumbnail_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub animations_3d_json: String,
    pub faceless_mode: bool,
    pub broll_plan_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestionLog {
    pub id: String,
    pub target_skill: String,
    pub raw_input: String,
    pub distilled_summary: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageEntry {
    pub id: String,
    pub provider: String,
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub estimated_eur: f64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageSummary {
    pub month_eur: f64,
    pub budget_cap_eur: f64,
    pub calls_this_month: i64,
    pub recent: Vec<UsageEntry>,
}

pub fn init_db(data_dir: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("Création data_dir impossible: {e}"))?;
    let db_path = data_dir.join("marcodeur.db");
    let conn = Connection::open(&db_path).map_err(|e| format!("Ouverture SQLite impossible: {e}"))?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Configuration SQLite impossible: {e}"))?;
    create_schema(&conn)?;
    seed_defaults(&conn)?;
    Ok(conn)
}

#[cfg(test)]
pub fn init_memory_db() -> Result<Connection, String> {
    let conn = Connection::open_in_memory().map_err(|e| format!("SQLite mémoire: {e}"))?;
    create_schema(&conn)?;
    seed_defaults(&conn)?;
    Ok(conn)
}

fn create_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sources (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            url TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS news_items (
            id TEXT PRIMARY KEY,
            source_name TEXT NOT NULL,
            title TEXT NOT NULL,
            url TEXT NOT NULL UNIQUE,
            summary TEXT NOT NULL,
            published_at TEXT NOT NULL,
            ai_category TEXT,
            ai_score INTEGER,
            ai_angle TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            topic TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'brouillon',
            script TEXT NOT NULL DEFAULT '',
            storyboard_json TEXT NOT NULL DEFAULT '[]',
            youtube_meta_json TEXT NOT NULL DEFAULT '{}',
            audio_path TEXT,
            words_json_path TEXT,
            clips_json TEXT NOT NULL DEFAULT '[]',
            timeline_path TEXT,
            thumbnail_path TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            animations_3d_json TEXT NOT NULL DEFAULT '[]',
            faceless_mode INTEGER NOT NULL DEFAULT 0,
            broll_plan_json TEXT NOT NULL DEFAULT '[]'
        );

        CREATE TABLE IF NOT EXISTS ingestion_logs (
            id TEXT PRIMARY KEY,
            target_skill TEXT NOT NULL,
            raw_input TEXT NOT NULL,
            distilled_summary TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_logs (
            id TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            estimated_eur REAL NOT NULL DEFAULT 0.0,
            created_at TEXT NOT NULL
        );
        ",
    )
    .map_err(|e| format!("Création schéma SQLite: {e}"))?;

    // Migration douce pour les bases existantes sans colonne animations_3d_json / faceless_mode
    let _ = conn.execute(
        "ALTER TABLE projects ADD COLUMN animations_3d_json TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE projects ADD COLUMN faceless_mode INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE projects ADD COLUMN broll_plan_json TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    Ok(())
}

fn seed_defaults(conn: &Connection) -> Result<(), String> {
    let default_settings: &[(&str, &str)] = &[
        ("gemini_api_key", ""),
        ("gemini_model", "gemini-3.5-flash-lite"),
        ("gemini_image_model", "auto"),
        ("monthly_budget_eur", "5.00"),
        ("usd_to_eur", "0.92"),
        ("elevenlabs_api_key", ""),
        ("elevenlabs_voice_id", ""),
        ("elevenlabs_model_id", "eleven_multilingual_v2"),
        ("affiliate_tripo_url", "https://www.tripo3d.ai/ (remplace par ton lien affilié)"),
        ("affiliate_elevenlabs_url", "https://elevenlabs.io/ (remplace par ton lien affilié)"),
        ("remotion_dir", ""),
        ("render_mode", "colab"),
        ("preferred_gpu", "auto"),
        ("fallback_gpu_enabled", "true"),
        ("fallback_render_mode", "colab"),
        ("remote_render_cmd", "echo \"Configure ta commande GPU du pote dans Réglages: {project_dir} {timeline_path}\""),
        ("aws_region", "eu-west-3"),
        ("aws_serve_url", ""),
        ("aws_composition", "Main"),
        ("claude_cli_model", ""),
        ("youtube_client_id", ""),
        ("youtube_client_secret", ""),
        ("youtube_channel_name", "marcodeur"),
    ];

    for (k, v) in default_settings {
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?1, ?2)",
            params![k, v],
        )
        .map_err(|e| format!("Seed setting {k}: {e}"))?;
    }

    // Migration auto : remplace les anciens modèles Gemini 2.5 / Imagen 3 dépréciés
    conn.execute(
        "UPDATE settings SET value = 'gemini-3.5-flash-lite'
         WHERE key = 'gemini_model' AND value IN ('gemini-2.5-flash', 'gemini-2.5-flash-lite', '')",
        [],
    )
    .map_err(|e| format!("Migration gemini_model: {e}"))?;
    conn.execute(
        "UPDATE settings SET value = 'auto'
         WHERE key = 'gemini_image_model' AND value IN ('imagen-3.0-generate-002', 'imagen-3.0-generate-001', '')",
        [],
    )
    .map_err(|e| format!("Migration gemini_image_model: {e}"))?;

    let default_sources: &[(&str, &str, &str)] = &[
        ("80.lv (3D & Game Art)", "https://80.lv/feed/", "rss"),
        ("Game Developer", "https://www.gamedeveloper.com/rss.xml", "rss"),
        ("r/aigamedev (Reddit)", "https://www.reddit.com/r/aigamedev/hot.json?limit=15", "reddit"),
        ("r/gamedev (Reddit)", "https://www.reddit.com/r/gamedev/hot.json?limit=15", "reddit"),
        ("r/unrealengine (Reddit)", "https://www.reddit.com/r/unrealengine/hot.json?limit=10", "reddit"),
        ("r/Unity3D (Reddit)", "https://www.reddit.com/r/Unity3D/hot.json?limit=10", "reddit"),
    ];

    for (name, url, kind) in default_sources {
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT OR IGNORE INTO sources (id, name, url, kind, enabled) VALUES (?1, ?2, ?3, ?4, 1)",
            params![id, name, url, kind],
        )
        .map_err(|e| format!("Seed source {name}: {e}"))?;
    }

    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map(|opt| opt.unwrap_or_default())
    .map_err(|e| format!("Lecture setting {key}: {e}"))
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("Écriture setting {key}: {e}"))?;
    Ok(())
}

pub fn get_all_settings(conn: &Connection) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare("SELECT key, value FROM settings")
        .map_err(|e| format!("Prepare settings: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Query settings: {e}"))?;

    let mut map = HashMap::new();
    for r in rows {
        let (k, v) = r.map_err(|e| format!("Row setting: {e}"))?;
        map.insert(k, v);
    }
    Ok(map)
}

pub fn log_usage(
    conn: &Connection,
    provider: &str,
    model: &str,
    input_tokens: i64,
    output_tokens: i64,
    estimated_eur: f64,
) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO usage_logs (id, provider, model, input_tokens, output_tokens, estimated_eur, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, provider, model, input_tokens, output_tokens, estimated_eur, now],
    )
    .map_err(|e| format!("Log usage: {e}"))?;
    Ok(())
}

pub fn get_usage_summary(conn: &Connection) -> Result<UsageSummary, String> {
    let month_prefix = Utc::now().format("%Y-%m").to_string();
    let like_pattern = format!("{month_prefix}%");

    let (month_eur, calls_this_month): (f64, i64) = conn
        .query_row(
            "SELECT COALESCE(SUM(estimated_eur), 0.0), COUNT(*) FROM usage_logs WHERE created_at LIKE ?1",
            params![like_pattern],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("Calcul usage mensuel: {e}"))?;

    let budget_cap_eur = get_setting(conn, "monthly_budget_eur")?
        .parse::<f64>()
        .unwrap_or(5.0);

    let mut stmt = conn
        .prepare(
            "SELECT id, provider, model, input_tokens, output_tokens, estimated_eur, created_at
             FROM usage_logs ORDER BY created_at DESC LIMIT 20",
        )
        .map_err(|e| format!("Prepare recent usage: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(UsageEntry {
                id: row.get(0)?,
                provider: row.get(1)?,
                model: row.get(2)?,
                input_tokens: row.get(3)?,
                output_tokens: row.get(4)?,
                estimated_eur: row.get(5)?,
                created_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("Query recent usage: {e}"))?;

    let mut recent = Vec::new();
    for r in rows {
        recent.push(r.map_err(|e| format!("Row usage: {e}"))?);
    }

    Ok(UsageSummary {
        month_eur,
        budget_cap_eur,
        calls_this_month,
        recent,
    })
}

pub fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        title: row.get(1)?,
        topic: row.get(2)?,
        status: row.get(3)?,
        script: row.get(4)?,
        storyboard_json: row.get(5)?,
        youtube_meta_json: row.get(6)?,
        audio_path: row.get(7)?,
        words_json_path: row.get(8)?,
        clips_json: row.get(9)?,
        timeline_path: row.get(10)?,
        thumbnail_path: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        animations_3d_json: row.get(14).unwrap_or_else(|_| "[]".to_string()),
        faceless_mode: row.get::<_, i64>(15).unwrap_or(0) != 0,
        broll_plan_json: row.get(16).unwrap_or_else(|_| "[]".to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_init_memory_db_and_seeds() {
        let conn = init_memory_db().expect("DB mémoire doit s'initialiser");
        let model = get_setting(&conn, "gemini_model").expect("setting gemini_model");
        assert_eq!(model, "gemini-3.5-flash-lite");

        let source_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))
            .expect("count sources");
        assert!(source_count >= 5);

        log_usage(&conn, "gemini", "gemini-2.5-flash", 1000, 500, 0.002).expect("log_usage");
        let summary = get_usage_summary(&conn).expect("usage summary");
        assert_eq!(summary.calls_this_month, 1);
        assert!(summary.month_eur > 0.0);
    }
}
