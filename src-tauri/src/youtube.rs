use crate::db::{get_setting, set_setting, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const SCOPE: &str = "https://www.googleapis.com/auth/youtube.upload";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YouTubeUploadRequest {
    pub project_id: String,
    pub video_path: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub privacy_status: String,
    pub notify_subscribers: bool,
    pub thumbnail_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YouTubeUploadResponse {
    pub video_id: String,
    pub watch_url: String,
    pub thumbnail_uploaded: bool,
}

pub fn get_auth_status(state: &AppState) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    let token = get_setting(&conn, "youtube_refresh_token")?;
    Ok(!token.trim().is_empty())
}

fn clean_secret(s: &str) -> String {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .to_string()
}

/// Extrait (client_id, client_secret) depuis un fichier Google Cloud `client_secret.json`
/// (compatible formats "installed" et "web").
pub fn parse_client_secret_json(raw: &str) -> Result<(String, String), String> {
    let val: Value =
        serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|e| format!("JSON Google OAuth invalide: {e}"))?;
    let section = val
        .get("installed")
        .or_else(|| val.get("web"))
        .ok_or_else(|| "Section 'installed' ou 'web' introuvable dans le JSON Google.".to_string())?;
    let client_id = section
        .get("client_id")
        .and_then(|v| v.as_str())
        .map(clean_secret)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Champ 'client_id' manquant.".to_string())?;
    let client_secret = section
        .get("client_secret")
        .and_then(|v| v.as_str())
        .map(clean_secret)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Champ 'client_secret' manquant.".to_string())?;
    Ok((client_id, client_secret))
}

pub fn import_client_secret_file(state: &AppState, path: &str) -> Result<String, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Lecture du fichier client_secret.json impossible: {e}"))?;
    let (client_id, client_secret) = parse_client_secret_json(&raw)?;
    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    set_setting(&conn, "youtube_client_id", &client_id)?;
    set_setting(&conn, "youtube_client_secret", &client_secret)?;
    Ok(client_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_client_secret_json() {
        let installed = r#"{"installed":{"client_id":"id-123.apps.googleusercontent.com","client_secret":"sec-abc"}}"#;
        let (cid, csec) = parse_client_secret_json(installed).expect("installed ok");
        assert_eq!(cid, "id-123.apps.googleusercontent.com");
        assert_eq!(csec, "sec-abc");

        let web = r#"{"web":{"client_id":"web-id","client_secret":"web-sec"}}"#;
        let (wid, wsec) = parse_client_secret_json(web).expect("web ok");
        assert_eq!(wid, "web-id");
        assert_eq!(wsec, "web-sec");

        assert!(parse_client_secret_json(r#"{"other":{}}"#).is_err());
    }

    #[test]
    fn test_build_oauth_url() {
        let url = build_oauth_url("123.apps.googleusercontent.com", "http://127.0.0.1:51234");
        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert!(url.contains("client_id=123.apps.googleusercontent.com"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A51234"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fyoutube.upload"));
        assert!(url.contains("access_type=offline"));
    }

    #[test]
    fn test_clean_secret_strips_bom() {
        assert_eq!(clean_secret("\u{feff} 225263898264-test \r\n"), "225263898264-test");
        assert_eq!(clean_secret("\u{feff}GOCSPX-secret\u{feff}"), "GOCSPX-secret");
    }
}

pub fn build_oauth_url(client_id: &str, redirect_uri: &str) -> String {
    let cid = clean_secret(client_id);
    format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent",
        urlencoding::encode(&cid),
        urlencoding::encode(redirect_uri),
        urlencoding::encode(SCOPE),
    )
}

fn resolve_oauth_credentials(state: &AppState) -> Result<(String, String), String> {
    let (db_id, db_secret) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        (
            get_setting(&conn, "youtube_client_id")?,
            get_setting(&conn, "youtube_client_secret")?,
        )
    };

    let db_id_clean = clean_secret(&db_id);
    let client_id = if !db_id_clean.is_empty() {
        db_id_clean
    } else {
        clean_secret(option_env!("MARCODEUR_YOUTUBE_CLIENT_ID").unwrap_or(""))
    };

    let db_secret_clean = clean_secret(&db_secret);
    let client_secret = if !db_secret_clean.is_empty() {
        db_secret_clean
    } else {
        clean_secret(option_env!("MARCODEUR_YOUTUBE_CLIENT_SECRET").unwrap_or(""))
    };

    if client_id.is_empty() || client_secret.is_empty() {
        return Err("Identifiants OAuth YouTube absents dans ce build.".to_string());
    }

    Ok((client_id, client_secret))
}

