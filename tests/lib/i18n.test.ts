import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isWrongLanguage, messages, parseLanguage } from "../../plugins/idea-refinement/lib/i18n.ts";
import { extractComponentScores } from "../../plugins/idea-refinement/lib/validation.ts";
import { validateResponse } from "../../plugins/idea-refinement/lib/response-validator.ts";
import { runResponseValidatorCheck } from "../../plugins/idea-refinement/lib/validator-check.ts";
import { analyzeFailedRunForResume, runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "../../plugins/idea-refinement/lib/workflow.ts";
import { PROSE, withDir, writeAgent } from "./fake-agent.ts";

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
