use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillInfo {
    pub id: String,
    pub label: String,
    pub description: String,
    pub content: String,
}

const VALID_SKILLS: &[(&str, &str, &str)] = &[
    (
        "veille",
        "Skill Veille & Radar",
        "Critères de sélection, scoring et détection d'angles TripoAI / ElevenLabs.",
    ),
    (
        "script",
        "Skill Script & Ton",
        "Style d'écriture, hooks, rythme, placements affiliés naturels et outro marcodeur.",
    ),
    (
        "montage",
        "Skill Montage & Remotion",
        "Règles de découpage, rythme des plans, sous-titres, CTA visuels et formats Shorts 9:16.",
    ),
    (
        "miniatures",
        "Skill Miniatures",
        "Direction artistique, contraste, typographie, règles de texte court et concepts CTR.",
    ),
    (
        "animations_3d",
        "Skill Animations 3D",
        "Direction 3D (Remotion Three.js, assets .glb TripoAI, caméras, lumières et Blender).",
    ),
];

fn default_skill_content(id: &str) -> &'static str {
    match id {
        "veille" => {
            r#"# Skill Veille — marcodeur (IA x Jeu Vidéo)

## Mission
Repérer les actualités, outils, mises à jour et polémiques à fort potentiel pour la chaîne YouTube francophone **marcodeur**.

## Critères de scoring (0 à 100)
- **80–100 (Pépite prioritaire)** : Nouveau tool 3D/audio/game dev directement testable OU grosse mise à jour **TripoAI** / **ElevenLabs** OU polémique majeure (Steam, doublage IA, Unreal/Unity).
- **50–79 (Bon sujet)** : Annonce technique intéressante, benchmark comparatif ou workflow indé pertinent.
- **0–49 (À ignorer)** : Communiqué corporate vague, finance/levée de fonds sans impact créateur, rumeur non vérifiée.

## Catégories autorisées
- `Tuto affiliable` (priorité conversion TripoAI / ElevenLabs)
- `News chaude` (acquisition trafic)
- `Polémique` (commentaires & viralité)
- `Outil à tester`

## Préférences personnelles
- Privilégier les angles concrets "qu'est-ce qu'un dev indé peut faire ce soir avec ça ?".
- Éviter le sensationnalisme vide : rester honnête sur les limites (topologie 3D, licences, qualité réelle).
"#
        }
        "script" => {
            r#"# Skill Script — marcodeur

## Voix & Posture
- Ton **direct, curieux, technique mais accessible**, comme un dev qui teste un outil en vrai devant un pote.
- Zéro intro molle ("Salut les amis, j'espère que vous allez bien" est **interdit**).
- Zéro hype artificielle : montrer **ce qui marche vraiment** ET **ce qui foire encore**.

## Structure vidéo longue (8 à 12 min)
1. **Hook (0–15s)** : Résultat final choc ou question tendue + promesse claire.
2. **Contexte rapide (15–60s)** : Pourquoi ce sujet compte pour les devs et les joueurs maintenant.
3. **Démonstration concrète / Analyse (3–8 min)** : Étapes claires, repères visuels (`[CAPTURE_TRIPO]`, `[CAPTURE_ELEVENLABS]`, `[GAMEPLAY]`).
4. **Intégration affiliée naturelle** :
   - Pour **ElevenLabs** : rappeler que la voix off / les SFX du projet tournent dessus.
   - Pour **TripoAI** : montrer un vrai modèle 3D généré et dire honnêtement où ça fait gagner du temps.
5. **Verdict & Question débat (30s)** : Un avis tranché + question ouverte pour déclencher les commentaires.

## Règles de rédaction
- Phrases courtes (faciles à dire par ElevenLabs, respiration naturelle).
- Utiliser des chiffres concrets (temps gagné, coût, polygones, qualité audio).
- Mentionner explicitement la transparence sur les liens affiliés dans la description.
"#
        }
        "montage" => {
            r#"# Skill Montage & Remotion — marcodeur

## Rythme & Rétention
- Changement de plan visuel toutes les **3 à 5 secondes** sur les 30 premières secondes.
- Ensuite un changement visuel (zoom, B-roll, encart texte, popup outil) toutes les **6 à 10 secondes**.
- Audio normalisé à **-14 LUFS** (géré automatiquement par FFmpeg).

## Composants Remotion à privilégier
- `CaptionWordHighlight` : sous-titres mot-à-mot synchronisés via `words.json` (ElevenLabs `/with-timestamps`).
- `ToolBadge` : petit badge discret en coin d'écran quand on montre **TripoAI** ou **ElevenLabs**.
- `AffiliateCard` : bandeau léger de 4 secondes au moment de la mention affiliée (sans couper le rythme).
- `CompareSplit` : écran scindé Avant/Après ou Outil A vs Outil B.

## Contrainte matérielle locale
- Toujours utiliser les **proxys 540p** dans Remotion Studio en local.
- Le rendu final HD (16:9 + découpes 9:16 Shorts) passe par la commande GPU distante configurée dans Réglages.

## Déclinaison Shorts (9:16)
- Extraire **3 moments autonomes de 35 à 55 secondes** par vidéo longue (hook fort dès la 1re seconde).
"#
        }
        "miniatures" => {
            r#"# Skill Miniatures — marcodeur

## Règles d'or CTR
- **Maximum 3 mots** de texte ultra-lisible (police grasse, fort contraste, contour noir épais).
- **1 seul point focal clair** (modèle 3D TripoAI spectaculaire, visage/personnage, ou duel Avant/Après).
- **Zéro surcharge** : laisser de l'air et penser à la lecture sur écran de téléphone.

## Charte visuelle
- Fond sombre (charbon / bleu nuit profond) pour faire claquer les néons.
- Couleurs d'accent : **Violet électrique (`#8b5cf6`)** + **Cyan (`#22d3ee`)** (ou **Rouge `#ef4444`** / **Vert émeraude `#34d399`** pour les polémiques / validations).
- Badges discrets optionnels : `TRIPO AI`, `ELEVENLABS`, `IA x GAMING`.

## Formats qui convertissent
1. **Avant / Après** (flèche jaune ou cyan entre brut et rendu final).
2. **Temps record** (`EN 10 MIN`, `0 €`, `BOSS 3D`).
3. **Polémique / Choc** (`LA FIN ?`, `TROP LOIN ?`, `BANNIS ?`).
"#
        }
        "animations_3d" => {
            r#"# Skill Animations 3D — marcodeur

## Direction Artistique 3D
- **Palette signature** : fond sombre charbon (`#09090b`), rim light **Cyan (`#22d3ee`)**, key light **Violet (`#8b5cf6`)**, accents **Émeraude (`#34d399`)** pour les validations.
- **Ambiance** : studio tech / jeu vidéo moderne, reflets métalliques propres, sol grille subtile ou brouillard atmosphérique léger.

## Règles de rythme (CRITIQUE — anti-ennui)
- **1 micro-animation 3D toutes les 4 à 8 secondes** (1 plan par morceau de phrase ou argument clé).
- Ne JAMAIS laisser une seule animation tourner en boucle sur une section de 1 à 3 minutes : découper en **beats** enchaînés avec `<Series>` dans Remotion et une transition visuelle entre chaque plan.

## Règles techniques Remotion Three.js (`@remotion/three`)
- **100 % déterministe** : toutes les positions, rotations, échelles et opacités doivent être pilotées par `useCurrentFrame()` + `interpolate()` / `spring()`.
- Toujours prévoir un **fallback procédural** (géométrie stylisée / wireframe) si aucun fichier `.glb` TripoAI n'est branché.
- Caméra fluide (travelling lent, orbit léger 10–25°, léger tilt dramatique pour les boss/hooks).

## Intégration TripoAI & Blender
- Pour chaque scène où un modèle 3D peut briller, proposer un **prompt court et précis** d'asset à générer dans **TripoAI** (export `.glb`).
- Utiliser **Blender Python (`bpy`)** uniquement pour les plans cinématiques lourds (rendu hors-ligne GPU distant).
"#
        }
        _ => "# Skill personnalisé\n",
    }
}

