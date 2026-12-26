use crate::db::{get_setting, AppState};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WordTiming {
    pub word: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceoverResult {
    pub audio_path: String,
    pub words_json_path: String,
    pub word_count: usize,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElevenVoice {
    pub voice_id: String,
    pub name: String,
    pub category: String,
    pub preview_url: Option<String>,
}

/// Convertit l'alignement caractère par caractère renvoyé par ElevenLabs `/with-timestamps`
/// en tableau propre de timings mot-à-mot pour les sous-titres Remotion.
pub fn alignment_to_words(
    chars: &[String],
    starts: &[f64],
    ends: &[f64],
) -> Vec<WordTiming> {
    let mut words = Vec::new();
    let mut current_word = String::new();
    let mut word_start: Option<f64> = None;
    let mut word_end: f64 = 0.0;

    let len = chars.len().min(starts.len()).min(ends.len());
    for i in 0..len {
        let ch = &chars[i];
        if ch.trim().is_empty() {
            if !current_word.is_empty() {
                words.push(WordTiming {
                    word: current_word.clone(),
                    start: word_start.unwrap_or(0.0),
                    end: word_end,
                });
                current_word.clear();
                word_start = None;
            }
        } else {
            if word_start.is_none() {
                word_start = Some(starts[i]);
            }
            word_end = ends[i];
            current_word.push_str(ch);
        }
    }

    if !current_word.is_empty() {
        words.push(WordTiming {
            word: current_word,
            start: word_start.unwrap_or(0.0),
            end: word_end,
        });
    }

    words
}

/// Retire les marqueurs de scène type [CAPTURE_TRIPO] avant d'envoyer le texte à ElevenLabs
pub fn clean_script_for_tts(script: &str) -> String {
    script
        .lines()
        .filter(|line| {
            let t = line.trim();
            !(t.starts_with('[') && t.ends_with(']') && t.len() < 60)
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

pub async fn generate_voiceover(
    state: &AppState,
    project_id: &str,
    script_text: &str,
    voice_id_override: Option<String>,
) -> Result<VoiceoverResult, String> {
    let (api_key, default_voice, model_id) = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        (
            get_setting(&conn, "elevenlabs_api_key")?,
            get_setting(&conn, "elevenlabs_voice_id")?,
            get_setting(&conn, "elevenlabs_model_id")?,
        )
    };

    if api_key.trim().is_empty() {
        return Err("Clé API ElevenLabs manquante (ajoute-la dans Réglages).".to_string());
    }

    let voice_id = voice_id_override
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(default_voice);
    if voice_id.trim().is_empty() {
        return Err("Voice ID ElevenLabs manquant (ajoute-le dans Réglages ou dans l'onglet Audio).".to_string());
    }

    let clean_text = clean_script_for_tts(script_text);
    if clean_text.is_empty() {
        return Err("Le script voix off est vide.".to_string());
    }

    let model = if model_id.trim().is_empty() {
        "eleven_multilingual_v2".to_string()
    } else {
        model_id.trim().to_string()
    };

    let url = format!(
        "https://api.elevenlabs.io/v1/text-to-speech/{}/with-timestamps",
        urlencoding::encode(voice_id.trim())
    );

    let body = json!({
        "text": clean_text,
        "model_id": model,
        "voice_settings": {
            "stability": 0.45,
            "similarity_boost": 0.78
        }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;

    let resp = client
        .post(&url)
        .header("xi-api-key", api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Erreur réseau ElevenLabs: {e}"))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Réponse ElevenLabs invalide: {e}"))?;

    if !status.is_success() {
        let msg = val
            .pointer("/detail/message")
            .or_else(|| val.pointer("/detail"))
            .and_then(|v| v.as_str())
            .unwrap_or("Erreur inconnue");
        return Err(format!("ElevenLabs ({status}): {msg}"));
    }

    let audio_b64 = val
        .get("audio_base64")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "audio_base64 manquant dans la réponse ElevenLabs".to_string())?;
    let audio_bytes = BASE64
        .decode(audio_b64)
        .map_err(|e| format!("Décodage audio base64: {e}"))?;

    let chars: Vec<String> = val
        .pointer("/alignment/characters")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let starts: Vec<f64> = val
        .pointer("/alignment/character_start_times_seconds")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_f64()).collect())
        .unwrap_or_default();
    let ends: Vec<f64> = val
        .pointer("/alignment/character_end_times_seconds")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_f64()).collect())
        .unwrap_or_default();

    let words = alignment_to_words(&chars, &starts, &ends);
    let duration_sec = words.last().map(|w| w.end).unwrap_or(0.0);

    let proj_dir: PathBuf = state.projects_dir.join(project_id);
    std::fs::create_dir_all(&proj_dir).map_err(|e| format!("Création dossier projet: {e}"))?;

    let audio_path = proj_dir.join("voiceover.mp3");
    let words_path = proj_dir.join("words.json");

    std::fs::write(&audio_path, &audio_bytes).map_err(|e| format!("Écriture voiceover.mp3: {e}"))?;
    let words_json = serde_json::to_string_pretty(&words).map_err(|e| format!("JSON words: {e}"))?;
    std::fs::write(&words_path, words_json).map_err(|e| format!("Écriture words.json: {e}"))?;

    let audio_str = audio_path.to_string_lossy().to_string();
    let words_str = words_path.to_string_lossy().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        conn.execute(
            "UPDATE projects SET audio_path = ?1, words_json_path = ?2, status = 'audio_pret', updated_at = ?3 WHERE id = ?4",
            params![audio_str, words_str, now, project_id],
        )
        .map_err(|e| format!("Mise à jour projet audio: {e}"))?;
    }

    Ok(VoiceoverResult {
        audio_path: audio_str,
        words_json_path: words_str,
        word_count: words.len(),
        duration_sec,
    })
}

