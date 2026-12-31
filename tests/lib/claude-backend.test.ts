import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildClaudeArgs, claudeBackend } from "../../plugins/idea-refinement/lib/claude-backend.ts";
import { classifyFailure } from "../../plugins/idea-refinement/lib/fallback.ts";
import { runStage } from "../../plugins/idea-refinement/lib/runner.ts";
import type { PiStageStreamEvent } from "../../plugins/idea-refinement/lib/types.ts";

export async function run(): Promise<void> {
	const args = buildClaudeArgs({ tempPromptPath: "/tmp/p.md", userPrompt: "SECRET IDEA", model: "opus[1m]", thinkingLevel: "max", language: "pt-BR" });
	assert.ok(!args.join(" ").includes("SECRET IDEA"), "the prompt goes through stdin only");
	const valueOf = (name: string) => args[args.indexOf(name) + 1];
	assert.equal(valueOf("--tools"), "Read,Glob,Grep");
	assert.equal(valueOf("--permission-mode"), "dontAsk");
	assert.equal(valueOf("--model"), "opus[1m]");
	assert.equal(valueOf("--effort"), "max");
	assert.deepEqual(JSON.parse(valueOf("--settings")), { language: "português brasileiro" });
	assert.ok(args.includes("--safe-mode"));
	assert.ok(!buildClaudeArgs({ tempPromptPath: "p", userPrompt: "", thinkingLevel: "off" }).includes("--effort"));
	console.log("✓ claude arguments keep the child read-only");

	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "idea-refinement-claude-"));
	try {
		await fs.mkdir(path.join(dir, "logs"));
		const script = path.join(dir, "replay.mjs");
		await fs.writeFile(script, "import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync(process.argv[2])); process.exitCode = Number(process.argv[3]);");
		const replay = async (fixture: string, exitCode: number, onEvent?: (event: PiStageStreamEvent) => void) => runStage({
			cwd: dir,
			systemPrompt: "s",
			userPrompt: "u",
			userPromptTransport: "stdin",
			logPath: path.join(dir, "logs/stage.jsonl"),
			stderrPath: path.join(dir, "logs/stage.stderr.log"),
			protectedRoots: [dir],
			onEvent,
			invocation: { backend: claudeBackend, command: process.execPath, args: [script, path.resolve("tests/fixtures", fixture), String(exitCode)] },
		});

		const events: PiStageStreamEvent[] = [];
		const result = await replay("claude-success.jsonl", 0, (event) => events.push(event));
		assert.match(result.text, /^Os três arquivos/);
		assert.equal(result.model, "claude-haiku-5-5");
		assert.deepEqual(
			{ ...result.usage },
			{ input: 4, output: 825, cacheRead: 9243, cacheWrite: 3409, cost: 0.00118713, turns: 1, contextTokens: 13481 },
			"tokens and cost come from the result event only",
		);
		assert.deepEqual(events.filter((event) => event.type === "tool_execution_end").map((event) => (event as any).toolName + (event as any).isError), ["Readfalse", "Readtrue", "Readtrue"]);
		const denials = (await fs.readFile(path.join(dir, "logs/guard-denials.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
		assert.deepEqual(denials.map((denial) => denial.input.file_path), ["/work/project/link.txt", "/work/outside/secret.txt"]);
		const log = await fs.readFile(path.join(dir, "logs/stage.jsonl"), "utf8");
		assert.doesNotMatch(log, /stream_event|"type":"system"/);
		assert.match(log, /"type":"result"/);
		console.log("✓ claude stream is translated, denials are audited and noise is not logged");

		const failure = await replay("claude-bad-model.jsonl", 1).then(() => undefined, (error: Error) => error);
		assert.match(failure!.message, /^404 not_found_error There's an issue with the selected model/);
		assert.equal(classifyFailure(failure), "model_not_found");
		console.log("✓ claude API errors reach the fallback ladder");
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}
