use crate::db::{get_setting, get_usage_summary, log_usage, AppState};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTextResponse {
    pub text: String,
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub estimated_eur: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedImageResponse {
    pub path: String,
    pub data_url: String,
    pub model: String,
    pub estimated_eur: f64,
}

/// Estimation prudente en EUR basée sur les tarifs publics Google AI Studio (pay-as-you-go hors free tier)
pub fn estimate_text_cost_eur(model: &str, input_tokens: i64, output_tokens: i64, usd_to_eur: f64) -> f64 {
    let (in_per_m_usd, out_per_m_usd) = if model.contains("flash-lite") {
        (0.10, 0.40)
    } else if model.contains("pro") {
        (1.25, 10.0)
    } else {
        // gemini-2.5-flash par défaut
        (0.30, 2.50)
    };
    let usd = (input_tokens as f64 / 1_000_000.0) * in_per_m_usd
        + (output_tokens as f64 / 1_000_000.0) * out_per_m_usd;
    usd * usd_to_eur
}

pub async fn generate_text(state: &AppState, prompt: &str, temperature: f32) -> Result<AiTextResponse, String> {
    let (api_key, model, usd_to_eur, month_eur, budget_cap) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        let summary = get_usage_summary(&conn)?;
        (
            get_setting(&conn, "gemini_api_key")?,
            get_setting(&conn, "gemini_model")?,
            get_setting(&conn, "usd_to_eur")?.parse::<f64>().unwrap_or(0.92),
            summary.month_eur,
            summary.budget_cap_eur,
        )
    };

    if api_key.trim().is_empty() {
        return Err("Clé API Gemini manquante. Ajoute-la dans Réglages ou utilise le Mode 0 € (Copier le prompt).".to_string());
    }

    if budget_cap > 0.0 && month_eur >= budget_cap {
        return Err(format!(
            "Plafond mensuel atteint ({month_eur:.2} € / {budget_cap:.2} €). Utilise le Mode 0 € ou augmente le plafond dans Réglages."
        ));
    }

    let model_name = if model.trim().is_empty() {
        "gemini-3.5-flash-lite".to_string()
    } else {
        model.trim().to_string()
    };

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={}",
        urlencoding::encode(api_key.trim())
    );

    let body = json!({
        "contents": [
            {
                "parts": [
                    { "text": prompt }
                ]
            }
        ],
        "generationConfig": {
            "temperature": temperature
        }
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Erreur réseau Gemini: {e}"))?;

    let status = resp.status();
    let json_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Réponse JSON Gemini invalide: {e}"))?;

    if !status.is_success() {
        let msg = json_val
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("Erreur inconnue");
        return Err(format!("API Gemini ({status}): {msg}"));
    }

    let text = json_val
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if text.is_empty() {
        return Err("Gemini a renvoyé une réponse vide.".to_string());
    }

    let input_tokens = json_val
        .pointer("/usageMetadata/promptTokenCount")
        .and_then(|v| v.as_i64())
        .unwrap_or((prompt.len() / 4) as i64);
    let output_tokens = json_val
        .pointer("/usageMetadata/candidatesTokenCount")
        .and_then(|v| v.as_i64())
        .unwrap_or((text.len() / 4) as i64);

    let estimated_eur = estimate_text_cost_eur(&model_name, input_tokens, output_tokens, usd_to_eur);

    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        log_usage(&conn, "gemini", &model_name, input_tokens, output_tokens, estimated_eur)?;
    }

    Ok(AiTextResponse {
        text,
        model: model_name,
        input_tokens,
        output_tokens,
        estimated_eur,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImageMethod {
    GenerateContent,
    Predict,
}

fn image_model_priority(id: &str, method: &ImageMethod) -> u8 {
    if *method == ImageMethod::GenerateContent {
        if id.starts_with("gemini-3") && id.contains("image") {
            0
        } else if id.starts_with("gemini-2.5") && id.contains("image") {
            1
        } else if id.contains("flash") && id.contains("image") {
            2
        } else {
            3
        }
    } else if id.contains("imagen-4") && id.contains("fast") {
        4
    } else if id.contains("imagen-4") {
        5
    } else {
        6
    }
}

/// Détecte dynamiquement les modèles capables de générer des images depuis `ListModels`.
pub fn pick_image_candidates_from_models(models_json: &Value) -> Vec<(String, ImageMethod)> {
    let mut found: Vec<(u8, String, ImageMethod)> = Vec::new();
    if let Some(arr) = models_json.get("models").and_then(|v| v.as_array()) {
        for m in arr {
            let Some(full_name) = m.get("name").and_then(|n| n.as_str()) else {
                continue;
            };
            let id = full_name.strip_prefix("models/").unwrap_or(full_name);
            let methods: Vec<&str> = m
                .get("supportedGenerationMethods")
                .and_then(|v| v.as_array())
                .map(|list| list.iter().filter_map(|x| x.as_str()).collect())
                .unwrap_or_default();

            if id.contains("image") && methods.contains(&"generateContent") {
                let prio = image_model_priority(id, &ImageMethod::GenerateContent);
                found.push((prio, id.to_string(), ImageMethod::GenerateContent));
            } else if id.starts_with("imagen-") && methods.contains(&"predict") {
                let prio = image_model_priority(id, &ImageMethod::Predict);
                found.push((prio, id.to_string(), ImageMethod::Predict));
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));

    let mut out: Vec<(String, ImageMethod)> = Vec::new();
    for (_, id, method) in found {
        if !out.iter().any(|(existing, _)| existing == &id) {
            out.push((id, method));
        }
    }
    out
}

/// Extrait `(mime_type, base64)` depuis une réponse Gemini `:generateContent` multimodale.
pub fn extract_inline_image_b64(val: &Value) -> Option<(String, String)> {
    let parts = val.pointer("/candidates/0/content/parts")?.as_array()?;
    for part in parts {
        let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
        if let Some(data_obj) = inline {
            if let Some(b64) = data_obj.get("data").and_then(|v| v.as_str()) {
                if !b64.is_empty() {
                    let mime = data_obj
                        .get("mimeType")
                        .or_else(|| data_obj.get("mime_type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("image/png")
                        .to_string();
                    return Some((mime, b64.to_string()));
                }
            }
        }
    }
    None
}

pub async fn generate_image(
    state: &AppState,
    prompt: &str,
    out_dir: &Path,
) -> Result<GeneratedImageResponse, String> {
    let (api_key, image_model, usd_to_eur, month_eur, budget_cap) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        let summary = get_usage_summary(&conn)?;
        (
            get_setting(&conn, "gemini_api_key")?,
            get_setting(&conn, "gemini_image_model")?,
            get_setting(&conn, "usd_to_eur")?.parse::<f64>().unwrap_or(0.92),
            summary.month_eur,
            summary.budget_cap_eur,
        )
    };

    if api_key.trim().is_empty() {
        return Err("Clé API Gemini manquante. Ajoute-la dans Réglages ou importe ton propre visuel TripoAI / capture.".to_string());
    }

    if budget_cap > 0.0 && month_eur >= budget_cap {
        return Err(format!(
            "Plafond mensuel atteint ({month_eur:.2} € / {budget_cap:.2} €). Importe une image locale ou augmente le plafond."
        ));
    }

    let key = api_key.trim();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;

    // Construire la liste des modèles candidats (auto-découverte via ListModels)
    let mut candidates: Vec<(String, ImageMethod)> = Vec::new();
    let configured = image_model.trim();
    if !configured.is_empty()
        && configured != "auto"
        && configured != "imagen-3.0-generate-002"
        && configured != "imagen-3.0-generate-001"
    {
        let method = if configured.starts_with("imagen-") {
            ImageMethod::Predict
        } else {
            ImageMethod::GenerateContent
        };
        candidates.push((configured.to_string(), method));
    }

    let list_url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models?key={}",
        urlencoding::encode(key)
    );
    if let Ok(resp) = client.get(&list_url).send().await {
        if let Ok(models_json) = resp.json::<Value>().await {
            for cand in pick_image_candidates_from_models(&models_json) {
                if !candidates.iter().any(|(existing, _)| existing == &cand.0) {
                    candidates.push(cand);
                }
            }
        }
    }

    // Fallbacks connus si ListModels n'est pas joignable ou incomplet
    for (id, method) in [
        ("gemini-2.5-flash-image".to_string(), ImageMethod::GenerateContent),
        ("imagen-4.0-fast-generate-001".to_string(), ImageMethod::Predict),
        ("imagen-4.0-generate-001".to_string(), ImageMethod::Predict),
    ] {
        if !candidates.iter().any(|(existing, _)| existing == &id) {
            candidates.push((id, method));
        }
    }

    let mut last_error = String::new();
    for (model_name, method) in candidates {
        let (url, body) = match method {
            ImageMethod::GenerateContent => (
                format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={}",
                    urlencoding::encode(key)
                ),
                json!({
                    "contents": [{ "parts": [{ "text": prompt }] }],
                    "generationConfig": {
                        "responseModalities": ["TEXT", "IMAGE"]
                    }
                }),
            ),
            ImageMethod::Predict => (
                format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model_name}:predict?key={}",
                    urlencoding::encode(key)
                ),
                json!({
                    "instances": [{ "prompt": prompt }],
                    "parameters": {
                        "sampleCount": 1,
                        "aspectRatio": "16:9"
                    }
                }),
            ),
        };

        let resp = match client.post(&url).json(&body).send().await {
            Ok(r) => r,
            Err(e) => {
                last_error = format!("{model_name} (réseau): {e}");
                continue;
            }
        };
        let status = resp.status();
        let json_val: Value = match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                last_error = format!("{model_name} (JSON): {e}");
                continue;
            }
        };

        if !status.is_success() {
            let msg = json_val
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .unwrap_or("Erreur inconnue");
            last_error = format!("{model_name} ({status}): {msg}");
            continue;
        }

        let extracted = match method {
            ImageMethod::GenerateContent => extract_inline_image_b64(&json_val),
            ImageMethod::Predict => json_val
                .pointer("/predictions/0/bytesBase64Encoded")
                .and_then(|v| v.as_str())
                .map(|b| ("image/png".to_string(), b.to_string())),
        };

        let Some((mime, b64)) = extracted else {
            last_error = format!("{model_name}: réponse sans image.");
            continue;
        };

        let bytes = BASE64
            .decode(&b64)
            .map_err(|e| format!("Décodage base64 image ({model_name}): {e}"))?;

        let ext = if mime.contains("jpeg") || mime.contains("jpg") {
            "jpg"
        } else if mime.contains("webp") {
            "webp"
        } else {
            "png"
        };

        std::fs::create_dir_all(out_dir).map_err(|e| format!("Création dossier thumbnails: {e}"))?;
        let file_path = out_dir.join(format!("bg_{}.{ext}", Uuid::new_v4()));
        std::fs::write(&file_path, &bytes).map_err(|e| format!("Sauvegarde image: {e}"))?;

        let estimated_eur = 0.03 * usd_to_eur;
        {
            let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
            log_usage(&conn, "image_gen", &model_name, 0, 1, estimated_eur)?;
        }

        return Ok(GeneratedImageResponse {
            path: file_path.to_string_lossy().to_string(),
            data_url: format!("data:{mime};base64,{b64}"),
            model: model_name,
            estimated_eur,
        });
    }

    Err(format!(
        "Aucun modèle image Google disponible pour cette clé ({last_error}). Tu peux utiliser « Copier le prompt (0 €) » dans Gemini Web ou importer un rendu TripoAI local."
    ))
}