pub async fn generate_sfx(
    state: &AppState,
    project_id: &str,
    prompt: &str,
    duration_seconds: f32,
) -> Result<String, String> {
    let api_key = {
        let conn = state.db.lock().map_err(|_| "Verrou DB".to_string())?;
        get_setting(&conn, "elevenlabs_api_key")?
    };
    if api_key.trim().is_empty() {
        return Err("Clé API ElevenLabs manquante.".to_string());
    }

    let client = reqwest::Client::new();
    let resp = client
        .post("https://api.elevenlabs.io/v1/sound-generation")
        .header("xi-api-key", api_key.trim())
        .json(&json!({
            "text": prompt,
            "duration_seconds": duration_seconds.clamp(0.5, 22.0),
            "prompt_influence": 0.45
        }))
        .send()
        .await
        .map_err(|e| format!("Erreur réseau SFX ElevenLabs: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("ElevenLabs SFX ({status}): {body}"));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Lecture audio SFX: {e}"))?;
    let sfx_dir = state.projects_dir.join(project_id).join("sfx");
    std::fs::create_dir_all(&sfx_dir).map_err(|e| format!("Création dossier sfx: {e}"))?;
    let file_path = sfx_dir.join(format!("sfx_{}.mp3", Uuid::new_v4()));
    std::fs::write(&file_path, &bytes).map_err(|e| format!("Écriture SFX: {e}"))?;
    Ok(file_path.to_string_lossy().to_string())
}

pub async fn list_voices(api_key: &str) -> Result<Vec<ElevenVoice>, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("Clé API ElevenLabs manquante.".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Client HTTP: {e}"))?;
    let resp = client
        .get("https://api.elevenlabs.io/v1/voices")
        .header("xi-api-key", trimmed)
        .send()
        .await
        .map_err(|e| format!("Erreur réseau ElevenLabs: {e}"))?;
    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Réponse ElevenLabs invalide: {e}"))?;
    if !status.is_success() {
        let msg = val
            .pointer("/detail/message")
            .or_else(|| val.pointer("/detail"))
            .and_then(|v| v.as_str())
            .unwrap_or("Clé API refusée");
        return Err(format!("ElevenLabs ({status}): {msg}"));
    }
    let voices = val
        .get("voices")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    let voice_id = v.get("voice_id")?.as_str()?.to_string();
                    let name = v.get("name")?.as_str()?.to_string();
                    let category = v
                        .get("category")
                        .and_then(|c| c.as_str())
                        .unwrap_or("premade")
                        .to_string();
                    let preview_url = v
                        .get("preview_url")
                        .and_then(|p| p.as_str())
                        .map(|s| s.to_string());
                    Some(ElevenVoice {
                        voice_id,
                        name,
                        category,
                        preview_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(voices)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_alignment_to_words() {
        let chars: Vec<String> = vec!["S", "a", "l", "u", "t", " ", "I", "A"]
            .into_iter()
            .map(String::from)
            .collect();
        let starts = vec![0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.75];
        let ends = vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.75, 0.95];

        let words = alignment_to_words(&chars, &starts, &ends);
        assert_eq!(words.len(), 2);
        assert_eq!(words[0].word, "Salut");
        assert!((words[0].start - 0.0).abs() < 1e-6);
        assert!((words[0].end - 0.5).abs() < 1e-6);
        assert_eq!(words[1].word, "IA");
        assert!((words[1].start - 0.6).abs() < 1e-6);
        assert!((words[1].end - 0.95).abs() < 1e-6);
    }

    #[test]
    fn test_clean_script_for_tts() {
        let s = "[CAPTURE_TRIPO]\nBonjour tout le monde.\n[GAMEPLAY]\nVoici la démo.";
        assert_eq!(clean_script_for_tts(s), "Bonjour tout le monde.\nVoici la démo.");
    }
}
