import type { AiInput, AiProvider, SecurityAgent } from "../app/api";

export interface AiChoice {
  provider: AiProvider;
  model: string;
  url: string;
  key: string;
}

export interface AiDraft extends AiChoice {
  instructions: string;
  normal: string;
}

export const PROVIDERS: { value: AiProvider; name: string; example: string }[] = [
  { value: "none", name: "None", example: "" },
  { value: "ollama", name: "Ollama", example: "qwen3-vl" },
  { value: "openrouter", name: "OpenRouter", example: "company/model" },
  { value: "openai", name: "OpenAI", example: "gpt-…" },
  { value: "claude-code", name: "Claude Code", example: "claude-sonnet-5-6" },
];

export function savedDraft(saved: SecurityAgent): AiDraft {
  return { provider: saved.aiProvider, model: saved.aiModel, url: saved.aiUrl, key: "", instructions: saved.instructions, normal: saved.normal };
}

export function aiInput({ provider, model, url, key }: AiChoice): AiInput {
  return { provider, model, url, key: key || null };
}

export function aiReady({ provider, model, url, key }: AiChoice, keySaved: boolean): boolean {
  if (provider === "none" || !model.trim()) return false;
  if (provider === "ollama") return url.trim() !== "";
  return provider === "claude-code" || key !== "" || keySaved;
}

export function providerName(provider: AiProvider): string {
  return PROVIDERS.find((choice) => choice.value === provider)?.name ?? provider;
}

const PLACES: Record<Exclude<AiProvider, "none">, string> = {
  ollama: "your Ollama address",
  openrouter: "OpenRouter and a company it picks that does not store them",
  openai: "OpenAI",
  "claude-code": "Anthropic, through Claude Code on Ruru’s computer",
};

export function aiGets(provider: AiProvider): string {
  if (provider === "none") return "Nothing. No AI is chosen.";
  return `Up to 18 pictures a question, the incident’s details, and your texts, to ${PLACES[provider]}.`;
}

export function reportAiGets(provider: AiProvider): string {
  if (provider === "none") return "Nothing. No AI is chosen for reports.";
  return `Up to 28 pictures a report, its events and paths, the most serious live assessment, your responses and your texts, to ${PLACES[provider]}. Make AI cut sends an incident’s pictures and details once more, with when each camera recorded, never the video.`;
}

export function reviewerGets(provider: AiProvider): string {
  return `The first report and what it was written from, to ${PLACES[provider as Exclude<AiProvider, "none">]}.`;
}
