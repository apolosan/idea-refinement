import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { Tone } from "./plugins/idea-refinement/lib/bars.ts";
import { configFromEnv } from "./plugins/idea-refinement/lib/config.ts";
import { LANGUAGES, messages, suggestLanguage, type Language, type Messages } from "./plugins/idea-refinement/lib/i18n.ts";
import { findAttachments, type Attachment } from "./plugins/idea-refinement/lib/media.ts";
import { posixJobControlSupported, shouldUseUnicode } from "./plugins/idea-refinement/lib/platform-support.ts";
import { progressSummary, renderProgress } from "./plugins/idea-refinement/lib/progress-view.ts";
import { runSession, type RunPresenter } from "./plugins/idea-refinement/lib/run-session.ts";
import type { ResumeSourceAnalysis } from "./plugins/idea-refinement/lib/types.ts";
import { parsePositiveInteger } from "./plugins/idea-refinement/lib/validation.ts";
import { runResponseValidatorCheck } from "./plugins/idea-refinement/lib/validator-check.ts";
import { LOOP_COUNT_HARD_LIMIT, LOOP_COUNT_SOFT_CONFIRM_THRESHOLD, stageCount } from "./plugins/idea-refinement/lib/workflow-limits.ts";
import { WorkflowRuntimeControl } from "./plugins/idea-refinement/lib/workflow-runtime-control.ts";
import { analyzeFailedRunForResume, formatResumeAnalysis, runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "./plugins/idea-refinement/lib/workflow.ts";

const STATUS_KEY = "idea-refinement";
const WIDGET_KEY = "idea-refinement-monitor";
const PAUSE_SHORTCUT = "ctrl+alt+p";
const STOP_SHORTCUT = "ctrl+alt+x";
const WORKING_MESSAGE_LIMIT = 120;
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

async function collectIdea(args: string, ctx: ExtensionCommandContext, t: Messages): Promise<string | undefined> {
	return args.trim() || (await ctx.ui.editor(t.host.ideaTitle, ""))?.trim() || undefined;
}

/** The suggested language comes first in the list. */
async function collectLanguage(ctx: ExtensionCommandContext, suggested: Language): Promise<Language | undefined> {
	if (typeof ctx.ui.select !== "function") return suggested;
	const options = [suggested, ...LANGUAGES.filter((language) => language !== suggested)];
	const names = options.map((language) => messages(language).languageName);
	const choice = await ctx.ui.select(messages(suggested).host.languageTitle, names);
	return choice === undefined ? undefined : options[names.indexOf(choice)];
}

async function confirmLoopCountIfNeeded(ctx: ExtensionCommandContext, loops: number, t: Messages): Promise<boolean> {
	if (loops > LOOP_COUNT_HARD_LIMIT) {
		ctx.ui.notify(t.host.loopsTooMany(loops, LOOP_COUNT_HARD_LIMIT), "warning");
		return false;
	}
	if (loops <= LOOP_COUNT_SOFT_CONFIRM_THRESHOLD) return true;

	const confirmed = typeof ctx.ui.confirm === "function"
		? await ctx.ui.confirm(t.host.confirmTitle, t.host.confirmBody(stageCount(loops), loops * ESTIMATED_MINUTES_PER_LOOP_MIN, loops * ESTIMATED_MINUTES_PER_LOOP_MAX))
		: (await ctx.ui.input(t.host.confirmInput(t.host.confirmWord), t.host.confirmWord))?.trim().toUpperCase() === t.host.confirmWord;
	if (!confirmed) ctx.ui.notify(t.host.loopsNotConfirmed, "info");
	return confirmed;
}

/** Asks until the answer is valid; undefined when the user cancels. */
async function collectLoopCount(ctx: ExtensionCommandContext, t: Messages, dialog: { title: string; placeholder: string; invalid: string; min: number }): Promise<number | undefined> {
	while (true) {
		const input = await ctx.ui.input(dialog.title, dialog.placeholder);
		if (input === undefined) return undefined;
		const parsed = parsePositiveInteger(input);
		if (parsed === undefined || parsed < dialog.min) {
			ctx.ui.notify(dialog.invalid, "warning");
			continue;
		}
		if (await confirmLoopCountIfNeeded(ctx, parsed, t)) return parsed;
	}
}

async function collectResumeInstructions(ctx: ExtensionCommandContext, analysis: ResumeSourceAnalysis, language: Language): Promise<string | undefined> {
	const t = messages(language).host;
	const template = [
		`# ${t.instructionsTitle}`,
		"",
		...formatResumeAnalysis(analysis, language),
		"",
		`## ${t.instructionsHeading}`,
		...t.instructionsBody,
		"",
	].join("\n");
	return (await ctx.ui.editor(t.instructionsTitle, template))?.trim() || undefined;
}

function getCurrentThinkingLevel(pi: ExtensionAPI): string | undefined {
	try {
		return pi.getThinkingLevel?.() || undefined;
	} catch {
		return undefined;
	}
}

/** Model settings of the session, passed on to every stage. */
function sessionModel(pi: ExtensionAPI, ctx: ExtensionCommandContext) {
	const { provider, id, api, input } = ctx.model!;
	return {
		mediaSupport: {
			image: input?.includes("image") ?? true,
			pdf: false,
			// Pi has no audio or video type: artifact-guard.ts adds the file to Google's own request format.
			audioVideo: (api === "google-generative-ai" || api === "google-vertex") && /gemini/i.test(id),
		},
		modelPattern: `${provider}/${id}`,
		thinkingLevel: getCurrentThinkingLevel(pi),
		loadExtensions: ctx.modelRegistry?.getRegisteredProviderIds?.().includes(provider) ?? false,
	};
}

const THEME_COLORS: Partial<Record<Tone, string>> = { bright: "text", dim: "dim", success: "success", error: "error", accent: "accent" };

function createPiPresenter(ctx: ExtensionCommandContext, language: Language): RunPresenter {
	const t = messages(language);
	const paint = (text: string, tone: Tone) => {
		const color = THEME_COLORS[tone];
		return color && text && !process.env.NO_COLOR ? ctx.ui.theme.fg(color, text) : text;
	};
	let lastWorking: string | undefined;
	ctx.ui.setWorkingVisible?.(true);
	return {
		render(state, tick) {
			const lines = renderProgress(state, { language, tick, width: (process.stdout.columns || 80) - 2, unicode: shouldUseUnicode() });
			ctx.ui.setStatus(STATUS_KEY, progressSummary(state, language));
			ctx.ui.setWidget(WIDGET_KEY, lines.map((line) => line.map(([text, tone]) => paint(text, tone)).join("")));
			const help = t.host.shortcutHelp(PAUSE_SHORTCUT, STOP_SHORTCUT, state.isPaused === true);
			const working = state.currentDetail && !state.isPaused ? `${state.currentDetail} • ${help}` : help;
			const limited = working.length > WORKING_MESSAGE_LIMIT ? `${working.slice(0, WORKING_MESSAGE_LIMIT - 1)}…` : working;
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

export function createIdeaRefinementExtension(deps: IdeaRefinementExtensionDeps = defaultIdeaRefinementExtensionDeps) {
	return function ideaRefinementExtension(pi: ExtensionAPI) {
		const config = configFromEnv(process.env);
		const uiLanguage = config.language ?? suggestLanguage();
		const ui = messages(uiLanguage);
		const runtimeControl = new WorkflowRuntimeControl();
		runtimeControl.language = uiLanguage;
		let runInProgress = false;

		const pause = async (ctx: ExtensionContext): Promise<void> => {
			const result = runtimeControl.togglePause();
			if (result.paused && !posixJobControlSupported()) ctx.ui.notify(ui.host.pauseUnsupported, "warning");
			ctx.ui.notify(result.message, result.paused || !runtimeControl.isRunActive() ? "warning" : "info");
		};
		const stop = async (ctx: ExtensionContext): Promise<void> => {
			ctx.ui.notify(runtimeControl.requestStop().message, "warning");
		};
		pi.registerShortcut(PAUSE_SHORTCUT, { description: ui.host.describe.pause, handler: pause });
		pi.registerShortcut(STOP_SHORTCUT, { description: ui.host.describe.stop, handler: stop });
		pi.registerCommand("idea-refine-pause", { description: ui.host.describe.pause, handler: (_args, ctx) => pause(ctx) });
		pi.registerCommand("idea-refine-stop", { description: ui.host.describe.stop, handler: (_args, ctx) => stop(ctx) });

		/** Preflight checks plus the run lock, which also covers the dialogs that collect input. */
		const withRunLock = (command: string, body: (args: string, ctx: ExtensionCommandContext) => Promise<void>) =>
			async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
				if (!ctx.hasUI) return ctx.ui.notify(ui.host.needsInteractive(command), "error");
				if (!ctx.model) return ctx.ui.notify(ui.host.needsModel(command), "error");
				if (!ctx.isIdle()) return ctx.ui.notify(ui.host.needsIdle(command), "warning");
				if (runInProgress) return ctx.ui.notify(ui.host.alreadyRunning, "warning");
				runInProgress = true;
				try {
					await body(args, ctx);
				} finally {
					runInProgress = false;
					runtimeControl.language = uiLanguage;
				}
			};

		pi.registerCommand("idea-refine", {
			description: ui.host.describe.run,
			handler: withRunLock("idea-refine", async (args, ctx) => {
				const idea = await collectIdea(args, ctx, ui);
				if (!idea) return ctx.ui.notify(ui.host.noIdea, "info");
				let attachments: Attachment[];
				try {
					const found = await findAttachments(idea, ctx.cwd, ui);
					attachments = found.attachments;
					if (found.missing.length > 0 && !await ctx.ui.confirm?.(found.missing.map(ui.media.missing).join("\n"), ui.media.continueWithout)) {
						return ctx.ui.notify(found.missing.map(ui.media.missing).join("\n"), "warning");
					}
				} catch (error) {
					return ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
				const language = config.language ?? await collectLanguage(ctx, uiLanguage);
				if (!language) return ctx.ui.notify(ui.host.noLanguage, "info");
				const t = messages(language);
				ctx.ui.notify(t.host.loopsHint, "info");
				const loops = await collectLoopCount(ctx, t, {
					title: t.host.loopsTitle,
					placeholder: t.host.loopsPlaceholder(config.defaultLoops),
					invalid: t.host.loopsInvalid,
					min: 1,
				});
				if (loops === undefined) return ctx.ui.notify(t.host.noLoops, "info");

				runtimeControl.language = language;
				await runSession({
					cwd: ctx.cwd,
					language,
					requestedLoops: loops,
					presenter: createPiPresenter(ctx, language),
					runtimeControl,
					validatorCheck: deps.runResponseValidatorCheck,
					startMessage: `${t.host.starting(loops)} ${t.host.shortcuts(PAUSE_SHORTCUT, STOP_SHORTCUT)}`,
					execute: (hooks) => deps.runIdeaRefinementWorkflow({
						cwd: ctx.cwd,
						idea,
						loops,
						language,
						attachments,
						fallbackModels: config.fallbackModels,
						...sessionModel(pi, ctx),
						...hooks,
					}),
				});
			}),
		});

		pi.registerCommand("idea-refine-resume", {
			description: ui.host.describe.resume,
			handler: withRunLock("idea-refine-resume", async (args, ctx) => {
				const sourceCallSpecifier = args.trim() || (await ctx.ui.input(ui.host.resumeSourceTitle, ui.host.resumeSourceExample))?.trim();
				if (!sourceCallSpecifier) return ctx.ui.notify(ui.host.noResumeSource, "info");

				let analysis: ResumeSourceAnalysis;
				try {
					analysis = await deps.analyzeFailedRunForResume(ctx.cwd, sourceCallSpecifier, uiLanguage);
				} catch (error) {
					return ctx.ui.notify(ui.host.analysisFailed(error instanceof Error ? error.message : String(error)), "error");
				}
				const { lastConsistentLoop, sourceManifest, sourceRelativeCallDir } = analysis;
				const { language } = sourceManifest;
				const t = messages(language);
				ctx.ui.notify(t.host.analysisReady(sourceRelativeCallDir, lastConsistentLoop, analysis.failureCategory), "info");

				const min = Math.max(lastConsistentLoop, 1);
				const finalLoopCount = await collectLoopCount(ctx, t, {
					title: t.host.finalLoopsTitle,
					placeholder: t.host.finalLoopsPlaceholder(min, Math.max(sourceManifest.requestedLoops, min)),
					invalid: t.host.finalLoopsInvalid(min),
					min,
				});
				if (finalLoopCount === undefined) return ctx.ui.notify(t.host.noFinalLoops, "info");
				const workaroundInstructions = await collectResumeInstructions(ctx, analysis, language);
				if (!workaroundInstructions) return ctx.ui.notify(t.host.noInstructions, "info");

				runtimeControl.language = language;
				await runSession({
					cwd: ctx.cwd,
					language,
					requestedLoops: finalLoopCount,
					presenter: createPiPresenter(ctx, language),
					runtimeControl,
					validatorCheck: deps.runResponseValidatorCheck,
					startMessage: `${t.host.resuming(sourceRelativeCallDir, finalLoopCount)} ${t.host.shortcuts(PAUSE_SHORTCUT, STOP_SHORTCUT)}`,
					execute: (hooks) => deps.runIdeaRefinementResumeWorkflow({
						cwd: ctx.cwd,
						sourceCallSpecifier,
						finalLoopCount,
						workaroundInstructions,
						fallbackModels: config.fallbackModels,
						...sessionModel(pi, ctx),
						...hooks,
					}),
				});
			}),
		});
	};
}

export default createIdeaRefinementExtension();
