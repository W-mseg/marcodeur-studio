use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudeCliStatus {
    pub installed: bool,
    pub version: String,
    pub logged_in: bool,
    pub auth_method: String,
}

fn claude_command() -> Command {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "claude"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new("claude")
    }
}

/// Extrait `(logged_in, auth_method)` depuis la sortie JSON de `claude auth status`.
pub fn parse_auth_status_json(raw: &str) -> (bool, String) {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        let logged_in = val
            .get("loggedIn")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let auth_method = val
            .get("authMethod")
            .and_then(|v| v.as_str())
            .unwrap_or("none")
            .to_string();
        return (logged_in, auth_method);
    }
    (false, "none".to_string())
}

/// Vérifie la présence du CLI Claude Code ET l'état de la session OAuth (sans terminal).
pub fn check_claude_cli() -> Result<ClaudeCliStatus, String> {
    let ver_out = claude_command()
        .arg("--version")
        .output()
        .map_err(|e| format!("Claude CLI introuvable : {e}"))?;

    if !ver_out.status.success() {
        let stderr = String::from_utf8_lossy(&ver_out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Claude CLI a renvoyé une erreur.".to_string()
        } else {
            stderr
        });
    }

    let version = String::from_utf8_lossy(&ver_out.stdout).trim().to_string();
    let version = if version.is_empty() {
        "Claude CLI".to_string()
    } else {
        version
    };

    let status_out = claude_command().args(["auth", "status"]).output();
    let (logged_in, auth_method) = match status_out {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let parsed = parse_auth_status_json(&stdout);
            if parsed.0 {
                parsed
            } else {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stdout.trim().is_empty() && !stderr.trim().is_empty() {
                    parse_auth_status_json(&stderr)
                } else {
                    parsed
                }
            }
        }
        Err(_) => (false, "none".to_string()),
    };

    Ok(ClaudeCliStatus {
        installed: true,
        version,
        logged_in,
        auth_method,
    })
}

/// Lance `claude auth login` (ouvre le navigateur pour renouveler la session OAuth)
/// et renvoie le statut mis à jour.
pub async fn login_claude_cli() -> Result<ClaudeCliStatus, String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let out = claude_command()
            .args(["auth", "login"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("Impossible de lancer `claude auth login` : {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !err.is_empty() { err } else { stdout };
            return Err(format!("Connexion Claude CLI échouée : {detail}"));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Tâche login Claude interrompue : {e}"))??;

    check_claude_cli()
}

/// Exécute un prompt en mode headless via l'abonnement Claude Code (`claude -p --output-format text`)
/// en passant le prompt par `stdin` pour éviter toute limite de longueur de ligne Windows.
pub async fn run_claude_prompt(
    prompt: String,
    model_override: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut cmd = claude_command();
        cmd.args(["-p", "--output-format", "text"]);
        if let Some(m) = model_override.filter(|s| !s.trim().is_empty()) {
            cmd.args(["--model", m.trim()]);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Impossible de lancer Claude CLI : {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(prompt.as_bytes())
                .map_err(|e| format!("Erreur d'écriture stdin vers Claude CLI : {e}"))?;
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("Erreur d'exécution Claude CLI : {e}"))?;

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let out = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !err.is_empty() { err } else { out };
            return Err(format!(
                "Claude CLI ({}): {}",
                output.status.code().unwrap_or(-1),
                detail
            ));
        }

        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if text.is_empty() {
            return Err("Claude CLI a renvoyé une réponse vide.".to_string());
        }
        Ok(text)
    })
    .await
    .map_err(|e| format!("Tâche Claude CLI interrompue : {e}"))?
}

