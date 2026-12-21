import type { AiInput, AiProvider, SecurityAgent } from "../app/api";

/** The AI and the texts it is given, as they are on the page. */
export interface AiDraft {
  provider: AiProvider;
  model: string;
  url: string;
  key: string;
  instructions: string;
  normal: string;
}

/** The page as it opens, without the saved key. */
export function savedDraft(saved: SecurityAgent): AiDraft {
  return { provider: saved.aiProvider, model: saved.aiModel, url: saved.aiUrl, key: "", instructions: saved.instructions, normal: saved.normal };
}

/** The AI for Rust. An empty key keeps the saved one. */
export function aiInput({ provider, model, url, key }: AiDraft): AiInput {
  return { provider, model, url, key: key || null };
}

/** Where the pictures and words go, for each AI. */
export const AI_GETS: Record<AiProvider, string> = {
  none: "Nothing. No AI is chosen.",
  ollama: "Up to 6 pictures a question, the incident’s details, and your two texts, to your Ollama address.",
  openrouter: "Up to 6 pictures a question, the incident’s details, and your two texts, to OpenRouter and a company it picks that does not store them.",
  openai: "Up to 6 pictures a question, the incident’s details, and your two texts, to OpenAI.",
  "claude-code": "Up to 6 pictures a question, the incident’s details, and your two texts, to Anthropic, through Claude Code on this computer.",
};
