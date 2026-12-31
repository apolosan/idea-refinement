import assert from "node:assert/strict";
import { runSession, type RunPresenter } from "../../plugins/idea-refinement/lib/run-session.ts";
import { WorkflowRuntimeControl } from "../../plugins/idea-refinement/lib/workflow-runtime-control.ts";

function fakePresenter() {
	const log = { renders: 0, closed: 0, notes: [] as Array<{ message: string; level: string }> };
	const presenter: RunPresenter = {
		render: () => { log.renders += 1; },
		notify: (message, level) => { log.notes.push({ message, level }); },
		close: () => { log.closed += 1; },
	};
	return { log, presenter };
}

export async function run(): Promise<void> {
	{
		const { log, presenter } = fakePresenter();
		const runtimeControl = new WorkflowRuntimeControl();
		const result = await runSession({
			cwd: "/p", requestedLoops: 2, presenter, runtimeControl, language: "en-US", startMessage: "starting",
			validatorCheck: async () => { throw new Error("QA must not gate the run"); },
			execute: async ({ onEvent }) => {
				assert.equal(runtimeControl.isRunActive(), true);
				const event = { type: "stage_started", relativeCallDir: "d", requestedLoops: 2, completedLoops: 0, message: "same", stageName: "bootstrap" } as const;
				onEvent(event);
				onEvent(event);
				return { callDir: "/p/d", relativeCallDir: "d", manifest: { totalCostUsd: 0.123 } as any, latestScore: 80 };
			},
		});
		assert.equal(result?.latestScore, 80);
		assert.deepEqual(log.notes.map((note) => note.message), ["starting", "same", "Idea refinement completed: d • final score 80/100", "Cost reported by the provider: US$ 0.12"]);
		assert.equal(log.closed, 1);
		assert.equal(runtimeControl.isRunActive(), false);
		console.log("✓ runSession reports success once, tolerates a QA failure and cleans up");
	}
	{
		const { log, presenter } = fakePresenter();
		const runtimeControl = new WorkflowRuntimeControl();
		const result = await runSession({
			cwd: "/p", requestedLoops: 1, presenter, runtimeControl, language: "en-US", startMessage: "starting",
			validatorCheck: async () => {},
			execute: async () => { throw new Error("boom"); },
		});
		assert.equal(result, undefined);
		assert.deepEqual(log.notes.at(-1), { message: "Idea refinement failed: boom", level: "error" });
		assert.equal(log.closed, 1);
		assert.equal(runtimeControl.isRunActive(), false);
		console.log("✓ runSession reports failure and cleans up");
	}
}
