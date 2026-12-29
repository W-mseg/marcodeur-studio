export interface Source {
  id: string;
  name: string;
  url: string;
  kind: string;
  enabled: boolean;
}

export interface NewsItem {
  id: string;
  source_name: string;
  title: string;
  url: string;
  summary: string;
  published_at: string;
  ai_category: string | null;
  ai_score: number | null;
  ai_angle: string | null;
  created_at: string;
}

export interface FetchReport {
  sources_checked: number;
  new_items: number;
  errors: string[];
}

export interface SkillInfo {
  id: string;
  label: string;
  description: string;
  content: string;
}

export interface IngestionLog {
  id: string;
  target_skill: string;
  raw_input: string;
  distilled_summary: string;
  created_at: string;
}

export interface StoryboardScene {
  id: string;
  label: string;
  visualType: string;
  narration: string;
  overlayText?: string;
  affiliateTag?: string | null;
  shortCandidate?: boolean;
}

export interface ClipEntry {
  id: string;
  label: string;
  original_path: string;
  proxy_path: string | null;
  kind: string;
}

export interface YouTubeMeta {
  altTitles?: string[];
  youtubeDescription?: string;
  tags?: string[];
  privacyStatus?: string;
  notifySubscribers?: boolean;
}

export interface Project {
  id: string;
  title: string;
  topic: string;
  status: string;
  script: string;
  storyboard_json: string;
  youtube_meta_json: string;
  audio_path: string | null;
  words_json_path: string | null;
  clips_json: string;
  timeline_path: string | null;
  thumbnail_path: string | null;
  created_at: string;
  updated_at: string;
  animations_3d_json: string;
  faceless_mode: boolean;
  broll_plan_json: string;
}

export interface BrollShot {
  id: string;
  scene_id: string;
  scene_label: string;
  title: string;
  target_type: "tripo" | "elevenlabs" | "web_scroll" | "custom_url";
  url: string;
  prompt_to_type: string;
  duration_sec: number;
  notes: string;
  status: string;
  clip_path: string | null;
}

export interface ClaudeCliStatus {
  installed: boolean;
  version: string;
  logged_in: boolean;
  auth_method: string;
}

export interface Animation3DProposal {
  beatId: string;
  sceneId: string;
  sceneLabel: string;
  beatIndex: number;
  spokenExcerpt: string;
  conceptTitle: string;
  engine: "remotion-three" | "tripo-glb-showcase" | "blender-python";
  cameraMove: string;
  lighting: string;
  tripoAssetIdea: string;
  durationSec: number;
  transition?: string;
  promptDetails: string;
  generatedCode?: string;
  codeFormat?: "tsx" | "py";
  savedPath?: string;
}

export interface Generated3DCode {
  code: string;
  saved_path: string;
}

export interface UsageEntry {
  id: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  estimated_eur: number;
  created_at: string;
}

export interface UsageSummary {
  month_eur: number;
  budget_cap_eur: number;
  calls_this_month: number;
  recent: UsageEntry[];
}

export interface AiTextResponse {
  text: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  estimated_eur: number;
}

export interface GeneratedImageResponse {
  path: string;
  data_url: string;
  model: string;
  estimated_eur: number;
}

export interface VoiceoverResult {
  audio_path: string;
  words_json_path: string;
  word_count: number;
  duration_sec: number;
}

export interface ElevenVoice {
  voice_id: string;
  name: string;
  category: string;
  preview_url: string | null;
}

export interface PrepReport {
  normalized_audio: string | null;
  proxies_created: number;
  logs: string[];
}

export interface RenderResult {
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
}

export interface OneClickRenderReport {
  timeline_path: string;
  bundle_zip_path: string | null;
  mode_used: string;
  gpu_used: string;
  used_fallback: boolean;
  colab_url: string | null;
  exit_code: number;
  logs: string[];
  stdout: string;
  stderr: string;
}

export interface YouTubeUploadResponse {
  video_id: string;
  watch_url: string;
  thumbnail_uploaded: boolean;
}

export type TabId =
  | "radar"
  | "skills"
  | "script"
  | "audio"
  | "animations3d"
  | "broll"
  | "montage"
  | "miniatures"
  | "youtube"
  | "settings";
