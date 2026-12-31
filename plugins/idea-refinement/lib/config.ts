import { parseLanguage, type Language } from "./i18n.ts";
import { parsePositiveInteger } from "./validation.ts";
import { LOOP_COUNT_HARD_LIMIT } from "./workflow-limits.ts";

export const DEFAULT_LOOPS = 5;

/** The same three options on both hosts. Anything invalid falls back to the default. */
export interface UserConfig {
	/** Undefined means "ask at every run". */
	language?: Language;
	defaultLoops: number;
	fallbackModels: string[];
}

export function parseConfig(raw: { language?: string; defaultLoops?: string; fallbackModels?: string }): UserConfig {
	const loops = parsePositiveInteger(raw.defaultLoops ?? "");
	return {
		language: parseLanguage(raw.language),
		defaultLoops: loops !== undefined && loops <= LOOP_COUNT_HARD_LIMIT ? loops : DEFAULT_LOOPS,
		fallbackModels: (raw.fallbackModels ?? "").split(",").map((model) => model.trim()).filter((model) => model !== "" && model.toLowerCase() !== "none"),
	};
}

export function configFromEnv(env: NodeJS.ProcessEnv): UserConfig {
	return parseConfig({
		language: env.IDEA_REFINEMENT_LANGUAGE,
		defaultLoops: env.IDEA_REFINEMENT_DEFAULT_LOOPS,
		fallbackModels: env.IDEA_REFINEMENT_FALLBACK_MODELS,
	});
}
