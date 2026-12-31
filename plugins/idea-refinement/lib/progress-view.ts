/** Draws the progress panel for both hosts. No Node API: the Claude Code mod imports this file. */
import { asciiBar, discoBar, SPINNER_FRAMES, type Piece } from "./bars.ts";
import { messages, type Language } from "./i18n.ts";
import type { StageStatus } from "./types.ts";
import type { IdeaRefinementMonitorState } from "./ui-monitor.ts";
import { stageCount } from "./workflow-limits.ts";

const BAR_WIDTH = 32;
const NARROW_WIDTH = 60;
const LABEL_WIDTH = 34;

export interface ProgressViewOptions {
	language: Language;
	width: number;
	/** Advances 30 times per second. */
	tick: number;
	unicode: boolean;
	/** The process died without finishing the run. */
	interrupted?: boolean;
	maxRows?: number;
}

function isDone(status: StageStatus | undefined): boolean {
	return status === "success" || status === "carried_forward";
}

export function computeProgress(state: IdeaRefinementMonitorState): { done: number; total: number; percent: number } {
	const total = stageCount(state.requestedLoops, state.mediaStatus !== undefined);
	const stages = state.loopStageStatuses;
	// Loop statuses are only reset when the next loop starts, so `develop` counts for an unfinished loop only.
	const developDone = (state.currentLoop ?? 0) > state.completedLoops && isDone(stages.develop);
	const done = state.workflowStatus === "success"
		? total
		: [isDone(state.mediaStatus), isDone(state.bootstrapStatus), developDone, isDone(stages.report), isDone(stages.checklist)].filter(Boolean).length
			+ 2 * state.completedLoops;
	return { done, total, percent: Math.floor((done / total) * 100) };
}

export function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const pad = (value: number) => String(value).padStart(2, "0");
	const hours = Math.floor(seconds / 3600);
	return hours > 0
		? `${hours}h${pad(Math.floor((seconds % 3600) / 60))}m`
		: `${Math.floor(seconds / 60)}m${pad(seconds % 60)}s`;
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Cuts a line of pieces to the available width. */
function fit(pieces: Piece[], width: number, ellipsis: string): Piece[] {
	let room = width;
	const result: Piece[] = [];
	for (const [text, tone] of pieces) {
		const chars = [...text.replace(/\s+/g, (space) => space.includes("\n") ? " " : space)];
		if (chars.length > room) {
			if (room > 0) result.push([chars.slice(0, Math.max(0, room - ellipsis.length)).join("") + ellipsis.slice(0, room), tone]);
			return result;
		}
		result.push([chars.join(""), tone]);
		room -= chars.length;
	}
	return result;
}

function callNumber(state: IdeaRefinementMonitorState): string {
	return state.relativeCallDir?.match(/(\d+)$/)?.[1] ?? "--";
}

function stateLabel(state: IdeaRefinementMonitorState, options: ProgressViewOptions): Piece {
	const t = messages(options.language);
	if (options.interrupted) return [t.status.interrupted, "error"];
	if (state.isPaused) return [t.status.paused, "accent"];
	return [t.status[state.workflowStatus], state.workflowStatus === "failed" ? "error" : state.workflowStatus === "success" ? "success" : "bright"];
}

function currentStageLabel(state: IdeaRefinementMonitorState, language: Language): string {
	const t = messages(language);
	if (!state.currentStage) return capitalize(t.view.preparing);
	const stage = t.stages[state.currentStage];
	return state.currentLoop ? t.view.loopStage(state.currentLoop, stage) : capitalize(stage);
}

/** At most six lines; narrow terminals get only the header and the bar. */
export function renderProgress(state: IdeaRefinementMonitorState, options: ProgressViewOptions): Piece[][] {
	const { language, width, unicode, interrupted = false } = options;
	const t = messages(language);
	const icons = unicode ? { ok: "✔", fail: "✖", todo: "·", pause: "⏸", ellipsis: "…" } : { ok: "+", fail: "x", todo: "-", pause: "=", ellipsis: "..." };
	const tick = state.isPaused || interrupted ? 0 : options.tick;
	const elapsed = state.elapsedMs ?? 0;
	const { done, total, percent } = computeProgress(state);
	const separator: Piece = [unicode ? " · " : " | ", "dim"];

	const lines: Piece[][] = [[
		["idea-refinement", "bright"], separator, [callNumber(state), "normal"], separator, stateLabel(state, options), separator,
		[formatDuration(elapsed), "normal"], separator, [t.view.score(state.latestScore), "normal"],
	]];

	const progressText = t.view.progress(percent, done, total);
	const barWidth = Math.max(8, Math.min(BAR_WIDTH, width - progressText.length - 4));
	lines.push([...(unicode ? discoBar(done / total, barWidth, tick) : asciiBar(done / total, barWidth)), [`  ${progressText}`, "normal"]]);

	if (width >= NARROW_WIDTH) {
		const item = (icon: string, tone: Piece[1], label: string, ms?: number): Piece[] =>
			[[`${icon} `, tone], [label.padEnd(LABEL_WIDTH), "normal"], ...(ms === undefined ? [] : [[` ${formatDuration(ms)}`, "dim"] as Piece])];
		if (isDone(state.bootstrapStatus)) lines.push(item(icons.ok, "success", capitalize(t.stages.bootstrap), state.bootstrapMs));
		if (state.completedLoops > 0) {
			const loopsMs = state.loopsStartMs === undefined || state.loopsDoneMs === undefined ? undefined : state.loopsDoneMs - state.loopsStartMs;
			lines.push(item(icons.ok, "success", t.view.loopsDone(1, state.completedLoops, state.requestedLoops), loopsMs));
		}

		if (interrupted) {
			lines.push([[`${icons.fail} `, "error"], [t.view.interrupted(callNumber(state)), "normal"]]);
		} else if (state.workflowStatus === "failed") {
			lines.push([[`${icons.fail} `, "error"], [currentStageLabel(state, language), "normal"], [`  ${state.lastError ?? ""}`, "dim"]]);
		} else if (state.workflowStatus !== "success") {
			const icon = state.isPaused ? icons.pause : unicode ? SPINNER_FRAMES[Math.floor(tick / 3) % SPINNER_FRAMES.length]! : "|/-\\"[Math.floor(tick / 8) % 4]!;
			const tool = state.activeTool ? `${t.view.tool(state.activeTool)}${state.activeToolTarget ? ` ${state.activeToolTarget}` : ""}` : "";
			lines.push([
				...item(icon, "accent", currentStageLabel(state, language), elapsed - (state.stageStartMs ?? elapsed)),
				[`   ${state.notice ?? tool}`, state.notice ? "accent" : "dim"],
			]);
			const pending = (["report", "checklist"] as const).filter((stage) => state.currentStage !== stage && !isDone(state.loopStageStatuses[stage]));
			if (pending.length > 0) lines.push([[pending.map((stage) => `${icons.todo} ${capitalize(t.stages[stage])}`).join("   "), "dim"]]);
		}
	}

	return lines.slice(0, options.maxRows ?? 6).map((line) => fit(line, width, icons.ellipsis));
}

/** One line without animation, for footers and logs. */
export function progressSummary(state: IdeaRefinementMonitorState, language: Language): string {
	const { percent } = computeProgress(state);
	return ["idea-refine", `${percent}%`, currentStageLabel(state, language), messages(language).view.score(state.latestScore)].join(" • ");
}
