import { DEFAULT_LANGUAGE, messages, type Language } from "./i18n.ts";

export const LOOP_COUNT_SOFT_CONFIRM_THRESHOLD = 20;
export const LOOP_COUNT_HARD_LIMIT = 1000;

/** Agent processes of a run: three fixed stages, two per loop, one more with attachments. */
export function stageCount(loops: number, hasMedia = false): number {
	return 3 + 2 * loops + (hasMedia ? 1 : 0);
}

export function assertValidLoopCount(value: number, field: "requestedLoops" | "finalLoops" = "requestedLoops", language: Language = DEFAULT_LANGUAGE): void {
	if (!Number.isSafeInteger(value) || value < 1 || value > LOOP_COUNT_HARD_LIMIT) {
		const { errors } = messages(language);
		throw new Error(errors.loopRange(errors[field], LOOP_COUNT_HARD_LIMIT));
	}
}
