/** Pi CLI value that explicitly disables extended thinking / reasoning replay. */
export const THINKING_OFF = "off";

/**
 * Tracks requested thinking level and whether the active provider rejected
 * `messages[n].reasoning` in the request payload (common with opencode-go and similar).
 */
export interface ThinkingLevelControl {
	requested?: string;
	providerRejectsReasoning: boolean;
}

export function createThinkingLevelControl(requested?: string): ThinkingLevelControl {
	return { requested, providerRejectsReasoning: false };
}

export function getEffectiveThinkingLevel(control: ThinkingLevelControl): string | undefined {
	if (control.providerRejectsReasoning) return THINKING_OFF;
	return control.requested;
}

/**
 * Detects provider errors caused by unsupported `reasoning` field in messages.
 * Some providers reject the `reasoning` field that pi includes when
 * thinking/reasoning mode is active, returning a 400 error.
 */
export function isReasoningFieldError(error: unknown): error is Error {
	if (!(error instanceof Error)) return false;
	return /Extra inputs are not permitted.*reasoning/i.test(error.message)
		|| /messages\[\d+\]\.reasoning/i.test(error.message);
}

export function markProviderRejectsReasoning(control: ThinkingLevelControl): void {
	control.providerRejectsReasoning = true;
}