pub fn seed_default_skills(skills_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(skills_dir)
        .map_err(|e| format!("Création dossier skills impossible: {e}"))?;

    for (id, _, _) in VALID_SKILLS {
        let path = skills_dir.join(format!("{id}.md"));
        if !path.exists() {
            std::fs::write(&path, default_skill_content(id))
                .map_err(|e| format!("Écriture skill {id}.md impossible: {e}"))?;
        }
    }
    Ok(())
}

pub fn validate_skill_id(id: &str) -> Result<(), String> {
    if VALID_SKILLS.iter().any(|(k, _, _)| *k == id) {
        Ok(())
    } else {
        Err(format!("Skill inconnu: {id}"))
    }
}

pub fn list_skills(skills_dir: &Path) -> Result<Vec<SkillInfo>, String> {
    seed_default_skills(skills_dir)?;
    let mut out = Vec::new();
    for (id, label, desc) in VALID_SKILLS {
        let path = skills_dir.join(format!("{id}.md"));
        let content = std::fs::read_to_string(&path)
            .unwrap_or_else(|_| default_skill_content(id).to_string());
        out.push(SkillInfo {
            id: (*id).to_string(),
            label: (*label).to_string(),
            description: (*desc).to_string(),
            content,
        });
    }
    Ok(out)
}

