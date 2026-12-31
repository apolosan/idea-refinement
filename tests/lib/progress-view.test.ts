import assert from "node:assert/strict";
import { computeProgress, progressSummary, renderProgress, type ProgressViewOptions } from "../../plugins/idea-refinement/lib/progress-view.ts";
import type { StageName, WorkflowProgressEvent } from "../../plugins/idea-refinement/lib/types.ts";
import { applyIdeaRefinementProgressEvent, createIdeaRefinementMonitorState, type IdeaRefinementMonitorState } from "../../plugins/idea-refinement/lib/ui-monitor.ts";

const base: ProgressViewOptions = { language: "pt-BR", width: 100, tick: 12, unicode: true };

function text(state: IdeaRefinementMonitorState, options: Partial<ProgressViewOptions> = {}): string[] {
	return renderProgress(state, { ...base, ...options }).map((line) => line.map(([piece]) => piece).join(""));
}

export async function run(): Promise<void> {
	const state = createIdeaRefinementMonitorState();
	let completedLoops = 0;
	const send = (event: Partial<WorkflowProgressEvent> & Pick<WorkflowProgressEvent, "type">) =>
		applyIdeaRefinementProgressEvent(state, { relativeCallDir: "docs/idea_refinement/artifacts_call_07", requestedLoops: 2, completedLoops, message: "m", ...event });
	const stage = (stageName: StageName, loopNumber?: number) => {
		send({ type: "stage_started", stageName, loopNumber, stageStatus: "running" });
		send({ type: "stage_completed", stageName, loopNumber, stageStatus: "success" });
	};
	const done = () => computeProgress(state).done;

	assert.equal(done(), 0);
	send({ type: "workflow_started" });
	stage("bootstrap");
	assert.deepEqual(computeProgress(state), { done: 1, total: 7, percent: 14 });
	stage("develop", 1);
	assert.equal(done(), 2);
	stage("evaluate", 1);
	completedLoops = 1;
	send({ type: "loop_completed", loopNumber: 1, score: 74 });
	assert.equal(done(), 3, "a finished loop counts two stages, not three");
	send({ type: "stage_started", stageName: "develop", loopNumber: 2, stageStatus: "running" });
	assert.equal(done(), 3);
	send({ type: "tool_start", stageName: "develop", loopNumber: 2, toolName: "read", toolTarget: "lib/workflow.ts" });
	state.elapsedMs = 761_000;
	const lines = text(state);
	assert.match(lines[0], /07 · executando · 12m41s · nota 74\/100/);
	assert.match(lines[1], /[▁▂▃▄▅▆▇█]{32} {2}42% · 3 de 7 etapas/);
	assert.match(lines[2], /✔ Artefatos iniciais/);
	assert.match(lines[3], /✔ Ciclo 1 de 2/);
	assert.match(lines[4], /Ciclo 2 · desenvolvimento .*usando read lib\/workflow\.ts/);
	assert.match(lines[5], /Relatório.*Checklist de ações/);
	assert.ok(lines.length <= 6);
	console.log("✓ progress panel shows stage, tool, score and percentage");

	assert.match(text(state, { language: "en-US" })[4], /Loop 2 · development/);
	assert.match(progressSummary(state, "en-US"), /42% • Loop 2 · development • score 74\/100/);
	const narrow = text(state, { width: 40 });
	assert.equal(narrow.length, 2);
	assert.ok(narrow.every((line) => [...line].length <= 40), narrow.join("\n"));
	const ascii = text(state, { unicode: false, language: "en-US" }).slice(0, 5).join("\n");
	assert.match(ascii, /\[#+-+\] {2}42%/);
	assert.doesNotMatch(ascii, /[▁-█✔⠋-⠿…]/);
	console.log("✓ progress panel adapts to language, width and terminal");

	state.isPaused = true;
	assert.deepEqual(text(state, { tick: 1 }), text(state, { tick: 77 }), "paused panel does not move");
	assert.match(text(state)[0], /pausado/);
	state.isPaused = false;
	assert.match(text(state, { interrupted: true }).join("\n"), /interrompido[\s\S]*idea-refine-resume 07/);
	send({ type: "fallback", stageName: "develop", loopNumber: 2, message: "nova tentativa" });
	assert.match(text(state)[4], /nova tentativa/);
	send({ type: "workflow_failed", message: "motivo", isError: true });
	assert.match(text(state).join("\n"), /falhou[\s\S]*✖ Ciclo 2 · desenvolvimento {2}motivo/);
	console.log("✓ progress panel covers pause, interruption, retry and failure");

	const resumed = createIdeaRefinementMonitorState();
	applyIdeaRefinementProgressEvent(resumed, { type: "workflow_started", relativeCallDir: "a_08", requestedLoops: 3, completedLoops: 2, message: "m", carriedForward: ["bootstrap"], score: 60 });
	assert.deepEqual(computeProgress(resumed), { done: 5, total: 9, percent: 55 });
	applyIdeaRefinementProgressEvent(resumed, { type: "workflow_completed", relativeCallDir: "a_08", requestedLoops: 3, completedLoops: 3, message: "m" });
	assert.equal(computeProgress(resumed).percent, 100);
	console.log("✓ inherited stages count as done after a resume");
}
