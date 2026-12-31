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

const messages = {
	starting: "starting",
	completed: (dir: string, score: number | undefined) => `done ${dir} ${score}`,
	failed: (reason: string) => `failed: ${reason}`,
};

export async function run(): Promise<void> {
	{
		const { log, presenter } = fakePresenter();
		const runtimeControl = new WorkflowRuntimeControl();
		const result = await runSession({
			cwd: "/p", requestedLoops: 2, presenter, runtimeControl, messages,
			validatorCheck: async () => { throw new Error("QA must not gate the run"); },
			execute: async ({ onEvent }) => {
				assert.equal(runtimeControl.isRunActive(), true);
				const event = { type: "stage_started", relativeCallDir: "d", requestedLoops: 2, completedLoops: 0, message: "same", stageName: "bootstrap" } as const;
				onEvent(event);
				onEvent(event);
				return { callDir: "/p/d", relativeCallDir: "d", manifest: {} as any, latestScore: 80 };
			},
		});
		assert.equal(result?.latestScore, 80);
		assert.deepEqual(log.notes.map((note) => note.message), ["starting", "same", "done d 80"]);
		assert.equal(log.closed, 1);
		assert.equal(runtimeControl.isRunActive(), false);
		console.log("✓ runSession reports success once, tolerates a QA failure and cleans up");
	}
	{
		const { log, presenter } = fakePresenter();
		const runtimeControl = new WorkflowRuntimeControl();
		const result = await runSession({
			cwd: "/p", requestedLoops: 1, presenter, runtimeControl, messages,
			validatorCheck: async () => {},
			execute: async () => { throw new Error("boom"); },
		});
		assert.equal(result, undefined);
		assert.deepEqual(log.notes.at(-1), { message: "failed: boom", level: "error" });
		assert.equal(log.closed, 1);
		assert.equal(runtimeControl.isRunActive(), false);
		console.log("✓ runSession reports failure and cleans up");
	}
}
