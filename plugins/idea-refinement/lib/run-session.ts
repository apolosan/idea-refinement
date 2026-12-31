import path from "node:path";
import {
	applyIdeaRefinementProgressEvent,
	createIdeaRefinementMonitorState,
	setIdeaRefinementMonitorDetail,
	type IdeaRefinementMonitorState,
} from "./ui-monitor.ts";
import type { WorkflowProgressEvent, WorkflowProgressEventType } from "./types.ts";
import type { runResponseValidatorCheck } from "./validator-check.ts";
import type { WorkflowRuntimeControl } from "./workflow-runtime-control.ts";
import type { WorkflowRunResult } from "./workflow.ts";

const HEARTBEAT_MS = 300;

/** Port: what a host must offer so a run can be shown to the user. */
export interface RunPresenter {
	render(state: IdeaRefinementMonitorState, frame: number): void;
	notify(message: string, level: "info" | "warning" | "error"): void;
	close(): void;
}

export interface RunSessionHooks {
	onStatus: (message: string | undefined) => void;
	onEvent: (event: WorkflowProgressEvent) => void;
	runtimeControl: WorkflowRuntimeControl;
}

const NOTIFIED_EVENTS = new Set<WorkflowProgressEventType>([
	"workflow_started",
	"stage_started",
	"stage_completed",
	"stage_failed",
	"loop_completed",
	"workflow_completed",
	"workflow_failed",
]);

/** Single run skeleton (execute-around) shared by start/resume and by both hosts. Resolves to undefined on failure. */
export async function runSession<Result extends WorkflowRunResult>(options: {
	cwd: string;
	requestedLoops: number;
	presenter: RunPresenter;
	runtimeControl: WorkflowRuntimeControl;
	validatorCheck: typeof runResponseValidatorCheck;
	messages: {
		starting: string;
		completed: (relativeCallDir: string, score: number | undefined) => string;
		failed: (reason: string) => string;
	};
	execute: (hooks: RunSessionHooks) => Promise<Result>;
}): Promise<Result | undefined> {
	const { cwd, requestedLoops, presenter, runtimeControl, validatorCheck, messages, execute } = options;
	const state = createIdeaRefinementMonitorState();
	let frame = 0;
	let lastNotified: string | undefined;

	const render = () => {
		state.elapsedMs = runtimeControl.getElapsedMs();
		state.isPaused = runtimeControl.isPaused();
		presenter.render(state, frame);
	};
	const onStatus = (message: string | undefined) => {
		setIdeaRefinementMonitorDetail(state, message);
		render();
	};
	const onEvent = (event: WorkflowProgressEvent) => {
		applyIdeaRefinementProgressEvent(state, event);
		if (NOTIFIED_EVENTS.has(event.type) && event.message !== lastNotified) {
			lastNotified = event.message;
			presenter.notify(event.message, event.isError || event.type.endsWith("_failed") ? "error" : "info");
		}
		render();
	};

	runtimeControl.startRun();
	const heartbeat = setInterval(() => {
		frame += 1;
		render();
	}, HEARTBEAT_MS);

	try {
		presenter.notify(messages.starting, "info");
		render();
		const result = await execute({ onStatus, onEvent, runtimeControl });
		try {
			await validatorCheck(path.join(result.callDir, "RESPONSE.md"), { manifestPath: path.join(result.callDir, "run.json"), cwd });
		} catch (error) {
			// Post-hoc QA never gates a finished run (docs/adr/0001).
			console.error("[idea-refinement] Validator check failed:", error);
		}
		render();
		presenter.notify(messages.completed(result.relativeCallDir, result.latestScore), "info");
		return result;
	} catch (error) {
		const message = messages.failed(error instanceof Error ? error.message : String(error));
		if (state.workflowStatus !== "failed") {
			onEvent({
				type: "workflow_failed",
				relativeCallDir: state.relativeCallDir ?? "",
				requestedLoops,
				completedLoops: state.completedLoops,
				message,
				isError: true,
			});
		} else {
			presenter.notify(message, "error");
		}
		return undefined;
	} finally {
		clearInterval(heartbeat);
		runtimeControl.finishRun();
		presenter.close();
	}
}
