use crate::db::{AppState, NewsItem, Source};
use crate::gemini::{build_news_analysis_prompt, generate_text, strip_json_fence};
use crate::skills::read_skill;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FetchReport {
    pub sources_checked: usize,
    pub new_items: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct AnalyzedNewsItem {
    id: String,
    category: String,
    score: i64,
    angle: String,
}

fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let clean = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    clean.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(s: &str, max: usize) -> String {
    let mut chars = s.chars();
    let collected: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

pub fn list_sources(state: &AppState) -> Result<Vec<Source>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, url, kind, enabled FROM sources ORDER BY name ASC")
        .map_err(|e| format!("Prepare sources: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Source {
                id: row.get(0)?,
                name: row.get(1)?,
                url: row.get(2)?,
                kind: row.get(3)?,
                enabled: row.get::<_, i64>(4)? != 0,
            })
        })
        .map_err(|e| format!("Query sources: {e}"))?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Row source: {e}"))?);
    }
    Ok(out)
}

pub fn list_news(state: &AppState, limit: usize) -> Result<Vec<NewsItem>, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, source_name, title, url, summary, published_at, ai_category, ai_score, ai_angle, created_at
             FROM news_items
             ORDER BY COALESCE(ai_score, -1) DESC, published_at DESC, created_at DESC
             LIMIT ?1",
        )
        .map_err(|e| format!("Prepare news: {e}"))?;
    let rows = stmt
        .query_map(params![limit as i64], |row| {
            Ok(NewsItem {
                id: row.get(0)?,
                source_name: row.get(1)?,
                title: row.get(2)?,
                url: row.get(3)?,
                summary: row.get(4)?,
                published_at: row.get(5)?,
                ai_category: row.get(6)?,
                ai_score: row.get(7)?,
                ai_angle: row.get(8)?,
                created_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("Query news: {e}"))?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Row news: {e}"))?);
    }
    Ok(out)
}

async fn fetch_single_source(client: &reqwest::Client, source: &Source) -> Result<Vec<(String, String, String, String, String)>, String> {
    let resp = client
        .get(&source.url)
        .header("User-Agent", "marcodeur-studio/0.1 (desktop youtube studio)")
        .send()
        .await
        .map_err(|e| format!("{}: {e}", source.name))?;

    if !resp.status().is_success() {
        return Err(format!("{} (HTTP {})", source.name, resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Lecture {}: {e}", source.name))?;

    let mut entries = Vec::new();

    if source.kind == "reddit" {
        let json: Value = serde_json::from_slice(&bytes)
            .map_err(|e| format!("JSON Reddit {}: {e}", source.name))?;
        if let Some(children) = json.pointer("/data/children").and_then(|v| v.as_array()) {
            for child in children.iter().take(15) {
                let data = &child["data"];
                if data["stickied"].as_bool().unwrap_or(false) {
                    continue;
                }
                let title = data["title"].as_str().unwrap_or("").trim().to_string();
                let permalink = data["permalink"].as_str().unwrap_or("");
                let url = if !permalink.is_empty() {
                    format!("https://www.reddit.com{permalink}")
                } else {
                    data["url"].as_str().unwrap_or("").to_string()
                };
                if title.is_empty() || url.is_empty() {
                    continue;
                }
                let selftext = data["selftext"].as_str().unwrap_or("");
                let score = data["score"].as_i64().unwrap_or(0);
                let summary = truncate_chars(
                    &format!("[{score} pts] {}", strip_html(selftext)),
                    360,
                );
                let created_utc = data["created_utc"].as_f64().unwrap_or(0.0) as i64;
                let published_at = chrono::DateTime::from_timestamp(created_utc, 0)
                    .map(|d| d.to_rfc3339())
                    .unwrap_or_else(|| Utc::now().to_rfc3339());
                entries.push((source.name.clone(), title, url, summary, published_at));
            }
        }
    } else {
        let feed = feed_rs::parser::parse(&bytes[..])
            .map_err(|e| format!("RSS {}: {e}", source.name))?;
        for entry in feed.entries.into_iter().take(15) {
            let title = entry
                .title
                .map(|t| strip_html(&t.content))
                .unwrap_or_default();
            let url = entry
                .links
                .first()
                .map(|l| l.href.clone())
                .unwrap_or_default();
            if title.is_empty() || url.is_empty() {
                continue;
            }
            let summary_raw = entry
                .summary
                .map(|s| s.content)
                .or_else(|| entry.content.and_then(|c| c.body))
                .unwrap_or_default();
            let summary = truncate_chars(&strip_html(&summary_raw), 360);
            let published_at = entry
                .published
                .or(entry.updated)
                .map(|d| d.to_rfc3339())
                .unwrap_or_else(|| Utc::now().to_rfc3339());
            entries.push((source.name.clone(), title, url, summary, published_at));
        }
    }

    Ok(entries)
}

pub async fn fetch_all_sources(state: &AppState) -> Result<FetchReport, String> {
    let sources: Vec<Source> = list_sources(state)?
        .into_iter()
        .filter(|s| s.enabled)
        .collect();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;

    let handles = sources
        .iter()
        .map(|s| fetch_single_source(&client, s));

    let results = futures::future::join_all(handles).await;
    let mut errors = Vec::new();
    let mut new_items = 0usize;
    let now = Utc::now().to_rfc3339();

    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    for res in results {
        match res {
            Ok(entries) => {
                for (source_name, title, url, summary, published_at) in entries {
                    let id = Uuid::new_v4().to_string();
                    let inserted = conn
                        .execute(
                            "INSERT OR IGNORE INTO news_items (id, source_name, title, url, summary, published_at, created_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                            params![id, source_name, title, url, summary, published_at, now],
                        )
                        .unwrap_or(0);
                    new_items += inserted;
                }
            }
            Err(err) => errors.push(err),
        }
    }

    Ok(FetchReport {
        sources_checked: sources.len(),
        new_items,
        errors,
    })
}

pub fn build_unanalyzed_news_prompt(state: &AppState, limit: usize) -> Result<(String, usize), String> {
    let veille_skill = read_skill(&state.skills_dir, "veille")?;
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, source_name, title, summary FROM news_items
             WHERE ai_score IS NULL
             ORDER BY published_at DESC, created_at DESC
             LIMIT ?1",
        )
        .map_err(|e| format!("Prepare unanalyzed news: {e}"))?;

    let rows = stmt
        .query_map(params![limit as i64], |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, String>(0)?,
                "source": row.get::<_, String>(1)?,
                "title": row.get::<_, String>(2)?,
                "summary": row.get::<_, String>(3)?
            }))
        })
        .map_err(|e| format!("Query unanalyzed news: {e}"))?;

    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("Row: {e}"))?);
    }
    let count = items.len();
    let json_str = serde_json::to_string_pretty(&items).unwrap_or_else(|_| "[]".to_string());
    Ok((build_news_analysis_prompt(&veille_skill, &json_str), count))
}

pub fn apply_news_analysis_json(state: &AppState, raw_json: &str) -> Result<usize, String> {
    let cleaned = strip_json_fence(raw_json);
    let parsed: Vec<AnalyzedNewsItem> = serde_json::from_str(cleaned)
        .map_err(|e| format!("JSON d'analyse invalide: {e}"))?;
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let mut updated = 0usize;
    for item in parsed {
        let score = item.score.clamp(0, 100);
        updated += conn
            .execute(
                "UPDATE news_items SET ai_category = ?1, ai_score = ?2, ai_angle = ?3 WHERE id = ?4",
                params![item.category, score, item.angle, item.id],
            )
            .unwrap_or(0);
    }
    Ok(updated)
}

pub async fn analyze_news_batch(state: &AppState, limit: usize) -> Result<usize, String> {
    let (prompt, count) = build_unanalyzed_news_prompt(state, limit)?;
    if count == 0 {
        return Ok(0);
    }
    let resp = generate_text(state, &prompt, 0.3).await?;
    apply_news_analysis_json(state, &resp.text)
}
