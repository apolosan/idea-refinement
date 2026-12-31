import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StageBackend, StageRequest } from "./types.ts";

/**
 * Resolves the guard extension path dynamically to avoid ESM/CommonJS issues
 * at module initialization time.
 */
function resolveGuardExtensionPath(): string {
	// Resolve from the package directory (works when installed as npm package)
	const __dirname = path.dirname(fileURLToPath(import.meta.url));
	const packageGuardPath = path.resolve(__dirname, "..", "..", "..", "artifact-guard.ts");
	if (fs.existsSync(packageGuardPath)) {
		return packageGuardPath;
	}

	// Fallback: try cwd for local development / backward compatibility
	const cwdPath = path.resolve(process.cwd(), "artifact-guard.ts");
	if (fs.existsSync(cwdPath)) {
		return cwdPath;
	}

	return packageGuardPath;
}

const GUARD_EXTENSION_PATH = resolveGuardExtensionPath();

const STDIN_USER_PROMPT_PREAMBLE = "Use the piped stdin content as the primary user prompt.";

export function buildPiArgs(options: StageRequest): string[] {
	const { tempPromptPath, userPrompt, model, thinkingLevel, userPromptTransport = "argv", loadExtensions = false } = options;
	const args = [
		"--mode",
		"json",
		"-p",
		"--no-session",
		...(loadExtensions ? [] : ["--no-extensions"]),
		"--extension",
		GUARD_EXTENSION_PATH,
		"--append-system-prompt",
		tempPromptPath,
	];
	if (model) args.push("--model", model);
	if (thinkingLevel) args.push("--thinking", thinkingLevel);
	args.push(userPromptTransport === "stdin" ? STDIN_USER_PROMPT_PREAMBLE : userPrompt);
	return args;
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		// C5 fix: propagate process.execArgv (e.g. --experimental-strip-types) to subprocess
		return { command: process.execPath, args: [...process.execArgv, currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

// O6 fix: Remove "error" from stdout filter — errors come via stderr
const KEEP_RE = /"type":"(?:session|agent_start|turn_start|turn_end|message_start|message_end|tool_execution_start|tool_execution_end)"/

function shouldPersistStdoutLogLine(line: string): boolean {
	if (line.length === 0) return false;
	if (line.includes('"type":"message_update"')) return false;
	return KEEP_RE.test(line);
}

const TOOL_CONTRACT = `Tool-use contract:
- Prefer read.
- Use bash only when a path is unclear or a directory listing is required.
- Valid tool payloads:
  - read => {"path":"relative/or/absolute/path"}
  - bash => {"command":"ls <path>"} or {"command":"tree <path>"}
- Use one simple bash command per call. Do not chain commands.
- If a tool call fails, fix the payload and retry once.`;

export const piBackend: StageBackend = {
	name: "pi",
	toolContract: TOOL_CONTRACT,
	buildArgs: buildPiArgs,
	resolveInvocation: getPiInvocation,
	keepLogLine: shouldPersistStdoutLogLine,
	createTranslator: () => (event) => [event],
};
