import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { runSession, type RunPresenter } from "./plugins/idea-refinement/lib/run-session.ts";
import { buildIdeaRefinementStatusLine, buildIdeaRefinementWidgetLines } from "./plugins/idea-refinement/lib/ui-monitor.ts";
import { posixJobControlSupported } from "./plugins/idea-refinement/lib/platform-support.ts";
import { WorkflowRuntimeControl } from "./plugins/idea-refinement/lib/workflow-runtime-control.ts";
import { analyzeFailedRunForResume, runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "./plugins/idea-refinement/lib/workflow.ts";
import { parsePositiveInteger } from "./plugins/idea-refinement/lib/validation.ts";
import { runResponseValidatorCheck } from "./plugins/idea-refinement/lib/validator-check.ts";
import { LOOP_COUNT_HARD_LIMIT, LOOP_COUNT_SOFT_CONFIRM_THRESHOLD } from "./plugins/idea-refinement/lib/workflow-limits.ts";

const STATUS_KEY = "idea-refinement";
const WIDGET_KEY = "idea-refinement-monitor";
const STATUS_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const PAUSE_SHORTCUT = "ctrl+alt+p";
const STOP_SHORTCUT = "ctrl+alt+x";
const FIXED_STAGE_COUNT = 3;
const STAGES_PER_LOOP = 2;
const ESTIMATED_MINUTES_PER_LOOP_MIN = 3;
const ESTIMATED_MINUTES_PER_LOOP_MAX = 6;

export interface IdeaRefinementExtensionDeps {
	analyzeFailedRunForResume: typeof analyzeFailedRunForResume;
	runIdeaRefinementResumeWorkflow: typeof runIdeaRefinementResumeWorkflow;
	runIdeaRefinementWorkflow: typeof runIdeaRefinementWorkflow;
	runResponseValidatorCheck: typeof runResponseValidatorCheck;
}

const defaultIdeaRefinementExtensionDeps: IdeaRefinementExtensionDeps = {
	analyzeFailedRunForResume,
	runIdeaRefinementResumeWorkflow,
	runIdeaRefinementWorkflow,
	runResponseValidatorCheck,
};

async function collectIdea(args: string, ctx: ExtensionCommandContext): Promise<string | undefined> {
	const inlineIdea = args.trim();
	if (inlineIdea.length > 0) {
		return inlineIdea;
	}

	const editorResult = await ctx.ui.editor("Describe the idea to be refined", "");
	const idea = editorResult?.trim();
	return idea && idea.length > 0 ? idea : undefined;
}

function describeLoopExecutionEstimate(loops: number): { stageCount: number; minMinutes: number; maxMinutes: number } {
	const stageCount = FIXED_STAGE_COUNT + (loops * STAGES_PER_LOOP);
	return {
		stageCount,
		minMinutes: loops * ESTIMATED_MINUTES_PER_LOOP_MIN,
		maxMinutes: loops * ESTIMATED_MINUTES_PER_LOOP_MAX,
	};
}

async function confirmLoopCountIfNeeded(ctx: ExtensionCommandContext, loops: number): Promise<boolean> {
	if (loops > LOOP_COUNT_HARD_LIMIT) {
		ctx.ui.notify(`Loop count ${loops} exceeds the hard limit of ${LOOP_COUNT_HARD_LIMIT}. Choose a smaller value.`, "warning");
		return false;
	}
	if (loops <= LOOP_COUNT_SOFT_CONFIRM_THRESHOLD) return true;

	const estimate = describeLoopExecutionEstimate(loops);
	const message = [
		`This run schedules approximately ${estimate.stageCount} subprocess stages.`,
		`Expected runtime: roughly ${estimate.minMinutes}-${estimate.maxMinutes} minutes, depending on model/tool activity.`,
		"Token/cost usage also scales with the number of loops.",
		"Do you want to continue with this large loop count?",
	].join("\n");

	if (typeof ctx.ui.confirm === "function") {
		const confirmed = await ctx.ui.confirm("Large loop count confirmation", message);
		if (!confirmed) {
			ctx.ui.notify("Loop count was not confirmed. Choose a smaller value or confirm the large run.", "info");
		}
		return confirmed;
	}

	const fallback = await ctx.ui.input("Type YES to confirm the large loop count", `YES to continue with ${loops} loops`);
	const confirmed = fallback?.trim().toUpperCase() === "YES";
	if (!confirmed) {
		ctx.ui.notify("Loop count was not confirmed. Choose a smaller value or confirm the large run.", "info");
	}
	return confirmed;
}

async function collectLoopCount(ctx: ExtensionCommandContext, title = "How many development loops do you want to run?", placeholder = "Enter a positive integer"): Promise<number | undefined> {
	ctx.ui.notify(
		"Extension suggestion: 5 to 20 loops usually balances depth with cost and runtime. You may choose another value.",
		"info",
	);
	while (true) {
		const input = await ctx.ui.input(title, placeholder);
		if (input === undefined) return undefined;

		const parsed = parsePositiveInteger(input);
		if (parsed === undefined) {
			ctx.ui.notify("Invalid value. Enter a positive integer.", "warning");
			continue;
		}

		if (await confirmLoopCountIfNeeded(ctx, parsed)) return parsed;
	}
}

async function collectResumeSourceSpecifier(args: string, ctx: ExtensionCommandContext): Promise<string | undefined> {
	const inline = args.trim();
	if (inline.length > 0) return inline;
	const input = await ctx.ui.input("Failed run path or execution index (NN)", "Example: 4 or docs/idea_refinement/artifacts_call_04");
	const trimmed = input?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

async function collectResumeFinalLoopCount(ctx: ExtensionCommandContext, lastConsistentLoop: number, suggestedFinalLoop: number): Promise<number | undefined> {
	while (true) {
		const input = await ctx.ui.input(
			"Final loop target for resumed execution",
			`Enter a positive integer >= ${lastConsistentLoop || 1} (suggested: ${suggestedFinalLoop})`,
		);
		if (input === undefined) return undefined;
		const parsed = parsePositiveInteger(input);
		if (parsed === undefined || parsed < lastConsistentLoop) {
			ctx.ui.notify(`Invalid value. Enter a positive integer >= ${lastConsistentLoop}.`, "warning");
			continue;
		}
		if (await confirmLoopCountIfNeeded(ctx, parsed)) return parsed;
	}
}

function formatResumeAnalysisSummary(analysis: Awaited<ReturnType<typeof analyzeFailedRunForResume>>): string {
	return [
		`- Source run: ${analysis.sourceRelativeCallDir}`,
		`- Failure category: ${analysis.failureCategory}`,
		`- Failure reason: ${analysis.failureReason ?? "not recorded"}`,
		`- Last consistent loop: ${analysis.lastConsistentLoop}`,
		`- Recommended start loop: ${analysis.recommendedStartLoop}`,
		`- Can skip bootstrap: ${analysis.canSkipBootstrap ? "yes" : "no"}`,
		`- Missing artifacts: ${analysis.missingArtifacts.length > 0 ? analysis.missingArtifacts.join(", ") : "none"}`,
	].join("\n");
}

async function collectResumeInstructions(ctx: ExtensionCommandContext, analysisSummary: string): Promise<string | undefined> {
	const template = [
		"# Resume workaround instructions",
		"",
		analysisSummary,
		"",
		"## Instructions",
		"- Describe any workaround instructions, constraints, exclusions, or special handling for the resumed run.",
		"- Keep the resumed execution anchored to the last consistent loop unless there is explicit new evidence.",
		"",
	].join("\n");
	const result = await ctx.ui.editor("Resume workaround instructions", template);
	const trimmed = result?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function getCurrentModelPattern(ctx: ExtensionCommandContext): string | undefined {
	if (!ctx.model) return undefined;
	return `${ctx.model.provider}/${ctx.model.id}`;
}

function getCurrentThinkingLevel(pi: ExtensionAPI): string | undefined {
	try {
		const thinkingLevel = pi.getThinkingLevel?.();
		return typeof thinkingLevel === "string" && thinkingLevel.length > 0 ? thinkingLevel : undefined;
	} catch {
		return undefined;
	}
}

function buildPauseResumeHelp(isPaused: boolean): string {
	return isPaused
		? `Paused • ${PAUSE_SHORTCUT} resume • ${STOP_SHORTCUT} stop`
		: `${PAUSE_SHORTCUT} pause • ${STOP_SHORTCUT} stop`;
}

function scoreSuffix(score: number | undefined): string {
	return typeof score === "number" ? ` • final score ${score}/100` : "";
}

function createPiPresenter(ctx: ExtensionCommandContext): RunPresenter {
	let lastWorking: string | undefined;
	ctx.ui.setWorkingVisible?.(true);
	return {
		render(state, frame) {
			state.spinnerFrame = state.isPaused ? "⏸" : STATUS_SPINNER_FRAMES[frame % STATUS_SPINNER_FRAMES.length];
			ctx.ui.setStatus(STATUS_KEY, buildIdeaRefinementStatusLine(state));
			ctx.ui.setWidget(WIDGET_KEY, buildIdeaRefinementWidgetLines(state));
			const help = buildPauseResumeHelp(state.isPaused === true);
			const working = state.currentDetail && !state.isPaused ? `${state.currentDetail} • ${help}` : help;
			const limited = working.length > 120 ? `${working.slice(0, 117)}...` : working;
			if (limited === lastWorking) return;
			lastWorking = limited;
			ctx.ui.setWorkingMessage?.(limited);
		},
		notify: (message, level) => ctx.ui.notify(message, level),
		close() {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			ctx.ui.setWorkingMessage?.(undefined);
			ctx.ui.setWorkingVisible?.(false);
		},
	};
}

function handlePauseShortcut(runtimeControl: WorkflowRuntimeControl, runInProgress: boolean, ctx: ExtensionContext): void {
	if (!runInProgress) {
		ctx.ui.notify("No idea-refinement workflow is currently running.", "warning");
		return;
	}
	const result = runtimeControl.togglePause();
	if (result.paused && !posixJobControlSupported()) {
		ctx.ui.notify(
			"Pause requested, but SIGSTOP/SIGCONT are not available on this platform. The subprocess may keep running until the stage completes.",
			"warning",
		);
	}
	ctx.ui.notify(result.message, result.paused ? "warning" : "info");
}

function handleStopShortcut(runtimeControl: WorkflowRuntimeControl, runInProgress: boolean, ctx: ExtensionContext): void {
	if (!runInProgress) {
		ctx.ui.notify("No idea-refinement workflow is currently running.", "warning");
		return;
	}
	const result = runtimeControl.requestStop("Workflow interrupted by user.");
	ctx.ui.notify(result.message, "warning");
}

export function createIdeaRefinementExtension(deps: IdeaRefinementExtensionDeps = defaultIdeaRefinementExtensionDeps) {
return function ideaRefinementExtension(pi: ExtensionAPI) {
	let runInProgress = false;
	const runtimeControl = new WorkflowRuntimeControl();

	pi.registerShortcut(PAUSE_SHORTCUT, {
		description: "Pause or resume the active idea-refinement workflow",
		handler: async (ctx) => {
			handlePauseShortcut(runtimeControl, runInProgress, ctx);
		},
	});

	pi.registerShortcut(STOP_SHORTCUT, {
		description: "Stop the active idea-refinement workflow",
		handler: async (ctx) => {
			handleStopShortcut(runtimeControl, runInProgress, ctx);
		},
	});

	pi.registerCommand("idea-refine-pause", {
		description: "Pause or resume the active idea-refinement workflow",
		handler: async (_args, ctx) => {
			handlePauseShortcut(runtimeControl, runInProgress, ctx);
		},
	});

	pi.registerCommand("idea-refine-stop", {
		description: "Stop the active idea-refinement workflow",
		handler: async (_args, ctx) => {
			handleStopShortcut(runtimeControl, runInProgress, ctx);
		},
	});

	/** Preflight checks plus the run lock, which also covers the dialogs that collect input. */
	const withRunLock = (command: string, body: (args: string, ctx: ExtensionCommandContext) => Promise<void>) =>
		async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
			if (!ctx.hasUI) {
				ctx.ui.notify(`/${command} requires interactive mode.`, "error");
				return;
			}
			if (!ctx.model) {
				ctx.ui.notify(`Select a model before running /${command}.`, "error");
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify(`Wait for the current agent to finish before starting /${command}.`, "warning");
				return;
			}
			if (runInProgress) {
				ctx.ui.notify("An idea-refinement run is already in progress.", "warning");
				return;
			}
			runInProgress = true;
			try {
				await body(args, ctx);
			} finally {
				runInProgress = false;
			}
		};

	pi.registerCommand("idea-refine", {
		description: "Runs the forced iterative idea-refinement workflow",
		handler: withRunLock("idea-refine", async (args, ctx) => {
			const idea = await collectIdea(args, ctx);
			if (!idea) {
				ctx.ui.notify("Run canceled: no idea was provided.", "info");
				return;
			}
			const loops = await collectLoopCount(ctx);
			if (loops === undefined) {
				ctx.ui.notify("Run canceled before loop count was defined.", "info");
				return;
			}

			await runSession({
				cwd: ctx.cwd,
				requestedLoops: loops,
				presenter: createPiPresenter(ctx),
				runtimeControl,
				validatorCheck: deps.runResponseValidatorCheck,
				messages: {
					starting: `Starting /idea-refine with ${loops} loop(s). Shortcuts: ${PAUSE_SHORTCUT} pause/resume, ${STOP_SHORTCUT} stop.`,
					completed: (dir, score) => `Idea refinement completed: ${dir}${scoreSuffix(score)}`,
					failed: (reason) => `Idea refinement workflow failed: ${reason}`,
				},
				execute: (hooks) => deps.runIdeaRefinementWorkflow({
					cwd: ctx.cwd,
					idea,
					loops,
					modelPattern: getCurrentModelPattern(ctx),
					thinkingLevel: getCurrentThinkingLevel(pi),
					...hooks,
				}),
			});
		}),
	});

	pi.registerCommand("idea-refine-resume", {
		description: "Resume a failed idea-refinement run from the last consistent loop using a failed call path or execution index (NN)",
		handler: withRunLock("idea-refine-resume", async (args, ctx) => {
			const sourceCallSpecifier = await collectResumeSourceSpecifier(args, ctx);
			if (!sourceCallSpecifier) {
				ctx.ui.notify("Resume canceled: no failed run path or execution index was provided.", "info");
				return;
			}

			let analysis: Awaited<ReturnType<typeof analyzeFailedRunForResume>>;
			try {
				analysis = await deps.analyzeFailedRunForResume(ctx.cwd, sourceCallSpecifier);
			} catch (error) {
				ctx.ui.notify(`Resume analysis failed: ${error instanceof Error ? error.message : String(error)}`, "error");
				return;
			}
			ctx.ui.notify(`Resume analysis ready: ${analysis.sourceRelativeCallDir} • last consistent loop ${analysis.lastConsistentLoop} • ${analysis.failureCategory}`, "info");

			const finalLoopCount = await collectResumeFinalLoopCount(
				ctx,
				analysis.lastConsistentLoop,
				Math.max(analysis.sourceManifest.requestedLoops, analysis.lastConsistentLoop),
			);
			if (finalLoopCount === undefined) {
				ctx.ui.notify("Resume canceled before the final loop target was defined.", "info");
				return;
			}
			const workaroundInstructions = await collectResumeInstructions(ctx, formatResumeAnalysisSummary(analysis));
			if (!workaroundInstructions) {
				ctx.ui.notify("Resume canceled: workaround instructions were not provided.", "info");
				return;
			}

			await runSession({
				cwd: ctx.cwd,
				requestedLoops: finalLoopCount,
				presenter: createPiPresenter(ctx),
				runtimeControl,
				validatorCheck: deps.runResponseValidatorCheck,
				messages: {
					starting: `Starting /idea-refine-resume from ${analysis.sourceRelativeCallDir} to loop ${finalLoopCount}. Shortcuts: ${PAUSE_SHORTCUT} pause/resume, ${STOP_SHORTCUT} stop.`,
					completed: (dir, score) => `Idea refinement resume completed: ${dir}${scoreSuffix(score)}`,
					failed: (reason) => `Idea refinement resume failed: ${reason}`,
				},
				execute: (hooks) => deps.runIdeaRefinementResumeWorkflow({
					cwd: ctx.cwd,
					sourceCallSpecifier,
					finalLoopCount,
					workaroundInstructions,
					modelPattern: getCurrentModelPattern(ctx),
					thinkingLevel: getCurrentThinkingLevel(pi),
					...hooks,
				}),
			});
		}),
	});
};
}

export default createIdeaRefinementExtension();
