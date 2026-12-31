import path from "node:path";
import { messages, type Language } from "./i18n.ts";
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

const HEARTBEAT_MS = 250;
const TICKS_PER_SECOND = 30;

/** Port: what a host must offer so a run can be shown to the user. */
export interface RunPresenter {
	/** `tick` advances 30 times per second and drives the animation. */
	render(state: IdeaRefinementMonitorState, tick: number): void;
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
	"fallback",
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
	language: Language;
	startMessage: string;
	execute: (hooks: RunSessionHooks) => Promise<Result>;
}): Promise<Result | undefined> {
	const { cwd, requestedLoops, presenter, runtimeControl, validatorCheck, startMessage, execute } = options;
	const t = messages(options.language);
	const state = createIdeaRefinementMonitorState();
	let lastNotified: string | undefined;

	const render = () => {
		state.elapsedMs = runtimeControl.getElapsedMs();
		state.isPaused = runtimeControl.isPaused();
		presenter.render(state, Math.floor(Date.now() / (1000 / TICKS_PER_SECOND)));
	};
	const onStatus = (message: string | undefined) => {
		setIdeaRefinementMonitorDetail(state, message);
		render();
	};
	const onEvent = (event: WorkflowProgressEvent) => {
		state.elapsedMs = runtimeControl.getElapsedMs();
		applyIdeaRefinementProgressEvent(state, event);
		if (NOTIFIED_EVENTS.has(event.type) && event.message !== lastNotified) {
			lastNotified = event.message;
			presenter.notify(event.message, event.isError ? "error" : event.type === "fallback" ? "warning" : "info");
		}
		render();
	};

	runtimeControl.startRun();
	const heartbeat = setInterval(render, HEARTBEAT_MS);

	try {
		presenter.notify(startMessage, "info");
		render();
		const result = await execute({ onStatus, onEvent, runtimeControl });
		try {
			await validatorCheck(path.join(result.callDir, "RESPONSE.md"), { manifestPath: path.join(result.callDir, "run.json"), cwd });
		} catch (error) {
			// Post-hoc QA never gates a finished run (docs/adr/0001).
			console.error("[idea-refinement] Validator check failed:", error);
		}
		render();
		presenter.notify(t.host.completed(result.relativeCallDir, result.latestScore), "info");
		const cost = result.manifest.totalCostUsd;
		if (cost) presenter.notify(t.host.cost(cost.toFixed(2)), "info");
		return result;
	} catch (error) {
		const message = t.host.failed(error instanceof Error ? error.message : String(error));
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
