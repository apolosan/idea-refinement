import { THINKING_OFF } from "./fallback.ts";
import type { StageBackend, StageRequest } from "./types.ts";

const RESPONSE_LANGUAGE = { "en-US": "english", "pt-BR": "português brasileiro" } as const;

/** The child can only read, and only inside the project: --safe-mode turns off hooks, plugins, MCP and CLAUDE.md. */
export function buildClaudeArgs({ tempPromptPath, model, thinkingLevel, language = "en-US" }: StageRequest): string[] {
	const args = [
		"-p",
		"--output-format", "stream-json",
		"--verbose",
		"--include-partial-messages",
		"--no-session-persistence",
		"--safe-mode",
		"--tools", "Read,Glob,Grep",
		"--permission-mode", "dontAsk",
		// The user's own "language" setting survives --safe-mode and would override the run language.
		"--settings", JSON.stringify({ language: RESPONSE_LANGUAGE[language] }),
		"--append-system-prompt-file", tempPromptPath,
	];
	if (model) args.push("--model", model);
	if (thinkingLevel && thinkingLevel !== THINKING_OFF) args.push("--effort", thinkingLevel);
	return args;
}

type Json = Record<string, unknown>;

function blocks(event: Json): Json[] {
	const content = (event.message as Json | undefined)?.content;
	return Array.isArray(content) ? content : [];
}

function translateResult(event: Json): Json[] {
	const usage = (event.usage ?? {}) as Record<string, number | undefined>;
	const input = usage.input_tokens ?? 0;
	const output = usage.output_tokens ?? 0;
	const cacheRead = usage.cache_read_input_tokens ?? 0;
	const cacheWrite = usage.cache_creation_input_tokens ?? 0;
	// An API error comes with subtype "success", so both fields count.
	const failed = event.is_error === true || event.subtype !== "success";
	const text = typeof event.result === "string" ? event.result : "";
	const denials = Array.isArray(event.permission_denials) ? event.permission_denials as Json[] : [];
	return [
		...denials.map((denial) => ({ type: "permission_denied", toolName: denial.tool_name, input: denial.tool_input })),
		{
			type: "message_end",
			message: {
				role: "assistant",
				content: failed ? [] : [{ type: "text", text }],
				model: Object.keys((event.modelUsage ?? {}) as Json)[0],
				stopReason: failed ? "error" : event.stop_reason,
				errorMessage: failed
					? [event.api_error_status, event.api_error_type, text || (event.errors as string[] | undefined)?.join("; ") || event.subtype].filter(Boolean).join(" ")
					: undefined,
				usage: {
					input,
					output,
					cacheRead,
					cacheWrite,
					totalTokens: input + output + cacheRead + cacheWrite,
					cost: { total: event.total_cost_usd },
				},
			},
		},
	];
}

/** Only `result` carries text, tokens and cost: counting `assistant` events too would count tokens twice. */
function createClaudeTranslator(): (event: Json) => Json[] {
	const toolNames = new Map<unknown, unknown>();
	let openBlock: unknown;
	const update = (type: string): Json[] => [{ type: "message_update", assistantMessageEvent: { type } }];
	return (event) => {
		switch (event.type) {
			case "stream_event": {
				const inner = event.event as Json;
				if (inner?.type === "content_block_start") {
					openBlock = (inner.content_block as Json | undefined)?.type;
					return openBlock === "thinking" || openBlock === "text" ? update(`${openBlock}_start`) : [];
				}
				return inner?.type === "content_block_stop" && openBlock === "text" ? update("text_end") : [];
			}
			case "assistant":
				return blocks(event).filter((block) => block.type === "tool_use").map((block) => {
					toolNames.set(block.id, block.name);
					return { type: "tool_execution_start", toolName: block.name, args: block.input };
				});
			case "user":
				return blocks(event).filter((block) => block.type === "tool_result").map((block) => (
					{ type: "tool_execution_end", toolName: toolNames.get(block.tool_use_id), isError: block.is_error === true }
				));
			case "result":
				return translateResult(event);
			default:
				return [];
		}
	};
}

const TOOL_CONTRACT = `Tool-use contract:
- Available tools: Read, Glob and Grep. Nothing else exists: do not try to write, edit or run commands.
- Valid tool payloads:
  - Read => {"file_path":"/absolute/path"}
  - Glob => {"pattern":"**/*.ts","path":"/absolute/directory"}
  - Grep => {"pattern":"regular expression","path":"/absolute/directory"}
- Only paths inside the project working directory can be read. Never retry a denied path.
- If a tool call fails, fix the payload and retry once.`;

export const claudeBackend: StageBackend = {
	name: "claude",
	toolContract: TOOL_CONTRACT,
	buildArgs: buildClaudeArgs,
	resolveInvocation: (args) => ({ command: process.env.CLAUDE_CODE_EXECPATH || "claude", args }),
	// Partial messages are noise, and "system" and rate-limit events describe the user's account and setup.
	keepLogLine: (line) => /"type":"(?:assistant|user|result)"/.test(line) && !/"type":"(?:stream_event|system|rate_limit_event)"/.test(line),
	createTranslator: createClaudeTranslator,
};