pub async fn start_oauth_flow(app: &AppHandle, state: &AppState) -> Result<String, String> {
    let (client_id, client_secret) = resolve_oauth_credentials(state)?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Port loopback local indisponible: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Lecture port loopback OAuth: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    listener
        .set_nonblocking(false)
        .map_err(|e| format!("Config socket OAuth: {e}"))?;

    let auth_url = build_oauth_url(&client_id, &redirect_uri);

    // Ouvre le navigateur nativement (ShellExecuteW sur Windows — zéro cmd.exe, zéro troncature sur '&')
    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| format!("Ouverture navigateur impossible: {e}"))?;

    let code = tokio::task::spawn_blocking(move || -> Result<String, String> {
        for _ in 0..5 {
            let (mut stream, _) = listener
                .accept()
                .map_err(|e| format!("Attente callback OAuth: {e}"))?;
            let mut buffer = [0u8; 4096];
            let n = stream
                .read(&mut buffer)
                .map_err(|e| format!("Lecture callback OAuth: {e}"))?;
            let req = String::from_utf8_lossy(&buffer[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("");

            // Ignore les requêtes secondaires type /favicon.ico
            if path.starts_with("/favicon") {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }

            let query = path.split('?').nth(1).unwrap_or("");
            let mut found_code = None;
            let mut found_error = None;
            for pair in query.split('&') {
                if let Some(val) = pair.strip_prefix("code=") {
                    found_code = Some(
                        urlencoding::decode(val)
                            .map(|c| c.into_owned())
                            .unwrap_or_else(|_| val.to_string()),
                    );
                } else if let Some(val) = pair.strip_prefix("error=") {
                    found_error = Some(
                        urlencoding::decode(val)
                            .map(|c| c.into_owned())
                            .unwrap_or_else(|_| val.to_string()),
                    );
                }
            }

            let html = if found_code.is_some() {
                "<html><body style='background:#09090b;color:#f4f4f5;font-family:sans-serif;text-align:center;padding:48px'><h1>Connexion YouTube réussie !</h1><p>Tu peux fermer cet onglet et revenir sur Marcodeur Studio.</p></body></html>"
            } else {
                "<html><body style='background:#09090b;color:#fca5a5;font-family:sans-serif;text-align:center;padding:48px'><h1>Connexion annulée</h1><p>Tu peux fermer cet onglet et réessayer dans Marcodeur Studio.</p></body></html>"
            };
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                html.len(),
                html
            );
            let _ = stream.write_all(response.as_bytes());
            if let Some(code) = found_code {
                return Ok(code);
            }
            if let Some(err) = found_error {
                return Err(format!("Autorisation Google refusée ({err})."));
            }
        }
        Err("Autorisation OAuth annulée ou sans code.".to_string())
    })
    .await
    .map_err(|e| format!("Tâche OAuth: {e}"))??;

    let client = reqwest::Client::new();
    let resp = client
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("code", code.as_str()),
            ("client_id", client_id.trim()),
            ("client_secret", client_secret.trim()),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|e| format!("Échange token OAuth: {e}"))?;

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Réponse token OAuth invalide: {e}"))?;

    let access_token = val
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("access_token absent: {val}"))?;

    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    set_setting(&conn, "youtube_access_token", access_token)?;
    if let Some(refresh_token) = val.get("refresh_token").and_then(|v| v.as_str()) {
        set_setting(&conn, "youtube_refresh_token", refresh_token)?;
    }

    Ok("Compte YouTube connecté avec succès !".to_string())
}

