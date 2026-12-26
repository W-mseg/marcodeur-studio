use std::io::Write;
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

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

/// Vérifie la présence du CLI Claude Code (`claude --version`) sans ouvrir de terminal.
pub fn check_claude_cli() -> Result<String, String> {
    let out = claude_command()
        .arg("--version")
        .output()
        .map_err(|e| format!("Claude CLI introuvable : {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Claude CLI a renvoyé une erreur.".to_string()
        } else {
            stderr
        });
    }

    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if version.is_empty() {
        Ok("Claude CLI prêt".to_string())
    } else {
        Ok(version)
    }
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
    storyboard_json: &str,
) -> String {
    format!(
        r#"Tu es le directeur artistique et technique 3D de la chaîne YouTube francophone **marcodeur** (IA + Jeu Vidéo, affiliations TripoAI & ElevenLabs).

Applique strictement ce skill 3D :
{skill_3d}

---
Projet vidéo : {project_title}
Storyboard complet (JSON) :
{storyboard_json}

Ta mission : proposer **EXACTEMENT 1 animation 3D pertinente par scène** du storyboard (en gardant le même `sceneId` et `sceneLabel`).

Réponds **UNIQUEMENT** avec un tableau JSON strict (aucun texte avant ni après, pas de bloc ```json) de la forme :
[
  {{
    "sceneId": "s1",
    "sceneLabel": "Hook",
    "conceptTitle": "Titre court et visuel de l'animation 3D",
    "engine": "remotion-three",
    "cameraMove": "Travelling avant lent + léger orbit 15°",
    "lighting": "Rim light cyan #22d3ee + key violet #8b5cf6 sur fond sombre #09090b",
    "tripoAssetIdea": "Prompt court d'asset 3D à générer sur TripoAI (ou 'Aucun — géométrie procédurale')",
    "durationSec": 6,
    "promptDetails": "Description technique précise de la scène, des mouvements, easing, texte 3D/HUD et effets visuels"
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
Scène du storyboard :
{scene_json}

Proposition artistique 3D retenue :
{proposal_json}

---
{format_instructions}
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_3d_prompt_builders() {
        let p = build_3d_proposals_prompt("# Skill 3D", "Boss TripoAI", r#"[{"id":"s1","label":"Hook"}]"#);
        assert!(p.contains("# Skill 3D"));
        assert!(p.contains("Boss TripoAI"));
        assert!(p.contains("tripo-glb-showcase"));

        let tsx = build_3d_code_prompt("# Skill 3D", "{}", "{}", "tsx");
        assert!(tsx.contains("@remotion/three"));
        assert!(tsx.contains("useCurrentFrame()"));

        let py = build_3d_code_prompt("# Skill 3D", "{}", "{}", "py");
        assert!(py.contains("bpy"));
        assert!(py.contains("TRIPO_GLB_PATH"));
    }
}