pub fn read_skill(skills_dir: &Path, id: &str) -> Result<String, String> {
    validate_skill_id(id)?;
    seed_default_skills(skills_dir)?;
    let path = skills_dir.join(format!("{id}.md"));
    std::fs::read_to_string(&path).map_err(|e| format!("Lecture skill {id}: {e}"))
}

pub fn save_skill(skills_dir: &Path, id: &str, content: &str) -> Result<(), String> {
    validate_skill_id(id)?;
    std::fs::create_dir_all(skills_dir)
        .map_err(|e| format!("Création dossier skills: {e}"))?;
    let path = skills_dir.join(format!("{id}.md"));
    std::fs::write(&path, content).map_err(|e| format!("Sauvegarde skill {id}: {e}"))
}

pub fn build_ingestion_prompt(skill_id: &str, current_skill: &str, raw_input: &str) -> String {
    format!(
        r#"Tu es l'architecte de style de la chaîne YouTube francophone **marcodeur** (IA + Jeu Vidéo, affiliations TripoAI & ElevenLabs).

Ta mission : **ingérer** le nouveau matériel ci-dessous (notes, script de référence, retour d'expérience, préférences) et mettre à jour le fichier Markdown du skill `{skill_id}`.

Règles strictes :
- Garde tout ce qui est déjà pertinent dans le skill actuel.
- Extrais uniquement les règles concrètes, réutilisables et actionnables (ton, structure, interdits, astuces, préférences).
- N'invente pas de faits qui ne sont pas présents dans le matériel fourni.
- Réponds **uniquement** avec le fichier Markdown final mis à jour (sans texte d'introduction ni bloc ```markdown autour).

---
### SKILL ACTUEL (`{skill_id}.md`)
{current_skill}

---
### NOUVEAU MATÉRIEL À INGÉRER
{raw_input}
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_seed_and_update_skills() {
        let tmp = std::env::temp_dir().join(format!("marcodeur_skills_test_{}", uuid::Uuid::new_v4()));
        seed_default_skills(&tmp).expect("seed");
        let list = list_skills(&tmp).expect("list");
        assert_eq!(list.len(), 5);

        let updated = "# Skill Script\nTest personnalisé";
        save_skill(&tmp, "script", updated).expect("save");
        assert_eq!(read_skill(&tmp, "script").expect("read"), updated);
        assert!(validate_skill_id("inexistant").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