async fn refresh_access_token(state: &AppState) -> Result<String, String> {
    let (client_id, client_secret) = resolve_oauth_credentials(state)?;
    let refresh_token = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        get_setting(&conn, "youtube_refresh_token")?
    };
    if refresh_token.trim().is_empty() {
        return Err("Compte YouTube non connecté. Clique d'abord sur 'Connecter ma chaîne'.".to_string());
    }

    let client = reqwest::Client::new();
    let resp = client
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client_id.trim()),
            ("client_secret", client_secret.trim()),
            ("refresh_token", refresh_token.trim()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|e| format!("Refresh token YouTube: {e}"))?;

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("JSON refresh token: {e}"))?;
    let access_token = val
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Impossible de rafraîchir le token YouTube: {val}"))?
        .to_string();

    let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
    set_setting(&conn, "youtube_access_token", &access_token)?;
    Ok(access_token)
}

pub async fn upload_video(
    state: &AppState,
    req: YouTubeUploadRequest,
) -> Result<YouTubeUploadResponse, String> {
    let video_path = Path::new(&req.video_path);
    if !video_path.exists() {
        return Err(format!("Fichier vidéo introuvable : {}", req.video_path));
    }

    let video_bytes = std::fs::read(video_path)
        .map_err(|e| format!("Lecture vidéo impossible: {e}"))?;
    let access_token = refresh_access_token(state).await?;

    let notify = if req.notify_subscribers { "true" } else { "false" };
    let init_url = format!(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers={notify}"
    );

    let metadata = json!({
        "snippet": {
            "title": req.title,
            "description": req.description,
            "tags": req.tags,
            "categoryId": "28" // Science & Technology (parfait pour IA + Game Dev)
        },
        "status": {
            "privacyStatus": req.privacy_status,
            "selfDeclaredMadeForKids": false
        }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("Client HTTP YouTube: {e}"))?;

    let init_resp = client
        .post(&init_url)
        .bearer_auth(&access_token)
        .header("X-Upload-Content-Length", video_bytes.len().to_string())
        .header("X-Upload-Content-Type", "video/mp4")
        .json(&metadata)
        .send()
        .await
        .map_err(|e| format!("Init upload YouTube: {e}"))?;

    if !init_resp.status().is_success() {
        let status = init_resp.status();
        let body = init_resp.text().await.unwrap_or_default();
        return Err(format!("YouTube init ({status}): {body}"));
    }

    let upload_url = init_resp
        .headers()
        .get("location")
        .and_then(|h| h.to_str().ok())
        .ok_or_else(|| "Header Location absent dans la réponse YouTube resumable".to_string())?
        .to_string();

    let upload_resp = client
        .put(&upload_url)
        .header("Content-Type", "video/mp4")
        .body(video_bytes)
        .send()
        .await
        .map_err(|e| format!("Upload fichier vidéo YouTube: {e}"))?;

    if !upload_resp.status().is_success() {
        let status = upload_resp.status();
        let body = upload_resp.text().await.unwrap_or_default();
        return Err(format!("YouTube upload ({status}): {body}"));
    }

    let val: Value = upload_resp
        .json()
        .await
        .map_err(|e| format!("JSON réponse YouTube: {e}"))?;
    let video_id = val
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "ID vidéo YouTube manquant".to_string())?
        .to_string();

    let mut thumbnail_uploaded = false;
    if let Some(thumb_str) = &req.thumbnail_path {
        let tpath = Path::new(thumb_str);
        if tpath.exists() {
            if let Ok(bytes) = std::fs::read(tpath) {
                let thumb_url = format!(
                    "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={}&uploadType=media",
                    urlencoding::encode(&video_id)
                );
                let content_type = if thumb_str.to_lowercase().ends_with(".jpg")
                    || thumb_str.to_lowercase().ends_with(".jpeg")
                {
                    "image/jpeg"
                } else {
                    "image/png"
                };
                if let Ok(tr) = client
                    .post(&thumb_url)
                    .bearer_auth(&access_token)
                    .header("Content-Type", content_type)
                    .body(bytes)
                    .send()
                    .await
                {
                    thumbnail_uploaded = tr.status().is_success();
                }
            }
        }
    }

    Ok(YouTubeUploadResponse {
        watch_url: format!("https://youtu.be/{video_id}"),
        video_id,
        thumbnail_uploaded,
    })
}
