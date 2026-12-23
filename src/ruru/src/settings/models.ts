import type { AiProvider } from "../app/api";

export interface Model {
  model: string;
  name: string;
}

const CLAUDE: Model[] = [
  { model: "claude-sonnet-5-6", name: "Sonnet 5.6" },
  { model: "claude-opus-5-6", name: "Opus 5.6" },
  { model: "claude-haiku-5-5", name: "Haiku 5.5" },
  { model: "claude-fable-5-2", name: "Fable 5.2" },
];

export const knownModels = (provider: AiProvider): Model[] => (provider === "claude-code" ? CLAUDE : []);

export const firstModel = (provider: AiProvider): string => knownModels(provider)[0]?.model ?? "";

export function modelName(provider: AiProvider, model: string): string {
  const own = model.trim();
  return knownModels(provider).find((known) => known.model === own)?.name ?? own;
}

export const plainModels = (text: string): string => CLAUDE.reduce((told, { model, name }) => told.replaceAll(model, name), text);

export function modelProblem(model: string, example: string): string | null {
  const own = model.trim();
  if (!own) return `Enter the model’s name, such as ${example}.`;
  return /\s/.test(own) ? "A model’s name has no spaces." : null;
}
