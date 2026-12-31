import assert from "node:assert/strict";
import {
	createThinkingLevelControl,
	getEffectiveThinkingLevel,
	isReasoningFieldError,
	markProviderRejectsReasoning,
	THINKING_OFF,
} from "../../plugins/idea-refinement/lib/thinking-level.ts";

export async function run(): Promise<void> {
	const sampleError =
		"400 Error from provider: 4 request validation errors: Extra inputs are not permitted, field: 'messages[6].reasoning', value: 'I need to continue reading the remaining files.'";

	assert.equal(isReasoningFieldError(new Error(sampleError)), true);
	assert.equal(isReasoningFieldError(new Error("unrelated failure")), false);
	assert.equal(isReasoningFieldError("not an error"), false);

	const control = createThinkingLevelControl("high");
	assert.equal(getEffectiveThinkingLevel(control), "high");
	markProviderRejectsReasoning(control);
	assert.equal(getEffectiveThinkingLevel(control), THINKING_OFF);
	assert.equal(control.providerRejectsReasoning, true);

	console.log("✓ thinking-level helpers detect provider reasoning errors and force off");
}