pub fn build_3d_proposals_prompt(
    skill_3d: &str,
    project_title: &str,
    full_script: &str,
    storyboard_json: &str,
    target_scene_json: Option<&str>,
) -> String {
    let scope_block = if let Some(scene) = target_scene_json.filter(|s| !s.trim().is_empty()) {
        format!(
            r#"Section ciblée UNIQUEMENT (ne génère des plans que pour cette section) :
{scene}"#
        )
    } else {
        format!(
            r#"Storyboard complet (génère les micro-plans 3D pour CHAQUE section) :
{storyboard_json}"#
        )
    };

    let script_excerpt = if full_script.trim().is_empty() {
        "(Aucun script complet fourni — base-toi sur le storyboard.)".to_string()
    } else {
        full_script.chars().take(6000).collect()
    };

    format!(
        r#"Tu es le directeur artistique et technique 3D de la chaîne YouTube francophone **marcodeur** (IA + Jeu Vidéo, affiliations TripoAI & ElevenLabs).

Applique strictement ce skill 3D :
{skill_3d}

---
Projet vidéo : {project_title}
Script voix off (référence pour extraire les arguments / morceaux de phrase exacts) :
{script_excerpt}

---
{scope_block}

## Règle de rythme IMPÉRATIVE (ANTI-ENNUI)
Une section de storyboard est souvent longue (30s à 3 min) : **une seule animation de 5s ne suffit JAMAIS.**
Découpe chaque section en **plusieurs micro-animations 3D (beats) de 4 à 8 secondes chacune**, à raison de **1 plan 3D par morceau de phrase ou argument clé** :
- Un hook court (15s) → **2 à 3 plans**.
- Une section d'analyse / démo (1 à 3 min) → **5 à 10 plans** (au moins 4–6 plans minimum si le texte est dense).
- Chaque plan doit citer le **morceau de phrase exact (`spokenExcerpt`)** qu'il illustre, avec une **transition claire** vers le plan suivant pour maintenir la rétention.

Réponds **UNIQUEMENT** avec un tableau JSON strict (aucun texte avant ni après, pas de bloc ```json) :
[
  {{
    "beatId": "s1_b1",
    "sceneId": "s1",
    "sceneLabel": "Hook",
    "beatIndex": 1,
    "spokenExcerpt": "Morceau de phrase / argument exact prononcé pendant ce plan (8-20 mots)",
    "conceptTitle": "Titre court et visuel de la micro-animation",
    "engine": "remotion-three",
    "durationSec": 5,
    "transition": "Zoom cut rapide / whip pan léger",
    "cameraMove": "Travelling avant lent + orbit 15°",
    "lighting": "Rim light cyan #22d3ee + key violet #8b5cf6 sur fond sombre #09090b",
    "tripoAssetIdea": "Prompt court d'asset 3D à générer sur TripoAI (ou 'Aucun — géométrie procédurale')",
    "promptDetails": "Description technique précise de ce beat (action principale, easing, HUD/texte 3D, effet visuel)"
  }}
]

Valeurs autorisées pour `engine` :
- `remotion-three` (composant déterministe `@remotion/three` + `@react-three/fiber`)
- `tripo-glb-showcase` (mise en scène d'un modèle `.glb` généré par TripoAI dans Remotion Three.js)
- `blender-python` (script Blender `bpy` pour un plan cinématique lourd)
"#
    )
}

pub fn build_3d_code_prompt(
    skill_3d: &str,
    scene_json: &str,
    proposal_json: &str,
    code_format: &str,
) -> String {
    let format_instructions = if code_format == "blender-python" || code_format == "py" {
        r#"Génère un script **Python Blender (`bpy`)** complet, propre et exécutable en ligne de commande (`blender --background --python script.py`).
Règles :
- Nettoyer la scène par défaut avant de créer les objets.
- Configurer la caméra, les lumières (palette sombre violet/cyan marcodeur), l'animation par keyframes et les matériaux Principled BSDF.
- Prévoir l'import optionnel d'un `.glb` TripoAI via une constante `TRIPO_GLB_PATH = None`.
- Réponds **UNIQUEMENT** avec le code Python brut (aucun texte d'explication, pas de ```python)."#
    } else {
        r#"Génère un composant **TypeScript / React (`@remotion/three` + `@react-three/fiber` + `three`)** prêt à être importé dans Remotion.
Règles strictes :
- **100 % déterministe** : pilote TOUTES les animations via `useCurrentFrame()`, `useVideoConfig()`, `interpolate()` et `spring()` (JAMAIS `useFrame()` non-déterministe ni `Math.random()` non-seedé).
- Utilise `<ThreeCanvas width={width} height={height}>` de `@remotion/three`.
- Exporte un composant nommé `SceneAnimation3D` avec props `{ tripoGlbUrl?: string }` (et fallback procédural élégant si aucun `.glb` n'est fourni).
- Respecte la direction artistique sombre **marcodeur** (fond `#09090b`, accents violet `#8b5cf6` et cyan `#22d3ee`).
- Réponds **UNIQUEMENT** avec le code TypeScript/TSX brut (aucun texte d'explication, pas de ```tsx)."#
    };

    format!(
        r#"Tu es un ingénieur 3D senior (Remotion Three.js / Blender) pour la chaîne **marcodeur**.

Skill 3D à respecter :
{skill_3d}

---
Scène / Section du storyboard :
{scene_json}

Plan (beat) 3D retenu :
{proposal_json}

---
{format_instructions}
"#
    )
}

pub fn build_section_series_code_prompt(
    skill_3d: &str,
    scene_json: &str,
    beats_json: &str,
) -> String {
    format!(
        r#"Tu es un ingénieur 3D senior spécialisé en **Remotion + `@remotion/three`** pour la chaîne **marcodeur**.

Skill 3D à respecter :
{skill_3d}

---
Section complète du storyboard :
{scene_json}

Séquence de micro-animations 3D (beats) à enchaîner dans l'ordre :
{beats_json}

---
Génère **UN SEUL fichier TypeScript/React (`.tsx`)** prêt à l'emploi dans Remotion qui enchaîne TOUS les beats de cette section via `<Series>` de `remotion` :
- Chaque `<Series.Sequence durationInFrames={{Math.round(beat.durationSec * fps)}}>` rend son propre sous-composant 3D déterministe (`useCurrentFrame()`, `useVideoConfig()`, `interpolate()`, `spring()`).
- Chaque beat utilise `<ThreeCanvas width={{width}} height={{height}}>` de `@remotion/three` avec fond `#09090b`, accents violet `#8b5cf6` et cyan `#22d3ee`, et support optionnel `tripoGlbUrl?: string` (avec fallback procédural propre).
- Ajoute les transitions visuelles fluides entre plans (zoom/fade court en début/fin de sequence).
- Exporte un composant nommé `SceneSectionSeries3D` avec props `{{ tripoGlbUrl?: string }}`.
- **JAMAIS** de `useFrame()` non-déterministe ni `Math.random()`.
- Réponds **UNIQUEMENT** avec le code TSX brut (aucun texte d'explication, pas de ```tsx)."#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_auth_status_json() {
        let logged_out = r#"{"loggedIn": false, "authMethod": "none"}"#;
        assert_eq!(parse_auth_status_json(logged_out), (false, "none".to_string()));

        let logged_in = "\u{feff}{\"loggedIn\": true, \"authMethod\": \"claude_ai\"}";
        assert_eq!(parse_auth_status_json(logged_in), (true, "claude_ai".to_string()));

        assert_eq!(parse_auth_status_json("invalid"), (false, "none".to_string()));
    }

    #[test]
    fn test_3d_prompt_builders() {
        let p = build_3d_proposals_prompt(
            "# Skill 3D",
            "Boss TripoAI",
            "Premier argument. Second argument.",
            r#"[{"id":"s1","label":"Hook"}]"#,
            None,
        );
        assert!(p.contains("# Skill 3D"));
        assert!(p.contains("spokenExcerpt"));
        assert!(p.contains("4 à 8 secondes"));
        assert!(p.contains("Premier argument"));

        let targeted = build_3d_proposals_prompt(
            "# Skill 3D",
            "Boss TripoAI",
            "",
            "[]",
            Some(r#"{"id":"s2","label":"Démo"}"#),
        );
        assert!(targeted.contains("Section ciblée UNIQUEMENT"));
        assert!(targeted.contains("Démo"));

        let tsx = build_3d_code_prompt("# Skill 3D", "{}", "{}", "tsx");
        assert!(tsx.contains("@remotion/three"));
        assert!(tsx.contains("useCurrentFrame()"));

        let py = build_3d_code_prompt("# Skill 3D", "{}", "{}", "py");
        assert!(py.contains("bpy"));
        assert!(py.contains("TRIPO_GLB_PATH"));

        let series = build_section_series_code_prompt("# Skill 3D", r#"{"id":"s1"}"#, r#"[{"beatId":"s1_b1"}]"#);
        assert!(series.contains("<Series>"));
        assert!(series.contains("SceneSectionSeries3D"));
    }
}
