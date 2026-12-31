/** Contract of runner.json: cli.ts writes it, the Claude Code mod and `status` read it. No Node API here. */
import type { Language } from "./i18n.ts";
import type { IdeaRefinementMonitorState } from "./ui-monitor.ts";

export const RUN_STATUS_PATH = "docs/idea_refinement/runner.json";
export const RUN_STATUS_SCHEMA = 1;
/** The runner writes once per second, even when paused. */
const STALE_MS = 10_000;

export interface RunStatus {
	schemaVersion: typeof RUN_STATUS_SCHEMA;
	pid: number;
	/** Epoch in ms of the last write. */
	updatedAt: number;
	language: Language;
	state: IdeaRefinementMonitorState;
}

/** Undefined for anything that is not a status this version understands. */
export function parseRunStatus(text: string): RunStatus | undefined {
	try {
		const value = JSON.parse(text) as Partial<RunStatus> | null;
		return value?.schemaVersion === RUN_STATUS_SCHEMA && Number.isSafeInteger(value.pid) && value.pid! > 0
			&& typeof value.updatedAt === "number" && typeof value.state?.loopStageStatuses === "object"
			? value as RunStatus
			: undefined;
	} catch {
		return undefined;
	}
}

export function isUnfinished({ state }: RunStatus): boolean {
	return state.workflowStatus !== "success" && state.workflowStatus !== "failed";
}

/** The runner stopped writing before the run ended. */
export function isStale(status: RunStatus, now: number): boolean {
	return isUnfinished(status) && now - status.updatedAt > STALE_MS;
}

/** State with the clock moved forward from the last write. */
export function stateAt(status: RunStatus, now: number): IdeaRefinementMonitorState {
	const { state, updatedAt } = status;
	if (state.isPaused || !isUnfinished(status) || isStale(status, now)) return state;
	return { ...state, elapsedMs: (state.elapsedMs ?? 0) + Math.max(0, now - updatedAt) };
}