pub fn build_script_prompt(
    script_skill: &str,
    topic: &str,
    angle_notes: &str,
    tripo_url: &str,
    eleven_url: &str,
) -> String {
    format!(
        r#"Tu es le scénariste principal de la chaîne YouTube francophone **marcodeur** (IA + Jeu Vidéo).

Respecte strictement ce skill éditorial :
{script_skill}

---
Sujet / Actu de départ : {topic}
Notes / Angle souhaité : {angle_notes}
Lien affilié TripoAI : {tripo_url}
Lien affilié ElevenLabs : {eleven_url}

Produis un **JSON strict** (sans texte hors JSON) de la forme suivante :
{{
  "title": "Titre YouTube accrocheur",
  "altTitles": ["Variante 2", "Variante 3"],
  "script": "Script voix off complet prêt pour ElevenLabs, avec repères [CAPTURE_TRIPO], [CAPTURE_ELEVENLABS], [GAMEPLAY] sur des lignes séparées",
  "storyboard": [
    {{
      "id": "s1",
      "label": "Hook",
      "visualType": "GAMEPLAY",
      "narration": "Court extrait correspondant",
      "overlayText": "Texte court à l'écran",
      "affiliateTag": null,
      "shortCandidate": true
    }}
  ],
  "youtubeDescription": "Description SEO avec transparence affiliation et emplacements pour chapitres",
  "tags": ["ia jeu video", "tripoai", "elevenlabs", "gamedev"]
}}
"#
    )
}

