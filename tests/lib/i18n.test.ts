import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWrongLanguage, messages, parseLanguage, type Language } from "../../plugins/idea-refinement/lib/i18n.ts";
import { extractComponentScores } from "../../plugins/idea-refinement/lib/validation.ts";
import { validateResponse } from "../../plugins/idea-refinement/lib/response-validator.ts";
import { runResponseValidatorCheck } from "../../plugins/idea-refinement/lib/validator-check.ts";
import { analyzeFailedRunForResume, runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "../../plugins/idea-refinement/lib/workflow.ts";

const PROSE: Record<Language, string> = {
	"en-US": "The plan is good for the team and it is based on the evidence that we have from the last review of the product, with a clear owner for each of the steps.".repeat(2),
	"pt-BR": "O plano é bom para a equipe e tem por base a evidência que temos da última revisão do produto, com uma pessoa clara para cada um dos passos, que não são muitos.".repeat(2),
};

/** Fake agent that answers with the labels of `labels` and prose in `prose`; `wrongFirst` answers in English that many times. */
async function writeAgent(dir: string, options: { failReport?: boolean; wrongFirst?: number } = {}): Promise<{ command: string; args: string[] }> {
	const script = path.join(dir, "agent.ts");
	const lib = path.resolve("plugins/idea-refinement/lib/i18n.ts");
	await fs.writeFile(path.join(dir, "count.txt"), "0");
	await fs.writeFile(script, `
import { readFileSync, writeFileSync } from "node:fs";
import { messages } from ${JSON.stringify(lib)};
const args = process.argv.slice(2);
const system = readFileSync(args[args.indexOf("--append-system-prompt") + 1], "utf8");
const prose = ${JSON.stringify(PROSE)};
const language = system.includes("Brazilian Portuguese") ? "pt-BR" : "en-US";
const counter = ${JSON.stringify(path.join(dir, "count.txt"))};
const calls = Number(readFileSync(counter, "utf8")) + 1;
writeFileSync(counter, String(calls));
const a = messages(language).artifacts;
const p = prose[calls <= ${options.wrongFirst ?? 0} ? "en-US" : language];
const tag = (n, c) => "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n" + p + "\\n<<<END FILE: " + n + ">>>";
let text;
if (system.includes("bootstrap artifacts")) text = ["DIRECTIVE.md","LEARNING.md","CRITERIA.md","DIAGNOSIS.md","METRICS.md","BACKLOG.md"].map((n) => tag(n, a.selectedPolicy + ": " + a.policies.OPTIMIZATION + "\\n" + a.tags.fact)).join("\\n");
else if (system.includes("iterative idea development")) text = [a.responseTitle, ...Object.values(a.responseSections).map((s) => "## " + s + "\\n" + p)].join("\\n");
else if (system.includes("combined evaluation")) text = tag("FEEDBACK.md", a.scores.processRigor + ": 80/100\\n" + a.scores.materialResult + ": 70/100\\n" + a.scores.overall + ": 74/100") + tag("LEARNING.md", a.tags.hypothesis) + tag("BACKLOG.md", "P0");
else if (system.includes("REPORT.md.")) { if (${options.failReport ?? false}) { process.stderr.write("synthetic crash"); process.exit(3); } text = a.reportHeadings.join("\\n" + p + "\\n") + "\\n" + p; }
else text = a.checklistHeadings.join("\\n" + p + "\\n") + "\\n" + p;
process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: { input: 1, output: 1, cost: { total: 0.5 } }, stopReason: "stop" } }) + "\\n");
`);
	return { command: process.execPath, args: ["--experimental-strip-types", "--no-warnings", script] };
}

async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "idea-refinement-i18n-"));
	try {
		await body(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

export async function run(): Promise<void> {
	assert.equal(parseLanguage("pt_BR.UTF-8"), "pt-BR");
	assert.equal(parseLanguage("pt"), "pt-BR");
	assert.equal(parseLanguage("en-GB"), "en-US");
	for (const other of ["ask", "", undefined, "fr", "ptolemaic", "english"]) assert.equal(parseLanguage(other), undefined, String(other));
	assert.equal(isWrongLanguage(PROSE["en-US"], "pt-BR"), true);
	assert.equal(isWrongLanguage(PROSE["pt-BR"], "en-US"), true);
	assert.equal(isWrongLanguage(PROSE["pt-BR"], "pt-BR"), false);
	assert.equal(isWrongLanguage("# OK\n`the of and to is for with that this are be from by not the of and to is for`", "pt-BR"), false, "code is ignored and short samples pass");
	assert.deepEqual(extractComponentScores("**Nota de Rigor do Processo**: 80/100\nNota de Resultado Material: 70/100\n| Nota geral | 74/100 |"), { processRigor: 80, materialResult: 70, overall: 74, complete: true });
	console.log("✓ language parsing, detection and bilingual scores");

	for (const language of ["en-US", "pt-BR"] as const) {
		await withDir(async (dir) => {
			const notes: string[] = [];
			const result = await runIdeaRefinementWorkflow({ cwd: dir, idea: "Ideia / idea", loops: 1, language, invocation: await writeAgent(dir), onStatus: (message) => message && notes.push(message) });
			assert.equal(result.manifest.language, language);
			assert.equal(result.latestScore, 74);
			assert.equal(result.manifest.totalCostUsd, 2.5);
			const a = messages(language).artifacts;
			const read = (name: string) => fs.readFile(path.join(result.callDir, name), "utf8");
			assert.ok((await read("REPORT.md")).startsWith(a.reportHeadings[0]));
			assert.ok((await read("CHECKLIST.md")).startsWith(a.checklistHeadings[0]));
			assert.ok((await read("DIRECTIVE.md")).includes(`${a.selectedPolicy}: ${a.policies.OPTIMIZATION}`));
			assert.ok(notes.includes(messages(language).progress.report));
			await runResponseValidatorCheck(path.join(result.callDir, "RESPONSE.md"), { manifestPath: path.join(result.callDir, "run.json"), cwd: dir });
			const check = await read("validator-check-output.md");
			assert.ok(check.startsWith(a.validator.title), check.slice(0, 80));
			assert.equal(validateResponse(await read("RESPONSE.md"), language).checks.filter((c) => c.name.startsWith("C2")).every((c) => c.passed), true);
		});
		console.log(`✓ full run in ${language}`);
	}

	await withDir(async (dir) => {
		const warnings: string[] = [];
		const result = await runIdeaRefinementWorkflow({
			cwd: dir, idea: "Ideia", loops: 1, language: "pt-BR", invocation: await writeAgent(dir, { wrongFirst: 2 }),
			onEvent: (event) => { if (event.type === "fallback") warnings.push(event.message); },
		});
		assert.equal(result.manifest.status, "success");
		assert.equal(warnings.length, 2);
		assert.equal(result.manifest.totalCostUsd, 3.5, "discarded attempts are part of the cost");
		await assert.rejects(
			runIdeaRefinementWorkflow({ cwd: dir, idea: "Ideia", loops: 1, language: "pt-BR", invocation: await writeAgent(dir, { wrongFirst: 99 }) }),
			/insistiu em responder em outro idioma/,
		);
		console.log("✓ output in the wrong language is retried twice and then fails");
	});

	await withDir(async (dir) => {
		await assert.rejects(runIdeaRefinementWorkflow({ cwd: dir, idea: "Ideia", loops: 1, language: "pt-BR", invocation: await writeAgent(dir, { failReport: true }) }), /synthetic crash/);
		const resumed = await runIdeaRefinementResumeWorkflow({ cwd: dir, sourceCallSpecifier: "1", finalLoopCount: 1, workaroundInstructions: "Siga.", invocation: await writeAgent(dir) });
		assert.equal(resumed.manifest.language, "pt-BR");
		assert.equal(resumed.latestScore, 74);
		assert.match(await fs.readFile(path.join(resumed.callDir, "RESUME_CONTEXT.md"), "utf8"), /^# Contexto da Retomada\n[\s\S]*Último ciclo consistente: 1/);

		// Manifests written before 1.13 have no language.
		const manifestPath = path.join(dir, "docs/idea_refinement/artifacts_call_01/run.json");
		const { language: _language, ...old } = JSON.parse(await fs.readFile(manifestPath, "utf8"));
		await fs.writeFile(manifestPath, JSON.stringify(old));
		assert.equal((await analyzeFailedRunForResume(dir, "1")).sourceManifest.language, "en-US");
		await assert.rejects(analyzeFailedRunForResume(dir, "2", "pt-BR"), /Só é possível retomar uma execução que falhou/);
		console.log("✓ a resumed run inherits the language; old manifests mean en-US");
	});
}
