import assert from "node:assert/strict";
import { WorkflowError } from "../../plugins/idea-refinement/lib/errors.ts";
import { classifyFailure, createModelPolicy, nextFallback, type FailureKind } from "../../plugins/idea-refinement/lib/fallback.ts";
import { messages } from "../../plugins/idea-refinement/lib/i18n.ts";

const t = messages("en-US");

export async function run(): Promise<void> {
	const samples: Array<[FailureKind, string]> = [
		["reasoning_field", "400 Error from provider: 4 request validation errors: Extra inputs are not permitted, field: 'messages[6].reasoning', value: 'x'"],
		// Real message from artifacts_call_01.
		["thinking_level", "400 Unsupported value: 'minimal' is not supported with the 'gpt-5.4' model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'."],
		["thinking_level", "400 invalid_request_error: thinking.budget is not supported by this model: reasoning unsupported"],
		["model_not_found", "Unknown provider \"foo\""],
		["model_not_found", "404 not_found_error: There's an issue with the selected model (nope)."],
		["model_not_found", "Model \"foo/bar\" not found"],
		["transient", "529 overloaded_error: Overloaded"],
		["transient", "503 Service Unavailable"],
		["transient", "read ECONNRESET"],
		["transient", "429 RESOURCE_EXHAUSTED: quota exceeded, please retry in 21s"],
		["quota", "You exceeded your current quota, please check your plan and billing details."],
		["quota", "Claude usage limit reached. Your limit will reset at 5pm"],
		["access", "401 authentication_error: invalid x-api-key"],
		["access", "Not logged in · Please run /login"],
		["access", "Your credit balance is too low to access the API"],
		["unknown", "something else entirely"],
	];
	for (const [kind, message] of samples) assert.equal(classifyFailure(new Error(message)), kind, message);
	assert.equal(classifyFailure(new WorkflowError("inactive", "x")), "transient");
	assert.equal(classifyFailure(new WorkflowError("stopped", "529")), "unknown");
	console.log("✓ classifyFailure recognizes provider errors");

	const levels: string[] = [];
	const levelError = new Error("'max' is not supported with the model");
	const policy = createModelPolicy({ backend: "pi", model: "p/m", thinkingLevel: "max" });
	while (nextFallback(policy, levelError, 0, t)) levels.push(policy.thinkingLevel!);
	assert.deepEqual(levels, ["xhigh", "high", "medium", "low", "off"]);
	const minimal = createModelPolicy({ backend: "pi", model: "p/m", thinkingLevel: "minimal" });
	nextFallback(minimal, levelError, 0, t);
	assert.equal(minimal.thinkingLevel, "low");
	const field = createModelPolicy({ backend: "pi", model: "p/m", thinkingLevel: "high" });
	assert.deepEqual(nextFallback(field, new Error("messages[1].reasoning"), 0, t)?.record, { from: "high", to: "off", reason: "reasoning_field" });
	console.log("✓ reasoning ladder goes down to off and then gives up");

	const missing = new Error("Model \"x\" not found");
	const pi = createModelPolicy({ backend: "pi", model: "p/m" });
	assert.ok(nextFallback(pi, missing, 0, t));
	assert.equal(pi.loadExtensions, true);
	assert.equal(pi.model, "p/m");
	assert.equal(nextFallback(pi, missing, 0, t), undefined, "never leaves the user's list of models");
	const claude = createModelPolicy({ backend: "claude", model: "nope" });
	assert.ok(nextFallback(claude, missing, 0, t));
	assert.equal(claude.model, undefined);
	assert.equal(nextFallback(claude, missing, 0, t), undefined);
	console.log("✓ a missing model is retried once per host rule, never with an unlisted provider");

	const busy = new Error("529 overloaded");
	const spare = createModelPolicy({ backend: "pi", model: "p/m", thinkingLevel: "high", fallbackModels: ["q/n"], retryDelaysMs: [1, 2] });
	assert.equal(nextFallback(spare, busy, 0, t)?.delayMs, 1);
	assert.equal(nextFallback(spare, busy, 1, t)?.delayMs, 2);
	spare.thinkingLevel = "low";
	assert.deepEqual(nextFallback(spare, busy, 2, t)?.record, { from: "p/m", to: "q/n", reason: "transient" });
	assert.equal(spare.model, "q/n");
	assert.equal(spare.thinkingLevel, "high", "a new model starts from the requested level");
	assert.equal(nextFallback(spare, busy, 2, t), undefined);
	const quota = createModelPolicy({ backend: "pi", model: "p/m", fallbackModels: ["q/n"] });
	assert.equal(nextFallback(quota, new Error("usage limit reached"), 0, t)?.record?.to, "q/n");
	const denied = createModelPolicy({ backend: "pi", model: "p/m", fallbackModels: ["q/n"] });
	assert.equal(nextFallback(denied, new Error("401 unauthorized"), 0, t), undefined);
	console.log("✓ temporary errors wait, quota switches model, access errors fail at once");
}