pub fn build_news_analysis_prompt(veille_skill: &str, items_json: &str) -> String {
    format!(
        r#"Tu es l'éditeur en chef de la chaîne YouTube **marcodeur** (IA + Jeu Vidéo).

Applique ce skill de veille :
{veille_skill}

Voici une liste d'actualités au format JSON :
{items_json}

Analyse chaque actu et réponds **uniquement** avec un tableau JSON strict :
[
  {{
    "id": "l'id exact de l'actu",
    "category": "Tuto affiliable" | "News chaude" | "Polémique" | "Outil à tester",
    "score": 0,
    "angle": "1 phrase d'angle vidéo concret en français"
  }}
]
"#
    )
}

pub fn build_revision_prompt(script_skill: &str, current_script: &str, instruction: &str) -> String {
    format!(
        r#"Tu es le scénariste de **marcodeur**. Applique ce skill :
{script_skill}

Instruction de révision : {instruction}

Script actuel :
{current_script}

Réponds **uniquement** avec le script révisé complet (en français), sans commentaire autour.
"#
    )
}

/// Teste une clé API Google AI Studio et renvoie la liste des modèles Gemini disponibles
pub async fn test_api_key(api_key: &str) -> Result<Vec<String>, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("Clé API Gemini vide.".to_string());
    }
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models?key={}",
        urlencoding::encode(trimmed)
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Erreur réseau Google AI Studio: {e}"))?;
    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Réponse JSON invalide: {e}"))?;
    if !status.is_success() {
        let msg = val
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("Clé invalide ou refusée");
        return Err(format!("Clé Gemini refusée ({status}): {msg}"));
    }
    let mut models: Vec<String> = val
        .get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("name").and_then(|n| n.as_str()))
                .filter_map(|n| n.strip_prefix("models/"))
                .filter(|n| n.starts_with("gemini-") && !n.contains("embedding") && !n.contains("vision"))
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    models.dedup();
    if models.is_empty() {
        models.push("gemini-3.5-flash-lite".to_string());
    }
    Ok(models)
}

