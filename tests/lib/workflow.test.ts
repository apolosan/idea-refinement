import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "../../plugins/idea-refinement/lib/workflow.ts";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "idea-refinement-tests-"));
	try {
		await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

/**
 * Creates a fake "pi" script that reads the system prompt from args
 * and outputs structured responses with marked sections.
 * The standard args from buildPiArgs are appended automatically by runStage.
 */
async function createFakePiScript(dir: string): Promise<{ command: string; args: string[] }> {
	const scriptPath = path.join(dir, "fake-pi.mjs");

	// Script reads --append-system-prompt from args (appended by buildPiArgs)
	const scriptContent = [
		`import { readFileSync } from "node:fs";`,
		`const args = process.argv.slice(2);`,
		`let sp = "";`,
		`for (let i = 0; i < args.length - 1; i++) {`,
		`  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i+1], "utf-8"); } catch {} break; }`,
		`}`,
		`function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }`,
		`let r;`,
		`if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {`,
		`  r = [tag("DIRECTIVE.md","# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),`,
		`       tag("LEARNING.md","# Learn\\n[HYP] First entry."),`,
		`       tag("CRITERIA.md","# Crit\\n## V\\nBefore/after with metrics."),`,
		`       tag("DIAGNOSIS.md","# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),`,
		`       tag("METRICS.md","# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),`,
		`       tag("BACKLOG.md","# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")`,
		`  ].join("\\n");`,
		`} else if (sp.includes("iterative idea development")) {`,
		`  r = ["# Response","## Loop framing","Analyzing focus.","## Focused loop diagnosis",`,
		`       "[FACT] Evidence: src/index.ts.","[FACT] More: lib/workflow.ts.","## Operational questions and applied external research","What to measure?",`,
		`       "## Minimum alternatives matrix","|Alt|P|M|B|C|R|","|---|---|---|---|---|---|","|A|X|Y|Z|L|N|","|B|X2|Y2|Z2|M|S|","|C|X3|Y3|Z3|H|Ma|",`,
		`       "## Current state vs. proposed state","before: baseline 5/10, after: target 7/10 (40% improvement)",`,
		`       "## Experiment protocol","Run tests.","## Iteration decision","Keep A. Adjust B.",`,
		`       "## Explicit discards of this iteration","Discard C.","## Next focuses","Test later.",`,
		`       "[INFERENCE] Bottleneck identified.","[RISK] Over-engineering risk."`,
		`  ].join("\\n");`,
		`} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {`,
		`  // Merged evaluate+learning: produce FEEDBACK.md, LEARNING.md, and BACKLOG.md in one pass`,
		`  const fb = ["# Feedback","## Overall verdict","Solid.","## Evidence supporting the verdict","[FACT] Template.",`,
		`       "## Before/after comparability evaluation","Before: x. After: y.","## Epistemic audit","Tags ok.",`,
		`       "## Criterion-by-criterion evaluation","Pass.","## Final iteration decision","Keep.",`,
		`       "## Objective recommendations for the next iteration","Evidence.","## Scoreboard",`,
		`       "Process Rigor score: 72/100","Material Result score: 68/100","Overall score: 70/100"`,
		`  ].join("\\n");`,
		`  r = [tag("FEEDBACK.md", fb),`,
		`       tag("LEARNING.md","# Learn\\n[HYP] Works.\\n[DECISION] Maintain."),`,
		`       tag("BACKLOG.md","# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|\\n|B2|P1|pend|Y|\\n|B3|P2|new|Z|")`,
		`  ].join("\\n");`,
		`} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {`,
		`  r = ["# Investigation Report","## Executive summary","Done.","## Context and investigation object","Analyzed.",`,
		`       "## Applied methodology","Iterative.","## Main findings (by criterion)","[FACT] Findings.",`,
		`       "## Score evolution (consolidated scoreboard)","70/100.","## Firm decisions and active hypotheses","[DECISION] OK.",`,
		`       "## Identified risks and mitigations","[RISK] Complex.","## Final recommendations","Proceed.",`,
		`       "## Cross-references (artifacts by loop)","All."`,
		`  ].join("\\n");`,
		`} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {`,
		`  r = ["# Action Checklist","## Immediate actions (P0)","- Validate [DECISION]",`,
		`       "## Short-term actions (P1)","- Implement","## Medium-term actions (P2)","- Monitor",`,
		`       "## Long-term actions (P3)","- Scale","## Dependencies between actions","P0->P1.",`,
		`       "## Acceptance criteria per action","Measurable."`,
		`  ].join("\\n");`,
		`} else {`,
		`  r = "DEFAULT len=" + sp.length;`,
		`}`,
		`process.stdout.write(JSON.stringify({type:"session"})+"\\n");`,
		`process.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:r}],model:"test",usage:{input:100,output:50,cacheRead:0,cacheWrite:0,totalTokens:150,cost:{total:0}},stopReason:"stop"}})+"\\n");`,
		`process.exit(0);`,
	].join("\n");

	await fs.writeFile(scriptPath, scriptContent, "utf-8");
	// Only provide command and base args (script path). Standard args are appended by runStage.
	return { command: process.execPath, args: [scriptPath] };
}

async function createReasoningRetryFakePi(dir: string): Promise<{ command: string; args: string[] }> {
	const scriptPath = path.join(dir, "fake-pi-reasoning-retry.mjs");
	const counterPath = path.join(dir, "reasoning-stage-invocations.txt");
	await fs.writeFile(counterPath, "0", "utf-8");
	const counterPathForScript = counterPath.replace(/\\/g, "\\\\");
	const reasoningError =
		"400 Error from provider: Extra inputs are not permitted, field: 'messages[6].reasoning', value: 'thinking trace'";
	const scriptContent = [
		`import { readFileSync, writeFileSync } from "node:fs";`,
		`const args = process.argv.slice(2);`,
		`let thinking = "";`,
		`for (let i = 0; i < args.length - 1; i++) {`,
		`  if (args[i] === "--thinking") thinking = args[i + 1];`,
		`}`,
		`const counterPath = ${JSON.stringify(counterPathForScript)};`,
		`const invocations = Number.parseInt(readFileSync(counterPath, "utf-8"), 10) || 0;`,
		`writeFileSync(counterPath, String(invocations + 1));`,
		`if (thinking && thinking !== "off") {`,
		`  process.stdout.write(JSON.stringify({ type: "session" }) + "\\n");`,
		`  process.stdout.write(JSON.stringify({`,
		`    type: "message_end",`,
		`    message: { role: "assistant", content: [], stopReason: "error", errorMessage: ${JSON.stringify(reasoningError)} },`,
		`  }) + "\\n");`,
		`  process.exit(1);`,
		`}`,
		`let sp = "";`,
		`for (let i = 0; i < args.length - 1; i++) {`,
		`  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i + 1], "utf-8"); } catch {} break; }`,
		`}`,
		`function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }`,
		`let r;`,
		`if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {`,
		`  r = [tag("DIRECTIVE.md","# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus.\\n## CREAT\\nExplore."), tag("LEARNING.md","# Learn\\n[HYP] Entry."), tag("CRITERIA.md","# Crit\\n## V\\nMetrics."), tag("DIAGNOSIS.md","# Diag\\n[FACT] Assessment.\\n## Current vs Proposed\\nCurrent: x. Proposed: y."), tag("METRICS.md","# Met\\n## M1\\n- Baseline: 3/10"), tag("BACKLOG.md","# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|")].join("\\n");`,
		`} else if (sp.includes("iterative idea development")) {`,
		`  r = ["# Response","## Loop framing","Loop.","## Focused loop diagnosis","[FACT] Evidence: src/index.ts.","[FACT] More: lib/workflow.ts.","## Operational questions and applied external research","Q?","## Minimum alternatives matrix","|Alt|P|M|B|C|R|","|---|---|---|---|---|---|","|A|X|Y|Z|L|N|","|B|X2|Y2|Z2|M|S|","|C|X3|Y3|Z3|H|Ma|","## Current state vs. proposed state","before: 5/10, after: 7/10","## Experiment protocol","Run.","## Iteration decision","Keep A.","## Explicit discards of this iteration","Discard C.","## Next focuses","Later.","[INFERENCE] Bottleneck.","[RISK] Risk."].join("\\n");`,
		`} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {`,
		`  const fb = ["# Feedback","## Overall verdict","Solid.","## Evidence supporting the verdict","[FACT] Template.","## Before/after comparability evaluation","Before: x. After: y.","## Epistemic audit","Tags ok.","## Criterion-by-criterion evaluation","Pass.","## Final iteration decision","Keep.","## Objective recommendations for the next iteration","Evidence.","## Scoreboard","Process Rigor score: 72/100","Material Result score: 68/100","Overall score: 70/100"].join("\\n");`,
		`  r = [tag("FEEDBACK.md", fb), tag("LEARNING.md","# Learn\\n[HYP] Works."), tag("BACKLOG.md","# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|")].join("\\n");`,
		`} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {`,
		`  r = ["# Investigation Report","## Executive summary","Done.","## Context and investigation object","Analyzed.","## Applied methodology","Iterative.","## Main findings (by criterion)","[FACT] Findings.","## Score evolution (consolidated scoreboard)","70/100.","## Firm decisions and active hypotheses","[DECISION] OK.","## Identified risks and mitigations","[RISK] Complex.","## Final recommendations","Proceed.","## Cross-references (artifacts by loop)","All."].join("\\n");`,
		`} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {`,
		`  r = ["# Action Checklist","## Immediate actions (P0)","- Validate","## Short-term actions (P1)","- Implement","## Medium-term actions (P2)","- Monitor","## Long-term actions (P3)","- Scale","## Dependencies between actions","P0->P1.","## Acceptance criteria per action","Measurable."].join("\\n");`,
		`} else { r = "DEFAULT"; }`,
		`process.stdout.write(JSON.stringify({ type: "session" }) + "\\n");`,
		`process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: r }], model: "test", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } }, stopReason: "stop" } }) + "\\n");`,
		`process.exit(0);`,
	].join("\n");
	await fs.writeFile(scriptPath, scriptContent, "utf-8");
	return { command: process.execPath, args: [scriptPath] };
}

async function createEvaluateScoreScript(
	dir: string,
	attemptModes: Array<"valid" | "missing" | "malformed">,
): Promise<{ command: string; args: string[]; counterPath: string }> {
	const scriptPath = path.join(dir, "fake-pi-score-gate.mjs");
	const counterPath = path.join(dir, "score-attempt-counter.txt");
	await fs.writeFile(counterPath, "0", "utf-8");
	const dirForScript = dir.replace(/\\/g, "\\\\");
	const attemptModesJson = JSON.stringify(attemptModes);
	const scriptLines = [
		'import { readFileSync, writeFileSync } from "node:fs";',
		'import { join } from "node:path";',
		'const args = process.argv.slice(2);',
		'let sp = "";',
		'for (let i = 0; i < args.length - 1; i++) {',
		'  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i+1], "utf-8"); } catch {} break; }',
		'}',
		'function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }',
		`const attemptModes = ${attemptModesJson};`,
		'let r;',
		'if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {',
		'  r = [',
		'    tag("DIRECTIVE.md", "# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),',
		'    tag("LEARNING.md", "# Learn\\n[HYP] First entry."),',
		'    tag("CRITERIA.md", "# Crit\\n## V\\nBefore/after with metrics."),',
		'    tag("DIAGNOSIS.md", "# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),',
		'    tag("METRICS.md", "# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),',
		'    tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")',
		'  ].join("\\n");',
		'} else if (sp.includes("iterative idea development")) {',
		'  r = [',
		'    "# Response", "## Loop framing", "Analyzing focus.", "## Focused loop diagnosis",',
		'    "[FACT] Evidence: src/index.ts.", "[FACT] More: lib/workflow.ts.", "## Operational questions and applied external research", "What to measure?",',
		'    "## Minimum alternatives matrix", "|Alt|P|M|B|C|R|", "|---|---|---|---|---|---|", "|A|X|Y|Z|L|N|", "|B|X2|Y2|Z2|M|S|", "|C|X3|Y3|Z3|H|Ma|",',
		'    "## Current state vs. proposed state", "before: baseline 5/10, after: target 7/10 (40% improvement)",',
		'    "## Experiment protocol", "Run tests.", "## Iteration decision", "Keep A. Adjust B.",',
		'    "## Explicit discards of this iteration", "Discard C.", "## Next focuses", "Test later.",',
		'    "[INFERENCE] Bottleneck identified.", "[RISK] Over-engineering risk."',
		'  ].join("\\n");',
		'} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {',
		`  const counterFile = join("${dirForScript}", "score-attempt-counter.txt");`,
		'  let count = parseInt(readFileSync(counterFile, "utf-8"), 10);',
		'  count++;',
		'  writeFileSync(counterFile, String(count), "utf-8");',
		'  const mode = attemptModes[Math.min(count - 1, attemptModes.length - 1)] ?? "valid";',
		'  const lines = [',
		'    "# Feedback", "## Overall verdict", "Solid.", "## Evidence supporting the verdict", "[FACT] Template.",',
		'    "## Before/after comparability evaluation", "Before: x. After: y.", "## Epistemic audit", "Tags ok.",',
		'    "## Criterion-by-criterion evaluation", "Pass.", "## Final iteration decision", "Keep.",',
		'    "## Objective recommendations for the next iteration", "Evidence.", "## Scoreboard",',
		'    "Process Rigor score: 72/100", "Material Result score: 68/100"',
		'  ];',
		'  if (mode === "valid") lines.push("Overall score: 70/100");',
		'  if (mode === "malformed") lines.push("Overall score: N/A");',
		'  const fb = lines.join("\\n");',
		'  r = [',
		'    tag("FEEDBACK.md", fb),',
		'    tag("LEARNING.md", "# Learn\\n[HYP] Works.\\n[DECISION] Maintain."),',
		'    tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|\\n|B2|P1|pend|Y|\\n|B3|P2|new|Z|")',
		'  ].join("\\n");',
		'} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {',
		'  r = [',
		'    "# Investigation Report", "## Executive summary", "Done.", "## Context and investigation object", "Analyzed.",',
		'    "## Applied methodology", "Iterative.", "## Main findings (by criterion)", "[FACT] Findings.",',
		'    "## Score evolution (consolidated scoreboard)", "70/100.", "## Firm decisions and active hypotheses", "[DECISION] OK.",',
		'    "## Identified risks and mitigations", "[RISK] Complex.", "## Final recommendations", "Proceed.",',
		'    "## Cross-references (artifacts by loop)", "All."',
		'  ].join("\\n");',
		'} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {',
		'  r = [',
		'    "# Action Checklist", "## Immediate actions (P0)", "- Validate [DECISION]",',
		'    "## Short-term actions (P1)", "- Implement", "## Medium-term actions (P2)", "- Monitor",',
		'    "## Long-term actions (P3)", "- Scale", "## Dependencies between actions", "P0->P1.",',
		'    "## Acceptance criteria per action", "Measurable."',
		'  ].join("\\n");',
		'} else {',
		'  r = "DEFAULT len=" + sp.length;',
		'}',
		'process.stdout.write(JSON.stringify({type:"session"})+"\\n");',
		'process.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:r}],model:"test",usage:{input:100,output:50,cacheRead:0,cacheWrite:0,totalTokens:150,cost:{total:0}},stopReason:"stop"}})+"\\n");',
		'process.exit(0);',
	].join("\n");
	await fs.writeFile(scriptPath, scriptLines, "utf-8");
	return { command: process.execPath, args: [scriptPath], counterPath };
}

export async function run(): Promise<void> {
	await withTempDir(async (dir) => {
		const events: string[] = [];
		const statuses: string[] = [];

		const invocation = await createFakePiScript(dir);

		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test idea for unit testing the workflow orchestrator",
			loops: 1,
			modelPattern: undefined,
			thinkingLevel: undefined,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: (evt) => events.push(evt.type),
			invocation,
		});

		assert.ok(result.callDir.includes("artifacts_call_"));
		assert.ok(result.relativeCallDir.includes("artifacts_call_"));
		assert.equal(result.manifest.status, "success");
		assert.equal(result.manifest.requestedLoops, 1);
		assert.equal(result.manifest.completedLoops, 1);
		assert.ok(result.manifest.bootstrap.status === "success" || result.manifest.bootstrap.status === "failed");

		// Verify created files (manifest stores relative paths, resolve against dir)
		for (const filePath of Object.values(result.manifest.files)) {
			await fs.access(path.resolve(dir, filePath));
		}
		await fs.access(path.join(result.callDir, "run.json"));
		await fs.access(path.resolve(dir, result.manifest.auxiliaryFiles.guardAuditLog));
		// S-01 fix: guard-denials.jsonl must be 0o600 so blocked-path attempts are not
		// world-readable on multi-user hosts. Skipped on Windows where POSIX modes are
		// not honored.
		if (process.platform !== "win32") {
			const guardStat = await fs.stat(path.resolve(dir, result.manifest.auxiliaryFiles.guardAuditLog));
			const guardMode = (guardStat.mode & 0o777).toString(8);
			assert.equal(guardMode, "600", `guard-denials.jsonl must be 0o600, got ${guardMode}`);
		}

		// X1 fix: minimum content assertions for bootstrap artifacts
		const directive = await fs.readFile(path.resolve(dir, result.manifest.files.directive), "utf-8");
		assert.ok(directive.includes("Selected Policy:"), "DIRECTIVE.md must contain 'Selected Policy:'");

		const backlog = await fs.readFile(path.resolve(dir, result.manifest.files.backlog), "utf-8");
		assert.ok(/P[0-3]/.test(backlog), "BACKLOG.md must contain at least one priority P0-P3");

		const learning = await fs.readFile(path.resolve(dir, result.manifest.files.learning), "utf-8");
		assert.ok(/\[HYP\]|\[FACT\]|\[DECISION\]|\[INFERENCE\]|\[RISK\]/.test(learning), "LEARNING.md must contain an epistemic tag");

		const diagnosis = await fs.readFile(path.resolve(dir, result.manifest.files.diagnosis), "utf-8");
		assert.ok(diagnosis.includes("[FACT]"), "DIAGNOSIS.md must contain at least one [FACT]");

		const metrics = await fs.readFile(path.resolve(dir, result.manifest.files.metrics), "utf-8");
		assert.ok(metrics.includes("Baseline") || metrics.includes("## M"), "METRICS.md must contain Baseline or metric section");

		const criteria = await fs.readFile(path.resolve(dir, result.manifest.files.criteria), "utf-8");
		assert.ok(criteria.includes("## V") || criteria.includes("Vision"), "CRITERIA.md must contain validation vision");

		// C1 fix: Verify report and checklist stages are properly tracked
		assert.equal(result.manifest.report.status, "success");
		assert.equal(result.manifest.checklist.status, "success");

		// Verify loop structure
		assert.equal(result.manifest.loops.length, 1);
		const loop = result.manifest.loops[0];
		assert.equal(loop.loopNumber, 1);
		assert.ok(loop.randomNumber >= 1 && loop.randomNumber <= 100);
		assert.equal(loop.score, 70);
		// F-02 fix: the 60/40 formula sub-scores must be captured and persisted on the manifest.
		// The fake script emits Process Rigor=72, Material Result=68, Overall=70; expected
		// rounded score is 68*0.6 + 72*0.4 = 69.6 -> 70 (matches Overall within tolerance).
		assert.ok(loop.scoreComponents, "scoreComponents must be persisted on the loop entry");
		assert.equal(loop.scoreComponents.processRigor, 72);
		assert.equal(loop.scoreComponents.materialResult, 68);
		assert.equal(loop.scoreComponents.overall, 70);
		assert.equal(loop.scoreComponents.complete, true);
		assert.ok(loop.backlogPath.includes("loop_01/BACKLOG.md"));
		assert.deepEqual(loop.rawAttemptPaths, { develop: [], evaluate: [], learning: [] });
		assert.ok(loop.stages.develop.status === "success" || loop.stages.develop.status === "failed");
		assert.ok(loop.stages.evaluate.status === "success" || loop.stages.evaluate.status === "failed");
		assert.ok(loop.stages.learning.status === "success" || loop.stages.learning.status === "failed");
		// F-03 fix: 'stages.learning' is a synthetic alias of 'stages.evaluate' (single subprocess).
		// It must be marked so audit tools that sum token usage by stage do not double-count
		// the same usage block.
		assert.equal(loop.stages.learning.synthetic, true, "stages.learning.synthetic must be true after loop completion");
		// F-03 fix: 'stages.learning.usage' must be a value-copy (deep clone) of 'stages.evaluate.usage',
		// not a shared reference. Mutating one must not affect the other.
		assert.ok(loop.stages.learning.usage, "stages.learning.usage must be populated");
		assert.ok(loop.stages.evaluate.usage, "stages.evaluate.usage must be populated");
		assert.notEqual(loop.stages.learning.usage, loop.stages.evaluate.usage, "stages.learning.usage and stages.evaluate.usage must not share a reference");
		// Even if we mutate learning.usage, evaluate.usage must remain unchanged.
		const evaluateUsageBefore = JSON.parse(JSON.stringify(loop.stages.evaluate.usage));
		loop.stages.learning.usage!.turns = 9999;
		loop.stages.learning.usage!.input = 12345;
		assert.deepEqual(loop.stages.evaluate.usage, evaluateUsageBefore, "mutating stages.learning.usage must not affect stages.evaluate.usage");

		// Verify events
		assert.ok(events.includes("workflow_started"));
		assert.ok(events.includes("workflow_completed") || events.includes("workflow_failed"));
		console.log("✓ runIdeaRefinementWorkflow executes complete workflow with 1 loop");
	});

	// B21: bootstrap should terminate early when a valid payload is emitted but the subprocess keeps looping.
	await withTempDir(async (dir) => {
		const scriptPath = path.join(dir, "fake-pi-bootstrap-loop.mjs");
		const scriptLines = [
			'import { readFileSync } from "node:fs";',
			'function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }',
			'const validBootstrap = [',
			'  tag("DIRECTIVE.md", "# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),',
			'  tag("LEARNING.md", "# Learn\\n[HYP] First entry."),',
			'  tag("CRITERIA.md", "# Crit\\n## V\\nBefore/after with metrics."),',
			'  tag("DIAGNOSIS.md", "# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),',
			'  tag("METRICS.md", "# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),',
			'  tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")',
			'].join("\\n");',
			'const validResponse = ["# Response","## Loop framing","Analyzing focus.","## Focused loop diagnosis","[FACT] Evidence: src/index.ts.","[FACT] More: lib/workflow.ts.","## Operational questions and applied external research","What to measure?","## Minimum alternatives matrix","|Alt|P|M|B|C|R|","|---|---|---|---|---|---|","|A|X|Y|Z|L|N|","|B|X2|Y2|Z2|M|S|","## Current state vs. proposed state","before: baseline 5/10, after: target 7/10 (40% improvement)","## Experiment protocol","Run tests.","## Iteration decision","Keep A. Adjust B.","## Explicit discards of this iteration","Discard C.","## Next focuses","Test later.","[INFERENCE] Bottleneck identified.","[RISK] Over-engineering risk."].join("\\n");',
			'const validFeedback = [',
			'  tag("FEEDBACK.md", ["# Feedback","## Overall verdict","Solid.","## Evidence supporting the verdict","[FACT] Template.","## Before/after comparability evaluation","Before: x. After: y.","## Epistemic audit","Tags ok.","## Criterion-by-criterion evaluation","Pass.","## Final iteration decision","Keep.","## Objective recommendations for the next iteration","Evidence.","## Scoreboard","Process Rigor score: 72/100","Material Result score: 68/100","Overall score: 70/100"].join("\\n")),',
			'  tag("LEARNING.md", "# Learn\\n[HYP] Works.\\n[DECISION] Maintain."),',
			'  tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|\\n|B2|P1|pend|Y|\\n|B3|P2|new|Z|")',
			'].join("\\n");',
			'const validReport = ["# Investigation Report","## Executive summary","Done.","## Context and investigation object","Analyzed.","## Applied methodology","Iterative.","## Main findings (by criterion)","[FACT] Findings.","## Score evolution (consolidated scoreboard)","70/100.","## Firm decisions and active hypotheses","[DECISION] OK.","## Identified risks and mitigations","[RISK] Complex.","## Final recommendations","Proceed.","## Cross-references (artifacts by loop)","All."].join("\\n");',
			'const validChecklist = ["# Action Checklist","## Immediate actions (P0)","- Validate [DECISION]","## Short-term actions (P1)","- Implement","## Medium-term actions (P2)","- Monitor","## Long-term actions (P3)","- Scale","## Dependencies between actions","P0->P1.","## Acceptance criteria per action","Measurable."].join("\\n");',
			'let systemPrompt = "";',
			'const args = process.argv.slice(2);',
			'for (let i = 0; i < args.length - 1; i++) { if (args[i] === "--append-system-prompt") { systemPrompt = readFileSync(args[i+1], "utf8"); break; } }',
			'function out(event) { process.stdout.write(JSON.stringify(event) + "\\n"); }',
			'let spamTimer;',
			'process.on("SIGTERM", () => { try { clearInterval(spamTimer); } catch {} process.exit(0); });',
			'out({ type: "session" });',
			'if (systemPrompt.includes("initial artifacts") || systemPrompt.includes("bootstrap artifacts")) {',
			'  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: validBootstrap }], model: "test", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0 } }, stopReason: "stop" } });',
			'  spamTimer = setInterval(() => {',
			'    out({ type: "message_update", assistantMessageEvent: { type: "thinking_start" }, message: { role: "assistant" } });',
			'    out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "bootstrap-loop" }], model: "test", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } }, stopReason: "stop" } });',
			'  }, 100);',
			'} else if (systemPrompt.includes("iterative idea development")) {',
			'  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: validResponse }], model: "test", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0 } }, stopReason: "stop" } });',
			'  process.exit(0);',
			'} else if (systemPrompt.includes("combined evaluation") || systemPrompt.includes("evaluation and learning consolidation")) {',
			'  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: validFeedback }], model: "test", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0 } }, stopReason: "stop" } });',
			'  process.exit(0);',
			'} else if (systemPrompt.includes("consolidating") || systemPrompt.includes("Investigation Report")) {',
			'  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: validReport }], model: "test", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0 } }, stopReason: "stop" } });',
			'  process.exit(0);',
			'} else {',
			'  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: validChecklist }], model: "test", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0 } }, stopReason: "stop" } });',
			'  process.exit(0);',
			'}',
		].join("\n");
		await fs.writeFile(scriptPath, scriptLines, "utf-8");
		const invocation = { command: process.execPath, args: [scriptPath] };
		const start = Date.now();
		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Bootstrap loop escape test",
			loops: 1,
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});
		const elapsed = Date.now() - start;
		assert.equal(result.manifest.status, "success");
		assert.ok(elapsed < 20000, `Expected workflow to escape looping bootstrap quickly (not hang indefinitely), got ${elapsed}ms`);
		console.log("✓ B21: workflow escapes looping bootstrap after valid payload capture");
	});

	// B22: Test bootstrap retry logic - first 2 attempts fail marker parsing, 3rd succeeds
	await withTempDir(async (dir) => {
		const counterPath = path.join(dir, "attempt-counter.txt");
		await fs.writeFile(counterPath, "0", "utf-8");

		// Write the fake pi script that uses a counter file to track attempts
		const scriptPath = path.join(dir, "fake-pi-retry.mjs");
		const dirForScript = dir.replace(/\\/g, "\\\\");
		const scriptLines = [
			'import { readFileSync, writeFileSync } from "node:fs";',
			'import { join } from "node:path";',
			'const args = process.argv.slice(2);',
			'let sp = "";',
			'for (let i = 0; i < args.length - 1; i++) {',
			'  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i+1], "utf-8"); } catch {} break; }',
			'}',
			'function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }',
			'let r;',
			'if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {',
			`  const counterFile = join("${dirForScript}", "attempt-counter.txt");`,
			'  let count = parseInt(readFileSync(counterFile, "utf-8"), 10);',
			'  count++;',
			'  writeFileSync(counterFile, String(count), "utf-8");',
			'  if (count <= 2) {',
			'    r = "This response has no markers at all. Just plain text.";',
			'  } else {',
			'    r = [',
			'      tag("DIRECTIVE.md", "# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),',
			'      tag("LEARNING.md", "# Learn\\n[HYP] First entry."),',
			'      tag("CRITERIA.md", "# Crit\\n## V\\nBefore/after with metrics."),',
			'      tag("DIAGNOSIS.md", "# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),',
			'      tag("METRICS.md", "# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),',
			'      tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")',
			'    ].join("\\n");',
			'  }',
			'} else if (sp.includes("iterative idea development")) {',
			'  r = [',
			'    "# Response", "## Loop framing", "Analyzing focus.", "## Focused loop diagnosis",',
			'    "[FACT] Evidence: src/index.ts.", "[FACT] More: lib/workflow.ts.", "## Operational questions and applied external research", "What to measure?",',
			'    "## Minimum alternatives matrix", "|Alt|P|M|B|C|R|", "|---|---|---|---|---|---|", "|A|X|Y|Z|L|N|", "|B|X2|Y2|Z2|M|S|", "|C|X3|Y3|Z3|H|Ma|",',
			'    "## Current state vs. proposed state", "before: baseline 5/10, after: target 7/10 (40% improvement)",',
			'    "## Experiment protocol", "Run tests.", "## Iteration decision", "Keep A. Adjust B.",',
			'    "## Explicit discards of this iteration", "Discard C.", "## Next focuses", "Test later.",',
			'    "[INFERENCE] Bottleneck identified.", "[RISK] Over-engineering risk."',
			'  ].join("\\n");',
			'} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {',
			'  const fb = [',
			'    "# Feedback", "## Overall verdict", "Solid.", "## Evidence supporting the verdict", "[FACT] Template.",',
			'    "## Before/after comparability evaluation", "Before: x. After: y.", "## Epistemic audit", "Tags ok.",',
			'    "## Criterion-by-criterion evaluation", "Pass.", "## Final iteration decision", "Keep.",',
			'    "## Objective recommendations for the next iteration", "Evidence.", "## Scoreboard",',
			'    "Process Rigor score: 72/100", "Material Result score: 68/100", "Overall score: 70/100"',
			'  ].join("\\n");',
			'  r = [',
			'    tag("FEEDBACK.md", fb),',
			'    tag("LEARNING.md", "# Learn\\n[HYP] Works.\\n[DECISION] Maintain."),',
			'    tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|\\n|B2|P1|pend|Y|\\n|B3|P2|new|Z|")',
			'  ].join("\\n");',
			'} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {',
			'  r = [',
			'    "# Investigation Report", "## Executive summary", "Done.", "## Context and investigation object", "Analyzed.",',
			'    "## Applied methodology", "Iterative.", "## Main findings (by criterion)", "[FACT] Findings.",',
			'    "## Score evolution (consolidated scoreboard)", "70/100.", "## Firm decisions and active hypotheses", "[DECISION] OK.",',
			'    "## Identified risks and mitigations", "[RISK] Complex.", "## Final recommendations", "Proceed.",',
			'    "## Cross-references (artifacts by loop)", "All."',
			'  ].join("\\n");',
			'} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {',
			'  r = [',
			'    "# Action Checklist", "## Immediate actions (P0)", "- Validate [DECISION]",',
			'    "## Short-term actions (P1)", "- Implement", "## Medium-term actions (P2)", "- Monitor",',
			'    "## Long-term actions (P3)", "- Scale", "## Dependencies between actions", "P0->P1.",',
			'    "## Acceptance criteria per action", "Measurable."',
			'  ].join("\\n");',
			'} else {',
			'  r = "DEFAULT len=" + sp.length;',
			'}',
			'process.stdout.write(JSON.stringify({type:"session"})+"\\n");',
			'process.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:r}],model:"test",usage:{input:100,output:50,cacheRead:0,cacheWrite:0,totalTokens:150,cost:{total:0}},stopReason:"stop"}})+"\\n");',
			'process.exit(0);',
		];

		await fs.writeFile(scriptPath, scriptLines.join("\n"), "utf-8");
		const invocation = { command: process.execPath, args: [scriptPath] };

		const statuses: string[] = [];
		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test bootstrap retry logic",
			loops: 1,
			modelPattern: undefined,
			thinkingLevel: undefined,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: () => {},
			invocation,
		});

		// Verify workflow succeeded despite 2 failed bootstrap attempts
		assert.equal(result.manifest.status, "success", "Workflow should succeed after retry");

		// Verify the counter shows 3 attempts were made
		const finalCount = parseInt(await fs.readFile(counterPath, "utf-8"), 10);
		assert.equal(finalCount, 3, `Expected 3 bootstrap attempts, got ${finalCount}`);

		// Verify status messages mention retry attempts
		const retryMessages = statuses.filter(s => s.includes("attempt"));
		assert.ok(retryMessages.length >= 2, `Expected at least 2 retry status messages, got ${retryMessages.length}`);

		// Verify bootstrap-raw-attempt files were created for failed attempts
		const attempt1File = path.join(result.callDir, "bootstrap-raw-attempt-1.md");
		const attempt2File = path.join(result.callDir, "bootstrap-raw-attempt-2.md");
		await fs.access(attempt1File);
		await fs.access(attempt2File);

		// Verify bootstrap artifacts were written from the successful 3rd attempt
		const directive = await fs.readFile(path.resolve(dir, result.manifest.files.directive), "utf-8");
		assert.ok(directive.includes("Selected Policy:"), "DIRECTIVE.md should be from successful attempt");

		console.log("✓ B22: bootstrap retry logic works (fails 2x, succeeds on 3rd)");
	});

	// B23: evaluate+learning retry logic - first attempt returns truncated FEEDBACK block, second succeeds
	await withTempDir(async (dir) => {
		const counterPath = path.join(dir, "evaluate-attempt-counter.txt");
		await fs.writeFile(counterPath, "0", "utf-8");

		const scriptPath = path.join(dir, "fake-pi-evaluate-retry.mjs");
		const dirForScript = dir.replace(/\\/g, "\\\\");
		const scriptLines = [
			'import { readFileSync, writeFileSync } from "node:fs";',
			'import { join } from "node:path";',
			'const args = process.argv.slice(2);',
			'let sp = "";',
			'for (let i = 0; i < args.length - 1; i++) {',
			'  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i+1], "utf-8"); } catch {} break; }',
			'}',
			'function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }',
			'let r;',
			'if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {',
			'  r = [',
			'    tag("DIRECTIVE.md", "# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),',
			'    tag("LEARNING.md", "# Learn\\n[HYP] First entry."),',
			'    tag("CRITERIA.md", "# Crit\\n## V\\nBefore/after with metrics."),',
			'    tag("DIAGNOSIS.md", "# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),',
			'    tag("METRICS.md", "# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),',
			'    tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")',
			'  ].join("\\n");',
			'} else if (sp.includes("iterative idea development")) {',
			'  r = [',
			'    "# Response", "## Loop framing", "Analyzing focus.", "## Focused loop diagnosis",',
			'    "[FACT] Evidence: src/index.ts.", "[FACT] More: lib/workflow.ts.", "## Operational questions and applied external research", "What to measure?",',
			'    "## Minimum alternatives matrix", "|Alt|P|M|B|C|R|", "|---|---|---|---|---|---|", "|A|X|Y|Z|L|N|", "|B|X2|Y2|Z2|M|S|", "|C|X3|Y3|Z3|H|Ma|",',
			'    "## Current state vs. proposed state", "before: baseline 5/10, after: target 7/10 (40% improvement)",',
			'    "## Experiment protocol", "Run tests.", "## Iteration decision", "Keep A. Adjust B.",',
			'    "## Explicit discards of this iteration", "Discard C.", "## Next focuses", "Test later.",',
			'    "[INFERENCE] Bottleneck identified.", "[RISK] Over-engineering risk."',
			'  ].join("\\n");',
			'} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {',
			`  const counterFile = join("${dirForScript}", "evaluate-attempt-counter.txt");`,
			'  let count = parseInt(readFileSync(counterFile, "utf-8"), 10);',
			'  count++;',
			'  writeFileSync(counterFile, String(count), "utf-8");',
			'  if (count === 1) {',
			'    r = "<<<BEGIN FILE: FEEDBACK.md>>>\\n# FEEDBACK\\nThis first attempt is intentionally truncated before the end marker.";',
			'  } else {',
			'    const fb = [',
			'      "# Feedback", "## Overall verdict", "Solid.", "## Evidence supporting the verdict", "[FACT] Template.",',
			'      "## Before/after comparability evaluation", "Before: x. After: y.", "## Epistemic audit", "Tags ok.",',
			'      "## Criterion-by-criterion evaluation", "Pass.", "## Final iteration decision", "Keep.",',
			'      "## Objective recommendations for the next iteration", "Evidence.", "## Scoreboard",',
			'      "Process Rigor score: 72/100", "Material Result score: 68/100", "Overall score: 70/100"',
			'    ].join("\\n");',
			'    r = [',
			'      tag("FEEDBACK.md", fb),',
			'      tag("LEARNING.md", "# Learn\\n[HYP] Works.\\n[DECISION] Maintain."),',
			'      tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|X|\\n|B2|P1|pend|Y|\\n|B3|P2|new|Z|")',
			'    ].join("\\n");',
			'  }',
			'} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {',
			'  r = [',
			'    "# Investigation Report", "## Executive summary", "Done.", "## Context and investigation object", "Analyzed.",',
			'    "## Applied methodology", "Iterative.", "## Main findings (by criterion)", "[FACT] Findings.",',
			'    "## Score evolution (consolidated scoreboard)", "70/100.", "## Firm decisions and active hypotheses", "[DECISION] OK.",',
			'    "## Identified risks and mitigations", "[RISK] Complex.", "## Final recommendations", "Proceed.",',
			'    "## Cross-references (artifacts by loop)", "All."',
			'  ].join("\\n");',
			'} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {',
			'  r = [',
			'    "# Action Checklist", "## Immediate actions (P0)", "- Validate [DECISION]",',
			'    "## Short-term actions (P1)", "- Implement", "## Medium-term actions (P2)", "- Monitor",',
			'    "## Long-term actions (P3)", "- Scale", "## Dependencies between actions", "P0->P1.",',
			'    "## Acceptance criteria per action", "Measurable."',
			'  ].join("\\n");',
			'} else {',
			'  r = "DEFAULT len=" + sp.length;',
			'}',
			'process.stdout.write(JSON.stringify({type:"session"})+"\\n");',
			'process.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:r}],model:"test",usage:{input:100,output:50,cacheRead:0,cacheWrite:0,totalTokens:150,cost:{total:0}},stopReason:"stop"}})+"\\n");',
			'process.exit(0);',
		];

		await fs.writeFile(scriptPath, scriptLines.join("\n"), "utf-8");
		const invocation = { command: process.execPath, args: [scriptPath] };
		const statuses: string[] = [];

		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test evaluate retry logic",
			loops: 1,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: () => {},
			invocation,
		});

		assert.equal(result.manifest.status, "success", "Workflow should succeed after evaluate retry");
		const finalCount = parseInt(await fs.readFile(counterPath, "utf-8"), 10);
		assert.equal(finalCount, 2, `Expected 2 evaluate attempts, got ${finalCount}`);
		const rawAttemptFile = path.join(result.callDir, "loops", "loop_01", "evaluate-raw-attempt-1.md");
		await fs.access(rawAttemptFile);
		assert.ok(statuses.some((s) => s.includes("evaluate output parse failed on attempt 1/3")));
		const feedback = await fs.readFile(path.join(result.callDir, "FEEDBACK.md"), "utf-8");
		assert.ok(feedback.includes("Overall score: 70/100"));

		console.log("✓ B23: evaluate+learning retry logic works (truncated 1x, succeeds on 2nd)");
	});

	// B24: evaluate+learning retry logic - first attempt is markerless meta-commentary, second succeeds
	await withTempDir(async (dir) => {
		const counterPath = path.join(dir, "evaluate-markerless-counter.txt");
		await fs.writeFile(counterPath, "0", "utf-8");

		const scriptPath = path.join(dir, "fake-pi-evaluate-markerless-retry.mjs");
		const dirForScript = dir.replace(/\\/g, "\\\\");
		const scriptLines = [
			'import { readFileSync, writeFileSync } from "node:fs";',
			'import { join } from "node:path";',
			'const args = process.argv.slice(2);',
			'let sp = "";',
			'for (let i = 0; i < args.length - 1; i++) {',
			'  if (args[i] === "--append-system-prompt") { try { sp = readFileSync(args[i+1], "utf-8"); } catch {} break; }',
			'}',
			'let stdinPrompt = "";',
			'try { stdinPrompt = readFileSync(0, "utf-8"); } catch {}',
			'function tag(n, c) { return "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n<<<END FILE: " + n + ">>>"; }',
			'let r;',
			'if (sp.includes("initial artifacts") || sp.includes("bootstrap artifacts")) {',
			'  r = [',
			'    tag("DIRECTIVE.md", "# Dir\\nSelected Policy: OPTIMIZATION\\n## OPT\\nFocus on measurable improvement.\\n## CREAT\\nExplore novel approaches."),',
			'    tag("LEARNING.md", "# Learn\\n[HYP] First entry."),',
			'    tag("CRITERIA.md", "# Crit\\n## V\\nBefore/after with metrics."),',
			'    tag("DIAGNOSIS.md", "# Diag\\n[FACT] Initial assessment.\\n[INF] Key inference.\\n## Current vs Proposed\\nCurrent: unvalidated. Proposed: structured."),',
			'    tag("METRICS.md", "# Met\\n## M1\\n- Scale: 1-10\\n- Baseline: 3/10\\n- Target: 7/10"),',
			'    tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|pend|Validate|\\n|B2|P1|pend|Explore|")',
			'  ].join("\\n");',
			'} else if (sp.includes("iterative idea development")) {',
			'  r = [',
			'    "# Response", "## Loop framing", "Analyzing focus.", "## Focused loop diagnosis",',
			'    "[FACT] Evidence: src/index.ts.", "[FACT] More: lib/workflow.ts.", "## Operational questions and applied external research", "What to measure?",',
			'    "## Minimum alternatives matrix", "|Alt|P|M|B|C|R|", "|---|---|---|---|---|---|", "|A|X|Y|Z|L|N|", "|B|X2|Y2|Z2|M|S|", "|C|X3|Y3|Z3|H|Ma|",',
			'    "## Current state vs. proposed state", "before: baseline 5/10, after: target 7/10 (40% improvement)",',
			'    "## Experiment protocol", "Run tests.", "## Iteration decision", "Keep A. Adjust B.",',
			'    "## Explicit discards of this iteration", "Discard C.", "## Next focuses", "Test later.",',
			'    "[INFERENCE] Bottleneck identified.", "[RISK] Over-engineering risk."',
			'  ].join("\\n");',
			'} else if (sp.includes("combined evaluation") || sp.includes("evaluation and learning consolidation")) {',
			`  const counterFile = join("${dirForScript}", "evaluate-markerless-counter.txt");`,
			'  let count = parseInt(readFileSync(counterFile, "utf-8"), 10);',
			'  count++;',
			'  writeFileSync(counterFile, String(count), "utf-8");',
			'  if (count === 1) {',
			'    r = "I see — the workflow protects existing artifact paths. The instruction says I must return three files using the marker contract. The instruction is clear that I must Return EXACTLY three Markdown files."; ',
			'  } else {',
			'    if (!stdinPrompt.includes("Do not explain tool restrictions")) { throw new Error("retry prompt did not include markerless-output guard"); }',
			'    const fb = [',
			'      "# Feedback", "## Overall verdict", "Recovered.", "## Evidence supporting the verdict", "[FACT] Retry prompt blocked meta-commentary.",',
			'      "## Before/after comparability evaluation", "Before: markerless. After: marked files.", "## Epistemic audit", "Tags ok.",',
			'      "## Criterion-by-criterion evaluation", "Pass.", "## Final iteration decision", "Keep.",',
			'      "## Objective recommendations for the next iteration", "Continue.", "## Scoreboard",',
			'      "Process Rigor score: 75/100", "Material Result score: 71/100", "Overall score: 72/100"',
			'    ].join("\\n");',
			'    r = [',
			'      tag("FEEDBACK.md", fb),',
			'      tag("LEARNING.md", "# Learn\\n[HYP] Markerless retry recovered.\\n[DECISION] Keep output-only retry guard."),',
			'      tag("BACKLOG.md", "# BL\\n|ID|P|S|D|\\n|---|---|---|---|\\n|B1|P0|done|Recover markerless evaluate output|\\n|B2|P1|pend|Monitor retries|")',
			'    ].join("\\n");',
			'  }',
			'} else if (sp.includes("consolidating") || sp.includes("Investigation Report")) {',
			'  r = ["# Investigation Report", "## Executive summary", "Done.", "## Context and investigation object", "Analyzed.", "## Applied methodology", "Iterative.", "## Main findings (by criterion)", "[FACT] Findings.", "## Score evolution (consolidated scoreboard)", "72/100.", "## Firm decisions and active hypotheses", "[DECISION] OK.", "## Identified risks and mitigations", "[RISK] Complex.", "## Final recommendations", "Proceed.", "## Cross-references (artifacts by loop)", "All."].join("\\n");',
			'} else if (sp.includes("action checklist") || sp.includes("Action Checklist")) {',
			'  r = ["# Action Checklist", "## Immediate actions (P0)", "- Validate [DECISION]", "## Short-term actions (P1)", "- Implement", "## Medium-term actions (P2)", "- Monitor", "## Long-term actions (P3)", "- Scale", "## Dependencies between actions", "P0->P1.", "## Acceptance criteria per action", "Measurable."].join("\\n");',
			'} else {',
			'  r = "DEFAULT len=" + sp.length;',
			'}',
			'process.stdout.write(JSON.stringify({type:"session"})+"\\n");',
			'process.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:r}],model:"test",usage:{input:100,output:50,cacheRead:0,cacheWrite:0,totalTokens:150,cost:{total:0}},stopReason:"stop"}})+"\\n");',
			'process.exit(0);',
		];

		await fs.writeFile(scriptPath, scriptLines.join("\n"), "utf-8");
		const invocation = { command: process.execPath, args: [scriptPath] };
		const statuses: string[] = [];

		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test markerless evaluate retry logic",
			loops: 1,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: () => {},
			invocation,
		});

		assert.equal(result.manifest.status, "success", "Workflow should recover after markerless evaluate output");
		const finalCount = parseInt(await fs.readFile(counterPath, "utf-8"), 10);
		assert.equal(finalCount, 2, `Expected 2 evaluate attempts, got ${finalCount}`);
		const rawAttemptFile = path.join(result.callDir, "loops", "loop_01", "evaluate-raw-attempt-1.md");
		const rawAttempt = await fs.readFile(rawAttemptFile, "utf-8");
		assert.ok(rawAttempt.includes("I see — the workflow protects existing artifact paths."));
		assert.ok(statuses.some((s) => s.includes("evaluate output parse failed on attempt 1/3")));
		const feedback = await fs.readFile(path.join(result.callDir, "FEEDBACK.md"), "utf-8");
		assert.ok(feedback.includes("Overall score: 72/100"));

		console.log("✓ B24: evaluate+learning retry logic recovers from markerless meta-commentary");
	});

	// R1: resume flow can continue from a failed run specified by execution index (NN)
	await withTempDir(async (dir) => {
		const invocation = await createFakePiScript(dir);
		const seedResult = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Seed run for resume test",
			loops: 1,
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});

		const manifestPath = path.join(seedResult.callDir, "run.json");
		const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
		manifest.status = "failed";
		manifest.requestedLoops = 2;
		manifest.completedLoops = 1;
		manifest.lastError = "Synthetic evaluate failure for resume";
		manifest.loops.push({
			loopNumber: 2,
			randomNumber: 77,
			startedAt: new Date().toISOString(),
			responsePath: `${manifest.callDir}/loops/loop_02/RESPONSE.md`,
			feedbackPath: `${manifest.callDir}/loops/loop_02/FEEDBACK.md`,
			learningPath: `${manifest.callDir}/loops/loop_02/LEARNING.md`,
			stages: {
				develop: {
					name: "develop",
					status: "success",
					logPath: `${manifest.callDir}/logs/loop_02_develop.jsonl`,
					stderrPath: `${manifest.callDir}/logs/loop_02_develop.stderr.log`,
				},
				evaluate: {
					name: "evaluate",
					status: "failed",
					logPath: `${manifest.callDir}/logs/loop_02_evaluate.jsonl`,
					stderrPath: `${manifest.callDir}/logs/loop_02_evaluate.stderr.log`,
					errorMessage: "Synthetic evaluate failure",
				},
				learning: {
					name: "learning",
					status: "pending",
					logPath: `${manifest.callDir}/logs/loop_02_learning.jsonl`,
					stderrPath: `${manifest.callDir}/logs/loop_02_learning.stderr.log`,
				},
			},
		});
		await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");

		const resumed = await runIdeaRefinementResumeWorkflow({
			cwd: dir,
			sourceCallSpecifier: "1",
			finalLoopCount: 2,
			workaroundInstructions: "Resume from the last consistent loop and ignore the synthetic failed partial loop.",
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});

		assert.equal(resumed.manifest.status, "success");
		assert.equal(resumed.manifest.requestedLoops, 2);
		assert.equal(resumed.manifest.completedLoops, 2);
		assert.equal(resumed.resumeAnalysis.lastConsistentLoop, 1);
		assert.equal(resumed.resumeAnalysis.failureCategory, "loop_evaluate_failed");
		assert.equal(resumed.manifest.resume?.sourceCallId, "artifacts_call_01");
		assert.equal(resumed.manifest.resume?.resumeContextPath, `${resumed.relativeCallDir}/RESUME_CONTEXT.md`);
		assert.deepEqual(resumed.manifest.resume?.carriedForwardLoopNumbers, [1]);
		assert.equal(resumed.manifest.loops[0]?.carriedForwardFrom?.sourceLoopNumber, 1);
		assert.equal(resumed.manifest.loops[0]?.stages.develop.status, "carried_forward");
		assert.match(resumed.manifest.loops[0]?.stages.develop.logPath ?? "", /artifacts_call_02\/logs\/loop_01_develop/);
		assert.match(resumed.manifest.loops[0]?.stages.develop.carriedForwardFrom?.sourceLogPath ?? "", /artifacts_call_01\/logs\/loop_01_develop/);
		await fs.access(path.join(resumed.callDir, "RESUME_CONTEXT.md"));
		await fs.access(path.join(resumed.callDir, "loops", "loop_01", "RESPONSE.md"));
		await fs.access(path.join(resumed.callDir, "loops", "loop_02", "RESPONSE.md"));

		console.log("✓ R1: resume flow continues from failed run using execution index (NN)");
	});

	// R2: resume flow can recover from a bootstrap failure using existing artifacts_call_NN source metadata
	await withTempDir(async (dir) => {
		const sourceDir = path.join(dir, "docs", "idea_refinement", "artifacts_call_01");
		await fs.mkdir(sourceDir, { recursive: true });
		await fs.writeFile(path.join(sourceDir, "IDEA.md"), "Resume bootstrap failure idea\n", "utf-8");
		const failedManifest = {
			schemaVersion: 1,
			status: "failed",
			cwd: dir,
			callNumber: 1,
			callId: "artifacts_call_01",
			callDir: "docs/idea_refinement/artifacts_call_01",
			startedAt: new Date().toISOString(),
			completedAt: new Date().toISOString(),
			requestedLoops: 1,
			completedLoops: 0,
			files: {
				idea: "docs/idea_refinement/artifacts_call_01/IDEA.md",
				directive: "docs/idea_refinement/artifacts_call_01/DIRECTIVE.md",
				learning: "docs/idea_refinement/artifacts_call_01/LEARNING.md",
				criteria: "docs/idea_refinement/artifacts_call_01/CRITERIA.md",
				diagnosis: "docs/idea_refinement/artifacts_call_01/DIAGNOSIS.md",
				metrics: "docs/idea_refinement/artifacts_call_01/METRICS.md",
				backlog: "docs/idea_refinement/artifacts_call_01/BACKLOG.md",
				response: "docs/idea_refinement/artifacts_call_01/RESPONSE.md",
				feedback: "docs/idea_refinement/artifacts_call_01/FEEDBACK.md",
				report: "docs/idea_refinement/artifacts_call_01/REPORT.md",
				checklist: "docs/idea_refinement/artifacts_call_01/CHECKLIST.md",
			},
			bootstrap: {
				name: "bootstrap",
				status: "failed",
				logPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.jsonl",
				stderrPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.stderr.log",
				errorMessage: "Synthetic bootstrap failure",
			},
			report: { name: "report", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/report.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/report.stderr.log" },
			checklist: { name: "checklist", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.stderr.log" },
			loops: [],
			assumptions: [],
			lastError: "Synthetic bootstrap failure",
		};
		await fs.writeFile(path.join(sourceDir, "run.json"), `${JSON.stringify(failedManifest, null, 2)}\n`, "utf-8");

		const invocation = await createFakePiScript(dir);
		const resumed = await runIdeaRefinementResumeWorkflow({
			cwd: dir,
			sourceCallSpecifier: "1",
			finalLoopCount: 1,
			workaroundInstructions: "Rebuild bootstrap artifacts and continue normally.",
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});

		assert.equal(resumed.manifest.status, "success");
		assert.equal(resumed.resumeAnalysis.failureCategory, "bootstrap_failed");
		assert.equal(resumed.resumeAnalysis.canSkipBootstrap, false);
		assert.equal(resumed.manifest.completedLoops, 1);
		await fs.access(path.join(resumed.callDir, "DIRECTIVE.md"));

		console.log("✓ R2: resume flow rebuilds from bootstrap failure and completes");
	});

	// C7 now tracks refinement-artifact changes rather than project source changes.
	await withTempDir(async (dir) => {
		const statuses: string[] = [];

		const invocation = await createFakePiScript(dir);

		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test C7 refinement artifact snapshot",
			loops: 1,
			modelPattern: undefined,
			thinkingLevel: undefined,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: () => {},
			invocation,
		});

		assert.equal(result.manifest.status, "success", "Workflow should succeed");

		const c7Warnings = statuses.filter((s) => s.includes("C7=0"));
		assert.equal(c7Warnings.length, 0, `Did not expect C7=0 warnings. Statuses: ${JSON.stringify(statuses)}`);

		const loop = result.manifest.loops[0];
		assert.ok(loop.c7Snapshot, "Loop should have c7Snapshot");
		assert.equal(loop.c7Snapshot!.hasChanges, true, "c7Snapshot should detect refinement artifact changes");
		assert.match(loop.c7Snapshot!.diffSummary, /RESPONSE\.md/);

		console.log("✓ C7: refinement artifact snapshot detects RESPONSE.md changes");
	});

	// CHK-04/05/06: missing score is retryable, preserves raw attempt, then succeeds.
	await withTempDir(async (dir) => {
		const statuses: string[] = [];
		const invocation = await createEvaluateScoreScript(dir, ["missing", "valid"]);

		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test missing score retry",
			loops: 1,
			onStatus: (msg) => { if (msg) statuses.push(msg); },
			onEvent: () => {},
			invocation,
		});

		assert.equal(result.manifest.status, "success");
		assert.equal(result.manifest.loops[0]?.score, 70);
		assert.equal(parseInt(await fs.readFile(invocation.counterPath, "utf8"), 10), 2);
		await fs.access(path.join(result.callDir, "loops", "loop_01", "evaluate-raw-attempt-1.md"));
		assert.deepEqual(result.manifest.loops[0]?.rawAttemptPaths.evaluate, [`${result.relativeCallDir}/loops/loop_01/evaluate-raw-attempt-1.md`]);
		assert.ok(statuses.some((status) => status.includes("Missing or invalid Overall score in FEEDBACK.md")));
		console.log("✓ CHK-04/05/06: missing score retries, captures raw attempt, then succeeds");
	});

	// CHK-04/05/06: malformed score is retryable and fails cleanly after retry exhaustion.
	await withTempDir(async (dir) => {
		const invocation = await createEvaluateScoreScript(dir, ["malformed", "malformed", "malformed"]);
		await assert.rejects(
			async () => {
				await runIdeaRefinementWorkflow({
					cwd: dir,
					idea: "Test malformed score exhaustion",
					loops: 1,
					onStatus: () => {},
					onEvent: () => {},
					invocation,
				});
			},
			/Could not read the output of "evaluation" after 3 attempts/,
		);

		const callDir = path.join(dir, "docs", "idea_refinement", "artifacts_call_01");
		const manifest = JSON.parse(await fs.readFile(path.join(callDir, "run.json"), "utf8"));
		assert.equal(manifest.status, "failed");
		assert.equal(parseInt(await fs.readFile(invocation.counterPath, "utf8"), 10), 3);
		await fs.access(path.join(callDir, "loops", "loop_01", "evaluate-raw-attempt-1.md"));
		await fs.access(path.join(callDir, "loops", "loop_01", "evaluate-raw-attempt-2.md"));
		await fs.access(path.join(callDir, "loops", "loop_01", "evaluate-raw-attempt-3.md"));
		console.log("✓ CHK-04/05/06: malformed score retries and fails after exhaustion with raw-attempt evidence");
	});

	// CHK-02: new-run entry path remains collision-safe when a target directory already exists before manifest creation.
	await withTempDir(async (dir) => {
		await fs.mkdir(path.join(dir, "docs", "idea_refinement", "artifacts_call_01"), { recursive: true });
		const invocation = await createFakePiScript(dir);
		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Test partial-start allocation for new runs",
			loops: 1,
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});
		assert.equal(path.basename(result.callDir), "artifacts_call_02");
		console.log("✓ CHK-02: new-run workflow skips pre-existing target directories safely");
	});

	// CHK-02: resume entry path also skips pre-existing target directories before manifest creation.
	await withTempDir(async (dir) => {
		const sourceDir = path.join(dir, "docs", "idea_refinement", "artifacts_call_01");
		await fs.mkdir(sourceDir, { recursive: true });
		await fs.writeFile(path.join(sourceDir, "IDEA.md"), "Resume bootstrap failure idea\n", "utf-8");
		await fs.writeFile(path.join(sourceDir, "run.json"), `${JSON.stringify({
			schemaVersion: 1,
			status: "failed",
			cwd: dir,
			callNumber: 1,
			callId: "artifacts_call_01",
			callDir: "docs/idea_refinement/artifacts_call_01",
			startedAt: new Date().toISOString(),
			completedAt: new Date().toISOString(),
			requestedLoops: 1,
			completedLoops: 0,
			files: {
				idea: "docs/idea_refinement/artifacts_call_01/IDEA.md",
				directive: "docs/idea_refinement/artifacts_call_01/DIRECTIVE.md",
				learning: "docs/idea_refinement/artifacts_call_01/LEARNING.md",
				criteria: "docs/idea_refinement/artifacts_call_01/CRITERIA.md",
				diagnosis: "docs/idea_refinement/artifacts_call_01/DIAGNOSIS.md",
				metrics: "docs/idea_refinement/artifacts_call_01/METRICS.md",
				backlog: "docs/idea_refinement/artifacts_call_01/BACKLOG.md",
				response: "docs/idea_refinement/artifacts_call_01/RESPONSE.md",
				feedback: "docs/idea_refinement/artifacts_call_01/FEEDBACK.md",
				report: "docs/idea_refinement/artifacts_call_01/REPORT.md",
				checklist: "docs/idea_refinement/artifacts_call_01/CHECKLIST.md",
			},
			bootstrap: {
				name: "bootstrap",
				status: "failed",
				logPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.jsonl",
				stderrPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.stderr.log",
				errorMessage: "Synthetic bootstrap failure",
			},
			report: { name: "report", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/report.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/report.stderr.log" },
			checklist: { name: "checklist", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.stderr.log" },
			loops: [],
			assumptions: [],
			lastError: "Synthetic bootstrap failure",
		}, null, 2)}\n`, "utf-8");
		await fs.mkdir(path.join(dir, "docs", "idea_refinement", "artifacts_call_02"), { recursive: true });

		const invocation = await createFakePiScript(dir);
		const resumed = await runIdeaRefinementResumeWorkflow({
			cwd: dir,
			sourceCallSpecifier: "1",
			finalLoopCount: 1,
			workaroundInstructions: "Retry after partial target collision.",
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});
		assert.equal(path.basename(resumed.callDir), "artifacts_call_03");
		console.log("✓ CHK-02: resume workflow skips pre-existing target directories safely");
	});

	// CHK-02: concurrent new workflows allocate distinct artifacts_call_NN directories.
	await withTempDir(async (dir) => {
		const invocation = await createFakePiScript(dir);
		const [first, second] = await Promise.all([
			runIdeaRefinementWorkflow({ cwd: dir, idea: "Concurrent workflow A", loops: 1, onStatus: () => {}, onEvent: () => {}, invocation }),
			runIdeaRefinementWorkflow({ cwd: dir, idea: "Concurrent workflow B", loops: 1, onStatus: () => {}, onEvent: () => {}, invocation }),
		]);
		assert.equal(new Set([first.callDir, second.callDir]).size, 2);
		console.log("✓ CHK-02: concurrent new workflows stay isolated");
	});

	// CHK-02: concurrent resume workflows allocate distinct artifacts_call_NN directories.
	await withTempDir(async (dir) => {
		const sourceDir = path.join(dir, "docs", "idea_refinement", "artifacts_call_01");
		await fs.mkdir(sourceDir, { recursive: true });
		await fs.writeFile(path.join(sourceDir, "IDEA.md"), "Concurrent resume source\n", "utf-8");
		await fs.writeFile(path.join(sourceDir, "run.json"), `${JSON.stringify({
			schemaVersion: 1,
			status: "failed",
			cwd: dir,
			callNumber: 1,
			callId: "artifacts_call_01",
			callDir: "docs/idea_refinement/artifacts_call_01",
			startedAt: new Date().toISOString(),
			completedAt: new Date().toISOString(),
			requestedLoops: 1,
			completedLoops: 0,
			files: {
				idea: "docs/idea_refinement/artifacts_call_01/IDEA.md",
				directive: "docs/idea_refinement/artifacts_call_01/DIRECTIVE.md",
				learning: "docs/idea_refinement/artifacts_call_01/LEARNING.md",
				criteria: "docs/idea_refinement/artifacts_call_01/CRITERIA.md",
				diagnosis: "docs/idea_refinement/artifacts_call_01/DIAGNOSIS.md",
				metrics: "docs/idea_refinement/artifacts_call_01/METRICS.md",
				backlog: "docs/idea_refinement/artifacts_call_01/BACKLOG.md",
				response: "docs/idea_refinement/artifacts_call_01/RESPONSE.md",
				feedback: "docs/idea_refinement/artifacts_call_01/FEEDBACK.md",
				report: "docs/idea_refinement/artifacts_call_01/REPORT.md",
				checklist: "docs/idea_refinement/artifacts_call_01/CHECKLIST.md",
			},
			bootstrap: {
				name: "bootstrap",
				status: "failed",
				logPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.jsonl",
				stderrPath: "docs/idea_refinement/artifacts_call_01/logs/bootstrap.stderr.log",
				errorMessage: "Synthetic bootstrap failure",
			},
			report: { name: "report", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/report.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/report.stderr.log" },
			checklist: { name: "checklist", status: "pending", logPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.jsonl", stderrPath: "docs/idea_refinement/artifacts_call_01/logs/checklist.stderr.log" },
			loops: [],
			assumptions: [],
			lastError: "Synthetic bootstrap failure",
		}, null, 2)}\n`, "utf-8");
		const invocation = await createFakePiScript(dir);
		const [first, second] = await Promise.all([
			runIdeaRefinementResumeWorkflow({ cwd: dir, sourceCallSpecifier: "1", finalLoopCount: 1, workaroundInstructions: "Resume A", onStatus: () => {}, onEvent: () => {}, invocation }),
			runIdeaRefinementResumeWorkflow({ cwd: dir, sourceCallSpecifier: "1", finalLoopCount: 1, workaroundInstructions: "Resume B", onStatus: () => {}, onEvent: () => {}, invocation }),
		]);
		assert.equal(new Set([first.callDir, second.callDir]).size, 2);
		console.log("✓ CHK-02: concurrent resume workflows stay isolated");
	});

	await withTempDir(async (dir) => {
		const invocation = await createReasoningRetryFakePi(dir);
		const result = await runIdeaRefinementWorkflow({
			cwd: dir,
			idea: "Reasoning retry integration test idea with enough length",
			loops: 1,
			thinkingLevel: "high",
			onStatus: () => {},
			onEvent: () => {},
			invocation,
		});
		assert.equal(result.manifest.status, "success");
		const invocations = Number.parseInt(await fs.readFile(path.join(dir, "reasoning-stage-invocations.txt"), "utf-8"), 10);
		assert.equal(invocations, 6, "one refused attempt, then the adjustment holds for all five stages");
		assert.deepEqual(result.manifest.fallbacks, [{ from: "high", to: "off", reason: "reasoning_field" }]);
		console.log("✓ workflow retries stages with --thinking off when provider rejects messages[].reasoning");
	});
}
