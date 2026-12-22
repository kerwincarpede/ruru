import type { AiInput, AiProvider, SecurityAgent } from "../app/api";

/** An AI as it is on the page. */
export interface AiChoice {
  provider: AiProvider;
  model: string;
  url: string;
  key: string;
}

/** The AI and the texts it is given, as they are on the page. */
export interface AiDraft extends AiChoice {
  instructions: string;
  normal: string;
}

/** The AIs offered, with a model name as an example. */
export const PROVIDERS: { value: AiProvider; name: string; example: string }[] = [
  { value: "none", name: "None", example: "" },
  { value: "ollama", name: "Ollama", example: "qwen3-vl" },
  { value: "openrouter", name: "OpenRouter", example: "company/model" },
  { value: "openai", name: "OpenAI", example: "gpt-…" },
  { value: "claude-code", name: "Claude Code", example: "sonnet" },
];

/** The page as it opens, without the saved key. */
export function savedDraft(saved: SecurityAgent): AiDraft {
  return { provider: saved.aiProvider, model: saved.aiModel, url: saved.aiUrl, key: "", instructions: saved.instructions, normal: saved.normal };
}

/** The AI for Rust. An empty key keeps the saved one. */
export function aiInput({ provider, model, url, key }: AiChoice): AiInput {
  return { provider, model, url, key: key || null };
}

/** Whether enough is filled in to ask the AI. */
export function aiReady({ provider, model, url, key }: AiChoice, keySaved: boolean): boolean {
  if (provider === "none" || !model.trim()) return false;
  if (provider === "ollama") return url.trim() !== "";
  return provider === "claude-code" || key !== "" || keySaved;
}

const PLACES: Record<Exclude<AiProvider, "none">, string> = {
  ollama: "your Ollama address",
  openrouter: "OpenRouter and a company it picks that does not store them",
  openai: "OpenAI",
  "claude-code": "Anthropic, through Claude Code on Ruru’s computer",
};

/** Where the pictures and words of live assessments go. */
export function aiGets(provider: AiProvider): string {
  if (provider === "none") return "Nothing. No AI is chosen.";
  return `Up to 6 pictures a question, the incident’s details, and your texts, to ${PLACES[provider]}.`;
}

/** Where the pictures and words of reports go. */
export function reportAiGets(provider: AiProvider): string {
  if (provider === "none") return "Nothing. No AI is chosen for reports.";
  return `Up to 10 pictures a report, its events, earlier assessments and responses, and your texts, to ${PLACES[provider]}.`;
}
