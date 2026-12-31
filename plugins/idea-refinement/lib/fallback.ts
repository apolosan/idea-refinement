import { WorkflowError } from "./errors.ts";
import type { Messages } from "./i18n.ts";
import type { FallbackRecord } from "./types.ts";

export const THINKING_OFF = "off";

export type FailureKind =
	| "reasoning_field"
	| "thinking_level"
	| "model_not_found"
	| "transient"
	| "quota"
	| "access"
	| "unknown";

/** First match wins, so specific provider messages come before generic status codes. */
const FAILURE_PATTERNS: Array<[FailureKind, RegExp]> = [
	["reasoning_field", /Extra inputs are not permitted.*reasoning|messages\[\d+\]\.reasoning/i],
	[
		"thinking_level",
		/'(?:none|off|minimal|low|medium|high|xhigh|max)' is not supported|(?:reasoning|thinking|effort)[^\n]{0,80}(?:not supported|unsupported|invalid|must be one of|not allowed|unrecognized)|(?:unsupported|invalid|not support(?:ed)?|unrecognized)[^\n]{0,80}(?:reasoning|thinking|effort)/i,
	],
	["transient", /rate.?limit|retry in \d|per minute|overloaded|too many requests/i],
	["quota", /usage limit|session limit|weekly limit|quota|limit reached|hit your limit/i],
	["access", /\b40[123]\b|api key|authentication|unauthori[sz]ed|not logged in|please run \/login|permission_error|billing|payment required|credit balance/i],
	["model_not_found", /unknown provider|model_not_found|not_found_error|no such model|invalid model|issue with the selected model|model[^\n]{0,80}(?:not found|does not exist|not available)/i],
	["transient", /\b(?:429|50[0234]|529)\b|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network error|timed? ?out|connection (?:error|reset|closed)|unavailable|internal server error/i],
];

/** shortcut: reads provider message text, extend FAILURE_PATTERNS when a provider rewords an error. */
export function classifyFailure(error: unknown): FailureKind {
	if (error instanceof WorkflowError) return error.code === "inactive" ? "transient" : "unknown";
	if (!(error instanceof Error)) return "unknown";
	return FAILURE_PATTERNS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? "unknown";
}

const LOWER_LEVEL: Record<string, string> = {
	max: "xhigh",
	xhigh: "high",
	high: "medium",
	medium: "low",
	low: THINKING_OFF,
	minimal: "low",
};

export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000];

/** Model and reasoning choices of one run. Adjustments persist for its remaining stages. */
export interface ModelPolicy {
	backend: "pi" | "claude";
	model?: string;
	thinkingLevel?: string;
	loadExtensions: boolean;
	/** User-configured models still available, in order. Never extended by code. */
	fallbackModels: string[];
	retryDelaysMs: readonly number[];
	requestedThinkingLevel?: string;
	modelRecoveryTried: boolean;
}

export function createModelPolicy(options: {
	backend: "pi" | "claude";
	model?: string;
	thinkingLevel?: string;
	loadExtensions?: boolean;
	fallbackModels?: string[];
	retryDelaysMs?: readonly number[];
}): ModelPolicy {
	return {
		backend: options.backend,
		model: options.model,
		thinkingLevel: options.thinkingLevel,
		requestedThinkingLevel: options.thinkingLevel,
		loadExtensions: options.loadExtensions ?? false,
		fallbackModels: [...(options.fallbackModels ?? [])],
		retryDelaysMs: options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
		modelRecoveryTried: false,
	};
}

export interface FallbackStep {
	message: string;
	/** Present when the policy changed; absent for a plain wait-and-retry. */
	record?: FallbackRecord;
	delayMs: number;
}

/** Decides the next attempt and applies it to the policy. Undefined means: give up and report the error. */
export function nextFallback(policy: ModelPolicy, error: unknown, retriesUsed: number, t: Messages): FallbackStep | undefined {
	const kind = classifyFailure(error);
	const modelName = policy.model ?? t.fallback.defaultModelName;

	if (kind === "reasoning_field" || kind === "thinking_level") {
		const from = policy.thinkingLevel ?? "default";
		if (from !== THINKING_OFF) {
			const to = kind === "reasoning_field" ? THINKING_OFF : LOWER_LEVEL[from] ?? THINKING_OFF;
			policy.thinkingLevel = to;
			return { message: t.fallback.level(from, to), record: { from, to, reason: kind }, delayMs: 0 };
		}
	}

	if (kind === "model_not_found" && !policy.modelRecoveryTried) {
		policy.modelRecoveryTried = true;
		if (policy.backend === "pi" && !policy.loadExtensions) {
			policy.loadExtensions = true;
			return { message: t.fallback.extensions(modelName), record: { from: "--no-extensions", to: "extensions", reason: kind }, delayMs: 0 };
		}
		if (policy.backend === "claude" && policy.model) {
			policy.model = undefined;
			return { message: t.fallback.defaultModel(modelName), record: { from: modelName, to: "default", reason: kind }, delayMs: 0 };
		}
	}

	if (kind === "transient" && retriesUsed < policy.retryDelaysMs.length) {
		const delayMs = policy.retryDelaysMs[retriesUsed];
		return { message: t.fallback.wait(Math.round(delayMs / 1000), retriesUsed + 1, policy.retryDelaysMs.length), delayMs };
	}

	if (kind === "unknown" || kind === "access") return undefined;
	const next = policy.fallbackModels.shift();
	if (!next) return undefined;
	policy.model = next;
	policy.thinkingLevel = policy.requestedThinkingLevel;
	policy.modelRecoveryTried = false;
	return { message: t.fallback.model(modelName, next), record: { from: modelName, to: next, reason: kind }, delayMs: 0 };
}
