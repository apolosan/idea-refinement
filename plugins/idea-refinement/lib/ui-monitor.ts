import type { WorkflowProgressEventType, StageName, StageStatus, WorkflowProgressEvent, WorkflowStatus } from "./types.ts";

export interface IdeaRefinementMonitorState {
	workflowStatus: WorkflowStatus | "idle";
	relativeCallDir?: string;
	requestedLoops: number;
	completedLoops: number;
	currentLoop?: number;
	currentStage?: StageName;
	currentStageStatus?: StageStatus;
	currentDetail?: string;
	/** Present only when the idea has attachments. */
	mediaStatus?: StageStatus;
	bootstrapStatus: StageStatus;
	loopStageStatuses: {
		develop: StageStatus;
		evaluate: StageStatus;
		learning: StageStatus;
		report: StageStatus;
		checklist: StageStatus;
	};
	activeTool?: string;
	/** File or pattern the active tool works on. */
	activeToolTarget?: string;
	/** Last fallback or retry of the current stage. */
	notice?: string;
	bootstrapMs?: number;
	stageStartMs?: number;
	loopsStartMs?: number;
	loopsDoneMs?: number;
	latestScore?: number;
	lastError?: string;
	elapsedMs?: number;
	isPaused?: boolean;
}

export function buildStageStatusMessage(statusMessage: string, detail?: string): string {
	return detail ? `${statusMessage} • ${detail}` : statusMessage;
}

/**
 * Returns true if the terminal likely supports Unicode box-drawing and symbols.
 * Checks TERM and LC_ALL/LC_CTYPE for known Unicode-capable values.
 */
export function shouldUseUnicode(): boolean {
	const term = (process.env.TERM ?? "").toLowerCase();
	const lcAll = (process.env.LC_ALL ?? process.env.LC_CTYPE ?? "").toLowerCase();

	// Known non-Unicode terminals
	if (term === "dumb" || term === "vt100" || term === "vt52") return false;

	// Known Unicode-capable terminals
	const unicodeTermPrefixes = ["xterm", "screen", "tmux", "rxvt", "alacritty", "kitty", "wezterm", "foot", "st-"];
	for (const prefix of unicodeTermPrefixes) {
		if (term.startsWith(prefix)) return true;
	}

	// Locale indicates UTF-8
	if (lcAll.includes("utf-8") || lcAll.includes("utf8")) return true;

	// Default: assume Unicode support on modern terminals
	return true;
}

function resetLoopStageStatuses(state: IdeaRefinementMonitorState): void {
	state.loopStageStatuses = {
		develop: "pending",
		evaluate: "pending",
		learning: "pending",
		report: "pending",
		checklist: "pending",
	};
}

function setStageStatus(state: IdeaRefinementMonitorState, stageName: StageName, status: StageStatus): void {
	if (stageName === "media") {
		state.mediaStatus = status;
		return;
	}
	if (stageName === "bootstrap") {
		state.bootstrapStatus = status;
		return;
	}

	state.loopStageStatuses[stageName] = status;
}

export function createIdeaRefinementMonitorState(): IdeaRefinementMonitorState {
	return {
		workflowStatus: "idle",
		requestedLoops: 0,
		completedLoops: 0,
		bootstrapStatus: "pending",
		loopStageStatuses: {
			develop: "pending",
			evaluate: "pending",
			learning: "pending",
			report: "pending",
			checklist: "pending",
		},
	};
}

export function setIdeaRefinementMonitorDetail(state: IdeaRefinementMonitorState, detail: string | undefined): void {
	state.currentDetail = detail;
}

type EventHandler = (state: IdeaRefinementMonitorState, event: WorkflowProgressEvent) => Partial<IdeaRefinementMonitorState> | void;

function applyStateUpdate(state: IdeaRefinementMonitorState, update: Partial<IdeaRefinementMonitorState> | void): void {
	if (!update) return;
	for (const key of Object.keys(update) as (keyof IdeaRefinementMonitorState)[]) {
		const value = update[key];
		if (key in update) {
			(state as unknown as Record<string, unknown>)[key] = value;
		}
	}
}