pub fn strip_json_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        rest.trim_end_matches("```").trim()
    } else if let Some(rest) = trimmed.strip_prefix("```") {
        rest.trim_end_matches("```").trim()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pick_image_candidates_and_extract() {
        let models = json!({
            "models": [
                { "name": "models/gemini-3.5-flash-lite", "supportedGenerationMethods": ["generateContent"] },
                { "name": "models/imagen-4.0-generate-001", "supportedGenerationMethods": ["predict"] },
                { "name": "models/imagen-4.0-fast-generate-001", "supportedGenerationMethods": ["predict"] },
                { "name": "models/gemini-2.5-flash-image", "supportedGenerationMethods": ["generateContent"] },
                { "name": "models/gemini-3.1-flash-image", "supportedGenerationMethods": ["generateContent"] }
            ]
        });
        let picked = pick_image_candidates_from_models(&models);
        assert_eq!(picked[0], ("gemini-3.1-flash-image".to_string(), ImageMethod::GenerateContent));
        assert_eq!(picked[1], ("gemini-2.5-flash-image".to_string(), ImageMethod::GenerateContent));
        assert_eq!(picked[2], ("imagen-4.0-fast-generate-001".to_string(), ImageMethod::Predict));
        assert_eq!(picked[3], ("imagen-4.0-generate-001".to_string(), ImageMethod::Predict));

        let resp = json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "text": "Voici l'image" },
                        { "inlineData": { "mimeType": "image/jpeg", "data": "QUJD" } }
                    ]
                }
            }]
        });
        let (mime, data) = extract_inline_image_b64(&resp).expect("inline image");
        assert_eq!(mime, "image/jpeg");
        assert_eq!(data, "QUJD");
    }
}
