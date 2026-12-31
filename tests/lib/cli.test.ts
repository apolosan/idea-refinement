import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { main } from "../../plugins/idea-refinement/cli.ts";
import type { StageInvocation } from "../../plugins/idea-refinement/lib/types.ts";
import { withDir, writeAgent } from "./fake-agent.ts";

const CLI = path.resolve("plugins/idea-refinement/cli.ts");

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
	for (const start = Date.now(); Date.now() - start < timeoutMs;) {
		const value = await probe().catch(() => undefined);
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

export async function run(): Promise<void> {
	await withDir(async (dir) => {
		const output: string[] = [];
		const call = async (args: string[], invocation?: StageInvocation) => {
			output.length = 0;
			const code = await main([...args, "--cwd", dir], { print: (line) => output.push(line), invocation });
			return { code, text: output.join("\n") };
		};
		const input = path.join(dir, "docs/idea_refinement/.input/idea.md");
		const writeIdea = async (text = "Uma ideia $(rm -rf /)") => {
			await fs.mkdir(path.dirname(input), { recursive: true });
			await fs.writeFile(input, text);
		};
		const base = ["run", "--idea-file", "docs/idea_refinement/.input/idea.md", "--lang", "pt-BR"];

		assert.match((await call(["status", "--lang", "en-US"])).text, /No idea-refinement run/);
		assert.match((await call(["stop", "--lang", "pt-BR"])).text, /Nenhuma execução/);
		assert.match((await call(["bogus", "--lang", "en-US"])).text, /^Usage/);
		assert.match((await call(["run", "--lang", "en-US"])).text, /--loops/);
		assert.match((await call([...base, "--loops", "0"])).text, /--loops: 0/);
		assert.match((await call([...base, "--loops", "21"])).text, /45 processos.*--confirm-large/);
		assert.match((await call(["run", "--lang", "fr", "--loops", "1"])).text, /--lang: fr/);
		await writeIdea("  ");
		assert.match((await call([...base, "--loops", "1"])).text, /vazio/);
		assert.equal((await fs.readdir(path.join(dir, "docs/idea_refinement"))).filter((name) => name.startsWith("artifacts")).length, 0);
		console.log("✓ cli rejects bad input before creating anything");

		await writeIdea();
		const ok = await call([...base, "--loops", "1"], await writeAgent(dir));
		assert.equal(ok.code, 0, ok.text);
		assert.match(ok.text, /\[\d+m\d\ds 100%\] .*nota final 74\/100/);
		assert.match(ok.text, /REPORT\.md\n.*CHECKLIST\.md$/);
		assert.equal(await fs.readFile(path.join(dir, "docs/idea_refinement/artifacts_call_01/IDEA.md"), "utf8"), "Uma ideia $(rm -rf /)\n");
		await assert.rejects(fs.access(input), "the draft is removed");
		assert.match((await call(["status"])).text, /01 · concluído[\s\S]*100% · 5 de 5 etapas/);
		console.log("✓ cli runs, reports the result files and shows the final status");

		// A run whose process died, as when Claude Code is closed.
		const manifestPath = path.join(dir, "docs/idea_refinement/artifacts_call_01/run.json");
		const statusPath = path.join(dir, "docs/idea_refinement/runner.json");
		const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
		manifest.status = "running";
		manifest.report.status = "running";
		await fs.writeFile(manifestPath, JSON.stringify(manifest));
		const status = JSON.parse(await fs.readFile(statusPath, "utf8"));
		status.state.workflowStatus = "running";
		status.pid = 2 ** 30;
		await fs.writeFile(statusPath, JSON.stringify(status));
		assert.match((await call(["status"])).text, /interrompid[\s\S]*idea-refine-resume 01/);
		assert.match((await call(["stop"])).text, /Nenhuma execução/);
		const analysis = await call(["analyze", "1"]);
		assert.match(analysis.text, /^language: pt-BR\n[\s\S]*Último ciclo consistente: 1/);
		const closed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
		assert.deepEqual([closed.status, closed.report.status], ["failed", "failed"]);
		const instructions = path.join(dir, "docs/idea_refinement/.input/instructions.md");
		await fs.mkdir(path.dirname(instructions), { recursive: true });
		await fs.writeFile(instructions, "Siga.");
		const resumed = await call(["resume", "1", "--loops", "1", "--instructions-file", "docs/idea_refinement/.input/instructions.md"], await writeAgent(dir));
		assert.equal(resumed.code, 0, resumed.text);
		console.log("✓ an interrupted run is closed as failed and can be resumed");
	});

	await withDir(async (dir) => {
		const { script } = await writeAgent(dir, { delayMs: 1500 });
		await fs.writeFile(path.join(dir, "idea.md"), "An idea");
		const start = (args: string[]) => {
			const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", CLI, ...args, "--cwd", dir], { env: { ...process.env, CLAUDE_CODE_EXECPATH: script } });
			let text = "";
			child.stdout.on("data", (chunk) => { text += chunk; });
			child.stderr.on("data", (chunk) => { text += chunk; });
			return { done: new Promise<{ code: number | null; text: string }>((resolve) => child.on("close", (code) => resolve({ code, text }))) };
		};
		const readStatus = async () => JSON.parse(await fs.readFile(path.join(dir, "docs/idea_refinement/runner.json"), "utf8"));
		const args = ["run", "--idea-file", "idea.md", "--lang", "en-US", "--loops", "2"];
		const runner = start(args);
		await waitFor(async () => (await readStatus()).state.currentStage === "bootstrap" || undefined);
		assert.match((await start(args).done).text, /already in progress/);
		assert.equal((await start(["pause"]).done).code, 0);
		await waitFor(async () => (await readStatus()).state.isPaused === true || undefined);
		assert.match((await start(["status"]).done).text, /paused/);
		assert.equal((await start(["pause"]).done).code, 0);
		await waitFor(async () => (await readStatus()).state.isPaused === false || undefined);
		assert.equal((await start(["stop"]).done).code, 0);
		const { code, text } = await runner.done;
		assert.equal(code, 1, text);
		assert.match(text, /Resume with \/idea-refine-resume 01/);
		assert.equal((await readStatus()).state.workflowStatus, "failed");
		assert.equal(JSON.parse(await fs.readFile(path.join(dir, "docs/idea_refinement/artifacts_call_01/run.json"), "utf8")).status, "failed");
		console.log("✓ a real runner process obeys pause, resume and stop, and refuses a second run");
	});
}
