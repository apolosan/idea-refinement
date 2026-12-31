import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { buildPiArgs } from "../../plugins/idea-refinement/lib/pi-backend.ts";
import {
	runStage,
} from "../../plugins/idea-refinement/lib/runner.ts";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "idea-refinement-tests-"));
	try {
		await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

async function waitForMatch(filePath: string, pattern: RegExp, timeoutMs = 2_000): Promise<string> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		try {
			const content = await fs.readFile(filePath, "utf8");
			if (pattern.test(content)) return content;
		} catch {
			// Ignore while file is being created.
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return fs.readFile(filePath, "utf8");
}

async function createArgvCaptureScript(dir: string, capturePath: string): Promise<string> {
	const scriptPath = path.join(dir, "capture-argv.mjs");
	await fs.writeFile(
		scriptPath,
		[
			"import { writeFileSync } from 'node:fs';",
			`const capturePath = ${JSON.stringify(capturePath)};`,
			"let stdin = '';",
			"process.stdin.setEncoding('utf8');",
			"process.stdin.on('data', (chunk) => { stdin += chunk; });",
			"process.stdin.on('end', () => {",
			"  const argv = process.argv.slice(2);",
			"  writeFileSync(capturePath, JSON.stringify({ argv, stdin }, null, 2), 'utf8');",
			"  process.stdout.write(JSON.stringify({ type: 'session' }) + '\\n');",
			"  process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: stdin ? 'stdin-ok' : 'argv-ok' }], stopReason: 'stop' } }) + '\\n');",
			"});",
		].join("\n"),
		"utf8",
	);
	return scriptPath;
}

function countOccurrences(values: string[], target: string): number {
	return values.reduce((total, value) => total + (value === target ? 1 : 0), 0);
}

export async function run(): Promise<void> {
	const piArgs = buildPiArgs({
		tempPromptPath: "/tmp/idea-refinement-system-prompt.md",
		userPrompt: "End user",
		model: "github-copilot/gpt-5.4",
		thinkingLevel: "high",
	});
	assert.deepEqual(piArgs.slice(0, 7), ["--mode", "json", "-p", "--no-session", "--no-extensions", "--extension", piArgs[6]]);
	assert.ok(piArgs[6].endsWith("artifact-guard.ts") || piArgs[6].includes("artifact-guard"));
	assert.ok(piArgs.includes("--append-system-prompt"));
	assert.ok(piArgs.includes("--model"));
	assert.ok(piArgs.includes("--thinking"));
	assert.equal(piArgs[piArgs.indexOf("--thinking") + 1], "high");
	// userPrompt is appended after all flags
	assert.equal(piArgs.indexOf("End user"), piArgs.length - 1);
	const stdinArgs = buildPiArgs({
		tempPromptPath: "/tmp/idea-refinement-system-prompt.md",
		userPrompt: "SENTINEL_PROMPT",
		userPromptTransport: "stdin",
	});
	assert.equal(stdinArgs.includes("SENTINEL_PROMPT"), false);
	console.log("✓ buildPiArgs builds arguments correctly");

	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "fake-pi-stage.js");
		const logPath = path.join(dir, "logs", "stage.jsonl");
		const stderrPath = path.join(dir, "logs", "stage.stderr.log");
		await fs.writeFile(
			scriptPath,
			[
				"const events = [",
				"  [0, { type: 'session' }],",
				"  [5, { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' }, message: { role: 'assistant' } }],",
				"  [8, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'Partial agent reasoning', partial: { role: 'assistant' } }, message: { role: 'assistant' } }],",
				"  [10, { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'read', args: { path: 'prompt.md' } }],",
				"  [20, { type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'read', result: { content: [{ type: 'text', text: 'ok' }] }, isError: false }],",
				"  [25, { type: 'message_update', assistantMessageEvent: { type: 'thinking_end' }, message: { role: 'assistant' } }],",
				"  [30, { type: 'message_update', assistantMessageEvent: { type: 'text_start' }, message: { role: 'assistant' } }],",
				"  [40, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', partial: 'x'.repeat(200000) }, message: { role: 'assistant' } }],",
				"  [60, { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'OK final' }], model: 'fake-model', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0 } }, stopReason: 'stop' } }],",
				"];",
				"for (const [delay, event] of events) {",
				"  setTimeout(() => process.stdout.write(JSON.stringify(event) + '\\n'), delay);",
				"}",
				"setTimeout(() => process.stderr.write('partial stderr\\n'), 15);",
			].join("\n"),
			"utf8",
		);

		const progressMessages: string[] = [];
		const streamEvents: string[] = [];
		const stagePromise = runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: "user",
			logPath,
			stderrPath,
			protectedRoots: [],
			onProgress: (message) => progressMessages.push(message),
			onEvent: (event) => streamEvents.push(event.type),
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});

		const partialLog = await waitForMatch(logPath, /tool_execution_start/);
		assert.match(partialLog, /tool_execution_start/);

		const result = await stagePromise;
		const persistedLog = await fs.readFile(logPath, "utf8");
		assert.equal(result.text.trim(), "OK final");
		assert.equal(result.model, "fake-model");
		assert.equal(result.usage.turns, 1);
		assert.match(progressMessages.join("\n"), /Waiting for agent response/);
		assert.match(progressMessages.join("\n"), /Executing tool read/);
		assert.match(progressMessages.join("\n"), /Drafting response/);
		assert.match(streamEvents.join("\n"), /tool_execution_start/);
		assert.match(persistedLog, /OK final/);
		assert.doesNotMatch(persistedLog, /Partial agent reasoning/);
		assert.doesNotMatch(persistedLog, /x{1000}/);
		assert.match(await fs.readFile(stderrPath, "utf8"), /partial stderr/);
	});
	console.log("✓ runStage transmits logs incrementally and reports progress");

	await withTempDir(async (dir) => {
		const scriptCapturePath = path.join(dir, "argv-capture.json");
		const scriptPath = await createArgvCaptureScript(dir, scriptCapturePath);
		const sentinel = "SENTINEL_PROMPT_ARGV_BASELINE";

		const result = await runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: sentinel,
			logPath: path.join(dir, "logs", "argv-baseline.jsonl"),
			stderrPath: path.join(dir, "logs", "argv-baseline.stderr.log"),
			protectedRoots: [],
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});

		const capture = JSON.parse(await fs.readFile(scriptCapturePath, "utf8")) as { argv: string[]; stdin: string };
		assert.equal(result.text.trim(), "argv-ok");
		assert.equal(countOccurrences(capture.argv, sentinel), 1);
		assert.equal(capture.stdin, "");
	});
	console.log("✓ runStage captures a stable spawned-argv baseline for raw userPrompt transport");

	await withTempDir(async (dir) => {
		const scriptCapturePath = path.join(dir, "argv-capture-stdin.json");
		const scriptPath = await createArgvCaptureScript(dir, scriptCapturePath);
		const sentinel = "SENTINEL_PROMPT_STDIN_PILOT";

		const result = await runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: sentinel,
			userPromptTransport: "stdin",
			logPath: path.join(dir, "logs", "argv-stdin.jsonl"),
			stderrPath: path.join(dir, "logs", "argv-stdin.stderr.log"),
			protectedRoots: [],
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});

		const capture = JSON.parse(await fs.readFile(scriptCapturePath, "utf8")) as { argv: string[]; stdin: string };
		assert.equal(result.text.trim(), "stdin-ok");
		assert.equal(countOccurrences(capture.argv, sentinel), 0);
		assert.equal(capture.stdin, sentinel);
	});
	console.log("✓ runStage stdin pilot removes raw userPrompt from spawned argv");

	// Early success capture should terminate a looping subprocess after a valid assistant payload appears.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "loop-after-valid.js");
		const logPath = path.join(dir, "logs", "loop-after-valid.jsonl");
		const stderrPath = path.join(dir, "logs", "loop-after-valid.stderr.log");
		await fs.writeFile(
			scriptPath,
			[
				"function out(event) { process.stdout.write(JSON.stringify(event) + '\\n'); }",
				"out({ type: 'session' });",
				"setTimeout(() => out({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'VALID PAYLOAD' }], stopReason: 'stop' } }), 10);",
				"setInterval(() => {",
				"  out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' }, message: { role: 'assistant' } });",
				"  out({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'LOOPING PAYLOAD' }], stopReason: 'stop' } });",
				"}, 100);",
			].join("\n"),
			"utf8",
		);

		const start = Date.now();
		const result = await runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: "user",
			logPath,
			stderrPath,
			protectedRoots: [],
			earlySuccessValidator: (text) => text.includes("VALID PAYLOAD"),
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});
		const elapsed = Date.now() - start;
		assert.equal(result.text.trim(), "VALID PAYLOAD");
		assert.ok(elapsed < 2000, `Expected early termination before long loop, got ${elapsed}ms`);
		console.log("✓ runStage terminates early when valid output is captured");
	});

	// Loop-protection should abort stages that keep producing assistant responses without terminating.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "assistant-loop.js");
		const logPath = path.join(dir, "logs", "assistant-loop.jsonl");
		const stderrPath = path.join(dir, "logs", "assistant-loop.stderr.log");
		await fs.writeFile(
			scriptPath,
			[
				"function out(event) { process.stdout.write(JSON.stringify(event) + '\\n'); }",
				"out({ type: 'session' });",
				"let count = 0;",
				"const timer = setInterval(() => {",
				"  count += 1;",
				"  out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' }, message: { role: 'assistant' } });",
				"  out({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'assistant turn #' + count }], stopReason: 'stop' } });",
				"}, 50);",
				"process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });",
			].join("\n"),
			"utf8",
		);

		await assert.rejects(
			async () => {
				await runStage({
					cwd: dir,
					systemPrompt: "system",
					userPrompt: "user",
					logPath,
					stderrPath,
					protectedRoots: [],
					maxAssistantMessages: 4,
					invocation: {
						command: process.execPath,
						args: [scriptPath],
					},
				});
			},
			/possible subprocess loop/i,
		);
		console.log("✓ runStage aborts explicit assistant-response loops");
	});

	// Assistant turns that request/complete tools are legitimate progress and should not count
	// as an uninterrupted subprocess loop.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "tool-use-progress.js");
		const logPath = path.join(dir, "logs", "tool-use-progress.jsonl");
		const stderrPath = path.join(dir, "logs", "tool-use-progress.stderr.log");
		await fs.writeFile(
			scriptPath,
			[
				"function out(event) { process.stdout.write(JSON.stringify(event) + '\\n'); }",
				"out({ type: 'session' });",
				"for (let count = 1; count <= 8; count += 1) {",
				"  out({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'tool request #' + count }], stopReason: 'toolUse' } });",
				"  out({ type: 'tool_execution_start', toolName: 'read', args: { path: 'file-' + count + '.md' } });",
				"  out({ type: 'tool_execution_end', toolName: 'read', isError: false });",
				"}",
				"out({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'FINAL PAYLOAD' }], stopReason: 'stop' } });",
			].join("\n"),
			"utf8",
		);

		const result = await runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: "user",
			logPath,
			stderrPath,
			protectedRoots: [],
			maxAssistantMessages: 4,
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});

		assert.equal(result.text.trim(), "FINAL PAYLOAD");
		assert.equal(result.stopReason, "stop");
		console.log("✓ runStage allows multi-turn tool-use progress without false loop abort");
	});

	// Test inactivity timeout mechanism
	await withTempDir(async (dir) => {
		// Script that hangs indefinitely (never exits, never sends message_end)
		const scriptPath = path.join(dir, "hang-forever.js");
		const logPath = path.join(dir, "logs", "timeout.jsonl");
		const stderrPath = path.join(dir, "logs", "timeout.stderr.log");
		await fs.writeFile(
			scriptPath,
			'// Hang forever\nprocess.stdout.write(JSON.stringify({ type: "session" }) + "\\n");\nsetInterval(() => {}, 1000);',
			"utf8",
		);

		const start = Date.now();
		try {
			await runStage({
				cwd: dir,
				systemPrompt: "system",
				userPrompt: "user",
				logPath,
				stderrPath,
				protectedRoots: [],
				timeoutMs: 500, // 500ms inactivity timeout
				invocation: {
					command: process.execPath,
					args: [scriptPath],
				},
			});
			assert.fail("Should have thrown timeout error");
		} catch (error) {
			const elapsed = Date.now() - start;
			assert.ok(error instanceof Error, "Error must be an Error instance");
			assert.match(error.message, /inactive|timed out/i, "Error must mention inactivity timeout");
			assert.ok(elapsed >= 400, `Should wait at least 400ms, waited ${elapsed}ms`);
			assert.ok(elapsed < 5000, `Should not wait more than 5s, waited ${elapsed}ms`);
		}
		console.log("✓ inactivity timeout triggers correctly (500ms on hanging process)");
	});

	// Test that timeout=0 disables inactivity timeout
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "quick-exit.js");
		const logPath = path.join(dir, "logs", "no-timeout.jsonl");
		const stderrPath = path.join(dir, "logs", "no-timeout.stderr.log");
		await fs.writeFile(
			scriptPath,
			'process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" } }) + "\\n");\nsetTimeout(() => process.exit(0), 20);',
			"utf8",
		);

		const result = await runStage({
			cwd: dir,
			systemPrompt: "system",
			userPrompt: "user",
			logPath,
			stderrPath,
			protectedRoots: [],
			timeoutMs: 0, // disabled
			invocation: {
				command: process.execPath,
				args: [scriptPath],
			},
		});
		assert.equal(result.text.trim(), "Done");
		console.log("✓ timeout=0 disables inactivity timeout");
	});

	// F-04 fix: signal listeners on the parent process must be cleaned up even when
	// the subprocess fails before its stdout/stderr handlers attach. The prior code
	// only invoked cleanup() in proc.on("error") and proc.on("close"), so any
	// failure between process.once(SIGTERM/SIGINT) and the first stream handler
	// would leak two listeners per stage run.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "explode-immediately.js");
		const logPath = path.join(dir, "logs", "explode.jsonl");
		const stderrPath = path.join(dir, "logs", "explode.stderr.log");
		await fs.writeFile(
			scriptPath,
			// The fake interpreter that fails synchronously before any handler attach.
			"process.kill(process.pid, 'SIGKILL');\n",
			"utf8",
		);

		const sigtermBefore = process.listenerCount("SIGTERM");
		const sigintBefore = process.listenerCount("SIGINT");

		await assert.rejects(
			async () => {
				await runStage({
					cwd: dir,
					systemPrompt: "system",
					userPrompt: "user",
					logPath,
					stderrPath,
					protectedRoots: [],
					invocation: {
						command: process.execPath,
						args: [scriptPath],
					},
				});
			},
			/.*/, // any error is fine; we just need to verify cleanup ran
		);

		// Allow any microtasks queued by 'error'/'close' to drain.
		await new Promise((resolve) => setTimeout(resolve, 50));

		assert.equal(
			process.listenerCount("SIGTERM"),
			sigtermBefore,
			`SIGTERM listener count must return to baseline (${sigtermBefore}) after a failing stage; got ${process.listenerCount("SIGTERM")}`,
		);
		assert.equal(
			process.listenerCount("SIGINT"),
			sigintBefore,
			`SIGINT listener count must return to baseline (${sigintBefore}) after a failing stage; got ${process.listenerCount("SIGINT")}`,
		);
		console.log("✓ runStage cleans up signal listeners even on synchronous subprocess failure");
	});

	// F-04 fix: running the stage N times in sequence must not accumulate signal listeners.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "quick-exit.js");
		const logPath = path.join(dir, "logs", "leak.jsonl");
		const stderrPath = path.join(dir, "logs", "leak.stderr.log");
		await fs.writeFile(
			scriptPath,
			'process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" } }) + "\\n");\nsetTimeout(() => process.exit(0), 10);',
			"utf8",
		);

		const sigtermBefore = process.listenerCount("SIGTERM");
		const sigintBefore = process.listenerCount("SIGINT");

		for (let i = 0; i < 5; i += 1) {
			await runStage({
				cwd: dir,
				systemPrompt: "system",
				userPrompt: "user",
				logPath,
				stderrPath,
				protectedRoots: [],
				invocation: {
					command: process.execPath,
					args: [scriptPath],
				},
			});
		}

		assert.equal(
			process.listenerCount("SIGTERM"),
			sigtermBefore,
			`SIGTERM listeners must not accumulate over 5 sequential runs; was ${sigtermBefore}, now ${process.listenerCount("SIGTERM")}`,
		);
		assert.equal(
			process.listenerCount("SIGINT"),
			sigintBefore,
			`SIGINT listeners must not accumulate over 5 sequential runs; was ${sigintBefore}, now ${process.listenerCount("SIGINT")}`,
		);
		console.log("✓ runStage does not accumulate signal listeners across sequential runs");
	});
}