const eventHandlers: Record<WorkflowProgressEventType, EventHandler> = {
	workflow_started: (state, event) => {
		for (const stageName of event.carriedForward ?? []) setStageStatus(state, stageName, "carried_forward");
		if (event.hasMedia) state.mediaStatus ??= "pending";
		return { workflowStatus: "running", currentDetail: event.message };
	},

	fallback: (_state, event) => ({ notice: event.message, activeTool: undefined,
currentDetail: event.message }),

	workflow_completed: (_state, _event) => ({
		workflowStatus: "success",
		// keep currentDetail from event.message via shared fields below
	}),

	workflow_failed: (_state, event) => ({
		workflowStatus: "failed",
		lastError: event.message,
		currentDetail: event.message,
		activeTool: undefined,
	}),

	stage_started: (state, event) => {
		if (event.stageName === "develop" && event.loopNumber !== undefined && state.currentLoop !== event.loopNumber) {
			resetLoopStageStatuses(state);
		}
		const stageStatus: StageStatus = event.stageStatus ?? "running";
		setStageStatus(state, event.stageName!, stageStatus);
		const elapsed = state.elapsedMs ?? 0;
		const isRetry = state.currentStage === event.stageName && state.currentLoop === event.loopNumber && state.stageStartMs !== undefined;
		if (event.stageName === "develop") state.loopsStartMs ??= elapsed;
		return {
			stageStartMs: isRetry ? state.stageStartMs : elapsed,
			notice: isRetry ? state.notice : undefined,
			currentLoop: event.loopNumber,
			currentStage: event.stageName,
			currentStageStatus: stageStatus,
			workflowStatus: "running",
			activeTool: undefined,
			currentDetail: event.message,
		};
	},

	stage_progress: (_state, event) => ({
		currentStage: event.stageName,
		currentLoop: event.loopNumber,
		currentStageStatus: event.stageStatus,
		currentDetail: event.message,
	}),

	tool_start: (_state, event) => ({
		currentStage: event.stageName,
		currentLoop: event.loopNumber,
		activeTool: event.toolName,
		activeToolTarget: event.toolTarget,
		currentDetail: event.message,
	}),

	tool_end: (_state, event) => ({
		currentStage: event.stageName,
		currentLoop: event.loopNumber,
		currentDetail: event.message,
		activeTool: undefined,
	}),

	stage_completed: (state, event) => {
		const stageStatus: StageStatus = event.stageStatus ?? "success";
		setStageStatus(state, event.stageName!, stageStatus);
		if (event.stageName === "bootstrap") state.bootstrapMs = (state.elapsedMs ?? 0) - (state.stageStartMs ?? 0);
		return {
			currentStage: event.stageName,
			currentLoop: event.loopNumber,
			currentStageStatus: stageStatus,
			currentDetail: event.message,
			activeTool: undefined,
			notice: undefined,
		};
	},

	stage_failed: (state, event) => {
		const stageStatus: StageStatus = event.stageStatus ?? "failed";
		setStageStatus(state, event.stageName!, stageStatus);
		return {
			currentStage: event.stageName,
			currentLoop: event.loopNumber,
			currentStageStatus: stageStatus,
			currentDetail: event.message,
			activeTool: undefined,
		};
	},

	thinking: (_state, _event) => {
		// No-op: thinking events don't change visible state
	},

	loop_completed: (state, event) => ({
		loopsDoneMs: state.elapsedMs ?? 0,
		currentLoop: event.loopNumber,
		currentDetail: event.message,
		activeTool: undefined,
	}),
};

export function applyIdeaRefinementProgressEvent(state: IdeaRefinementMonitorState, event: WorkflowProgressEvent): void {
	if (event.relativeCallDir) state.relativeCallDir = event.relativeCallDir;
	state.requestedLoops = event.requestedLoops;
	state.completedLoops = event.completedLoops;
	if (typeof event.score === "number") state.latestScore = event.score;

	const handler = eventHandlers[event.type];
	if (handler) {
		const update = handler(state, event);
		applyStateUpdate(state, update);
	}

	// Handle workflow_completed message separately since handler returns only status
	if (event.type === "workflow_completed") {
		state.currentDetail = event.message;
	}
}
