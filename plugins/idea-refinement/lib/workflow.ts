import path from "node:path";
import { promises as fs } from "node:fs";
import { WorkflowError, type WorkflowErrorCode } from "./errors.ts";
import { classifyFailure, createModelPolicy, nextFallback, type ModelPolicy } from "./fallback.ts";
import { validateChecklistArtifact, validateMediaArtifact, validateReportArtifact, type FinalArtifactValidationResult } from "./final-artifact-validator.ts";
import { DEFAULT_LANGUAGE, isWrongLanguage, messages, type Language, type Messages } from "./i18n.ts";
import { extractMarkedSections } from "./marker-parser.ts";
import { assertMediaSupported, INLINE_MEDIA_ENV, prepareMedia, type Attachment, type MediaSupport } from "./media.ts";
import { generateRandomNumber } from "./number-generator.ts";
import { atomicWriteTextFile, copyTextFileAtomic, writeMarkdownFile } from "./io.ts";
import {
	createCarriedForwardLoopEntry,
	createInitialManifest,
	createLoopEntry,
	createStageRecord,
	markStageCarriedForward,
	markStageFailure,
	markStagePending,
	markStageRunning,
	markStageSuccess,
	readManifest,
	saveManifest,
} from "./manifest.ts";
import { diffSnapshots, formatSnapshotDiff, takeSnapshot, type SnapshotDiff } from "./post-hoc-check.ts";
import { allocateCallWorkspace, ensureLoopDirectory, getCallDirectoryName, getLoopDirectoryName, toProjectRelativePath, type CallWorkspace } from "./path-utils.ts";
import { piBackend } from "./pi-backend.ts";
import {
	buildChecklistUserPrompt,
	buildDevelopmentUserPrompt,
	buildEvaluateLearningUserPrompt,
	buildInitialArtifactsUserPrompt,
	buildMediaPromptContext,
	buildMediaUserPrompt,
	buildReportUserPrompt,
	checklistSystemPrompt,
	developmentSystemPrompt,
	evaluateLearningSystemPrompt,
	initialArtifactsSystemPrompt,
	mediaSystemPrompt,
	reportSystemPrompt,
	WORKFLOW_ASSUMPTIONS,
	type PromptProfile,
} from "./prompts.ts";
import { runStage } from "./runner.ts";
import type {
	DirectivePolicy,
	LoopManifestEntry,
	ResumeSourceAnalysis,
	StageExecutionResult,
	StageInvocation,
	StageName,
	StageRecord,
	WorkflowManifest,
	WorkflowProgressEvent,
} from "./types.ts";
import type { WorkflowRuntimeControl } from "./workflow-runtime-control.ts";
import { buildStageStatusMessage } from "./ui-monitor.ts";
import { determineDirectivePolicy, extractComponentScores, extractOverallScore, isScoreFormulaConsistent } from "./validation.ts";
import { assertValidLoopCount } from "./workflow-limits.ts";

interface WorkflowInputBase {
	cwd: string;
	modelPattern?: string;
	thinkingLevel?: string;
	/** Models the user allows as replacements, in order. */
	fallbackModels?: string[];
	/** Pi only: the session provider was registered by an extension. */
	loadExtensions?: boolean;
	onStatus?: (message: string | undefined) => void;
	onEvent?: (event: WorkflowProgressEvent) => void;
	runtimeControl?: WorkflowRuntimeControl;
	/** Agent CLI to run; Pi when absent. */
	invocation?: StageInvocation;
	/** What the session model takes; decides how attachments are converted. */
	mediaSupport?: MediaSupport;
	/** Waits before retrying a temporary provider error. */
	retryDelaysMs?: readonly number[];
}

export interface WorkflowRunInput extends WorkflowInputBase {
	idea: string;
	loops: number;
	language?: Language;
	attachments?: Attachment[];
}

export interface WorkflowRunResult {
	callDir: string;
	relativeCallDir: string;
	manifest: WorkflowManifest;
	latestScore?: number;
}

export interface WorkflowResumeInput extends WorkflowInputBase {
	sourceCallSpecifier: string;
	finalLoopCount: number;
	workaroundInstructions: string;
}

export interface WorkflowResumeResult extends WorkflowRunResult {
	resumeAnalysis: ResumeSourceAnalysis;
}

/** A rejected output. Keeps the text so the raw attempt can be saved. */
class StageValidationError extends Error {
	readonly result: StageExecutionResult;
	readonly code?: WorkflowErrorCode;
	readonly markerless: boolean;

	constructor(cause: unknown, result: StageExecutionResult) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = "StageValidationError";
		this.result = result;
		this.code = cause instanceof WorkflowError ? cause.code : undefined;
		this.markerless = cause instanceof WorkflowError && cause.markerless;
	}
}

function errorCode(error: unknown): WorkflowErrorCode | undefined {
	return error instanceof WorkflowError || error instanceof StageValidationError ? error.code : undefined;
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

function resolveSourceCallDir(cwd: string, sourceCallSpecifier: string, t: Messages): string {
	const trimmed = sourceCallSpecifier.trim();
	if (!trimmed) throw new Error(t.errors.resumeNeedsSource);
	const resumeRoot = path.join(cwd, "docs", "idea_refinement");
	const resolved = /^\d+$/.test(trimmed)
		? path.join(resumeRoot, getCallDirectoryName(Number.parseInt(trimmed, 10)))
		: path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed);
	const relative = path.relative(resumeRoot, resolved);
	if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative) || !/^artifacts_call_\d+$/.test(path.basename(resolved))) {
		throw new Error(t.errors.resumeOutside(resumeRoot));
	}
	return resolved;
}

function isSuccessfulOrCarriedForwardStage(status: StageRecord["status"] | undefined): boolean {
	return status === "success" || status === "carried_forward";
}

function determineResumeFailureCategory(manifest: WorkflowManifest): ResumeSourceAnalysis["failureCategory"] {
	if (!isSuccessfulOrCarriedForwardStage(manifest.bootstrap.status)) return "bootstrap_failed";
	if (manifest.report.status === "failed") return "report_failed";
	if (manifest.checklist.status === "failed") return "checklist_failed";

	const failedLoop = manifest.loops.find((loop) => loop.stages.evaluate.status === "failed" || loop.stages.learning.status === "failed" || loop.stages.develop.status === "failed");
	if (failedLoop?.stages.develop.status === "failed") return "loop_develop_failed";
	if (failedLoop && (failedLoop.stages.evaluate.status === "failed" || failedLoop.stages.learning.status === "failed")) return "loop_evaluate_failed";
	return "unknown_failed";
}

function extractFailedLoopNumber(manifest: WorkflowManifest): number | undefined {
	const failedLoop = manifest.loops.find((loop) => loop.stages.develop.status === "failed" || loop.stages.evaluate.status === "failed" || loop.stages.learning.status === "failed");
	return failedLoop?.loopNumber;
}

function areLoopStagesConsistent(loop: LoopManifestEntry): boolean {
	return isSuccessfulOrCarriedForwardStage(loop.stages.develop.status)
		&& isSuccessfulOrCarriedForwardStage(loop.stages.evaluate.status)
		&& isSuccessfulOrCarriedForwardStage(loop.stages.learning.status);
}

function buildResumePromptContext(analysis: ResumeSourceAnalysis, workaroundInstructions: string, finalLoopCount: number, resumeContextRelativePath: string): string {
	const missingArtifactsLine = analysis.missingArtifacts.length > 0 ? analysis.missingArtifacts.join(", ") : "none";
	const failureLoopLine = analysis.failedLoopNumber !== undefined ? String(analysis.failedLoopNumber) : "n/a";
	return [
		"Resume context:",
		`- Resume source run: ${analysis.sourceRelativeCallDir}`,
		`- Failure category: ${analysis.failureCategory}`,
		`- Failure reason: ${analysis.failureReason ?? "not recorded"}`,
		`- Last consistent loop: ${analysis.lastConsistentLoop}`,
		`- Failed loop (if any): ${failureLoopLine}`,
		`- Bootstrap can be reused: ${analysis.canSkipBootstrap ? "yes" : "no"}`,
		`- Final loop target for this resumed execution: ${finalLoopCount}`,
		`- Missing artifacts detected during analysis: ${missingArtifactsLine}`,
		`- Read the explicit resume instructions file before responding: ${resumeContextRelativePath}`,
		"- Respect the workaround instructions and focus on continuing from the last consistent state rather than restarting analysis from scratch.",
		"- Do not assume the failed partial loop is trustworthy unless explicitly restated in the resume instructions.",
		"",
		"User workaround instructions:",
		workaroundInstructions,
	].join("\n");
}

/** Summary shown before a resume; also the body of RESUME_CONTEXT.md. */
export function formatResumeAnalysis(analysis: ResumeSourceAnalysis, language: Language): string[] {
	const t = messages(language).resume;
	return [
		`- ${t.source}: ${analysis.sourceRelativeCallDir}`,
		`- ${t.category}: ${analysis.failureCategory}`,
		`- ${t.reason}: ${analysis.failureReason ?? t.notRecorded}`,
		`- ${t.requestedLoops}: ${analysis.sourceManifest.requestedLoops}`,
		`- ${t.lastConsistent}: ${analysis.lastConsistentLoop}`,
		`- ${t.startLoop}: ${analysis.recommendedStartLoop}`,
		`- ${t.canSkipBootstrap}: ${analysis.canSkipBootstrap ? t.yes : t.no}`,
		`- ${t.missing}: ${analysis.missingArtifacts.length > 0 ? analysis.missingArtifacts.join(", ") : t.none}`,
	];
}

function buildResumeContextDocument(analysis: ResumeSourceAnalysis, workaroundInstructions: string, finalLoopCount: number, language: Language): string {
	const t = messages(language);
	return [
		t.artifacts.resumeContext.title,
		"",
		...formatResumeAnalysis(analysis, language),
		`- ${t.resume.target}: ${finalLoopCount}`,
		"",
		t.artifacts.resumeContext.instructions,
		workaroundInstructions,
	].join("\n");
}

export async function analyzeFailedRunForResume(cwd: string, sourceCallSpecifier: string, language: Language = DEFAULT_LANGUAGE): Promise<ResumeSourceAnalysis> {
	const t = messages(language);
	const sourceCallDir = resolveSourceCallDir(cwd, sourceCallSpecifier, t);
	const resumeRoot = path.join(cwd, "docs", "idea_refinement");
	const [resumeRootRealPath, sourceCallRealPath] = await Promise.all([
		fs.realpath(resumeRoot),
		fs.realpath(sourceCallDir),
	]);
	const realRelative = path.relative(resumeRootRealPath, sourceCallRealPath);
	if (realRelative === "" || realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
		throw new Error(t.errors.resumeOutside(resumeRoot));
	}
	const sourceManifestPath = path.join(sourceCallRealPath, "run.json");
	let manifestRaw: WorkflowManifest;
	try {
		manifestRaw = await readManifest(sourceManifestPath);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(t.errors.resumeManifest(sourceManifestPath, message));
	}
	if (manifestRaw.status !== "failed") {
		throw new Error(t.errors.resumeNotFailed(sourceManifestPath, manifestRaw.status));
	}

	const sourceRelativeCallDir = toProjectRelativePath(cwd, sourceCallRealPath);
	const missingArtifacts: string[] = [];
	const bootstrapRequiredPaths = [
		path.join(sourceCallRealPath, "IDEA.md"),
		path.join(sourceCallRealPath, "DIRECTIVE.md"),
		path.join(sourceCallRealPath, "CRITERIA.md"),
		path.join(sourceCallRealPath, "DIAGNOSIS.md"),
		path.join(sourceCallRealPath, "METRICS.md"),
		path.join(sourceCallRealPath, "LEARNING.md"),
		path.join(sourceCallRealPath, "BACKLOG.md"),
	];
	for (const artifactPath of bootstrapRequiredPaths) {
		if (!(await fileExists(artifactPath))) missingArtifacts.push(path.basename(artifactPath));
	}

	let lastConsistentLoop = 0;
	for (let loopNumber = 1; loopNumber <= manifestRaw.completedLoops; loopNumber += 1) {
		const loop = manifestRaw.loops.find((entry) => entry.loopNumber === loopNumber);
		if (!loop) break;
		const loopDir = path.join(sourceCallRealPath, "loops", getLoopDirectoryName(loopNumber));
		const filesOk = await Promise.all([
			fileExists(path.join(loopDir, "RESPONSE.md")),
			fileExists(path.join(loopDir, "FEEDBACK.md")),
			fileExists(path.join(loopDir, "LEARNING.md")),
			fileExists(path.join(loopDir, "BACKLOG.md")),
		]);
		const stagesOk = areLoopStagesConsistent(loop);
		if (filesOk.every(Boolean) && stagesOk) lastConsistentLoop = loopNumber;
		else break;
	}

	const bootstrapConsistent = isSuccessfulOrCarriedForwardStage(manifestRaw.bootstrap.status) && missingArtifacts.length === 0;
	const failureCategory = determineResumeFailureCategory(manifestRaw);
	const failedLoopNumber = extractFailedLoopNumber(manifestRaw);
	const recommendedStartLoop = lastConsistentLoop + 1;
	const lastConsistentScore = manifestRaw.loops.find((loop) => loop.loopNumber === lastConsistentLoop)?.score;

	return {
		sourceCallDir: sourceCallRealPath,
		sourceRelativeCallDir,
		sourceManifestPath,
		sourceManifest: manifestRaw,
		failureCategory,
		lastConsistentLoop,
		lastConsistentScore,
		bootstrapConsistent,
		failedLoopNumber,
		recommendedStartLoop,
		canSkipBootstrap: bootstrapConsistent,
		failureReason: manifestRaw.lastError,
		missingArtifacts,
	};
}

/** Everything the stages of one run share. */
interface RunContext {
	cwd: string;
	workspace: CallWorkspace;
	manifest: WorkflowManifest;
	relativeCallDir: string;
	loops: number;
	policy: ModelPolicy;
	/** Extra context appended to every user prompt (resume instructions, attachments). */
	promptContext: string[];
	onStatus?: (message: string | undefined) => void;
	onEvent?: (event: WorkflowProgressEvent) => void;
	runtimeControl?: WorkflowRuntimeControl;
	invocation?: StageInvocation;
}

type ContextEvent = Omit<WorkflowProgressEvent, "relativeCallDir" | "requestedLoops" | "completedLoops">;

function emit(ctx: RunContext, event: ContextEvent): void {
	ctx.onEvent?.({
		relativeCallDir: ctx.relativeCallDir,
		requestedLoops: ctx.loops,
		completedLoops: ctx.manifest.completedLoops,
		...event,
	});
}

function save(ctx: RunContext): Promise<void> {
	return saveManifest(ctx.workspace.rootFiles.manifest, ctx.manifest);
}

function promptProfile(ctx: RunContext): PromptProfile {
	return { language: ctx.manifest.language, toolContract: (ctx.invocation?.backend ?? piBackend).toolContract };
}

function withPromptContext(ctx: RunContext, prompt: string): string {
	return [prompt, ...ctx.promptContext].join("\n\n");
}

interface StageSpec {
	record: StageRecord;
	stageName: StageName;
	loopNumber?: number;
	systemPrompt: string;
	userPrompt: string;
	statusMessage: string;
	resultValidator?: (result: StageExecutionResult) => void;
	persistResult: (result: StageExecutionResult) => Promise<void>;
	earlySuccessValidator?: (normalizedAssistantText: string) => boolean;
	env?: Record<string, string>;
}

function toolTarget(args: unknown): string | undefined {
	if (typeof args !== "object" || args === null) return undefined;
	const { file_path, path: target, pattern, command } = args as Record<string, unknown>;
	const value = [file_path, target, pattern, command].find((candidate) => typeof candidate === "string");
	return typeof value === "string" ? value : undefined;
}

/** Waits before a retry; stopping the run ends the wait, pausing it extends the wait. */
async function waitForRetry(ctx: RunContext, delayMs: number): Promise<void> {
	const tickMs = 200;
	for (let waited = 0; waited < delayMs;) {
		ctx.runtimeControl?.ensureNotStopped();
		const step = Math.min(tickMs, delayMs - waited);
		await new Promise((resolve) => setTimeout(resolve, step));
		if (!ctx.runtimeControl?.isPaused()) waited += step;
	}
	ctx.runtimeControl?.ensureNotStopped();
}

/** Runs one agent process, walking the fallback ladder (fallback.ts) when the provider refuses it. */
async function runStageWithFallback(ctx: RunContext, spec: StageSpec, userPrompt: string): Promise<StageExecutionResult> {
	const { cwd, manifest, runtimeControl } = ctx;
	const t = messages(manifest.language);
	const { stageName, loopNumber, record } = spec;
	let retriesUsed = 0;
	while (true) {
		try {
			const result = await runStage({
				cwd,
				model: ctx.policy.model,
				thinkingLevel: ctx.policy.thinkingLevel,
				loadExtensions: ctx.policy.loadExtensions,
				language: manifest.language,
				systemPrompt: spec.systemPrompt,
				userPrompt,
				userPromptTransport: "stdin",
				logPath: path.resolve(cwd, record.logPath),
				stderrPath: path.resolve(cwd, record.stderrPath),
				protectedRoots: [ctx.workspace.callDir],
				invocation: ctx.invocation,
				earlySuccessValidator: spec.earlySuccessValidator,
				env: spec.env,
				runtimeControl,
				onProgress: (detail) => {
					const message = buildStageStatusMessage(spec.statusMessage, detail);
					ctx.onStatus?.(message);
					emit(ctx, { type: "stage_progress", message, stageName, stageStatus: record.status, loopNumber });
				},
				onEvent: (event) => {
					if (event.type === "tool_execution_start") {
						const target = toolTarget(event.args);
						emit(ctx, {
							type: "tool_start",
							stageName,
							loopNumber,
							message: t.progress.toolRunning(event.toolName),
							toolName: event.toolName,
							toolTarget: target && path.isAbsolute(target) ? toProjectRelativePath(cwd, target) : target,
						});
					} else if (event.type === "tool_execution_end") {
						const message = event.isError ? t.progress.toolFailed(event.toolName) : t.progress.toolDone(event.toolName);
						emit(ctx, { type: "tool_end", stageName, loopNumber, message, toolName: event.toolName, isError: event.isError });
					}
				},
			});
			if (result.usage.cost > 0) manifest.totalCostUsd = (manifest.totalCostUsd ?? 0) + result.usage.cost;
			return result;
		} catch (error) {
			runtimeControl?.ensureNotStopped();
			const step = nextFallback(ctx.policy, error, retriesUsed, t);
			if (!step) {
				if (classifyFailure(error) !== "access") throw error;
				throw new Error(t.errors.access((error as Error).message, String(manifest.callNumber).padStart(2, "0")));
			}
			if (step.record) {
				(manifest.fallbacks ??= []).push(step.record);
				await save(ctx);
				retriesUsed = 0;
			} else {
				retriesUsed += 1;
			}
			ctx.onStatus?.(step.message);
			emit(ctx, { type: "fallback", stageName, loopNumber, message: step.message });
			await waitForRetry(ctx, step.delayMs);
		}
	}
}

const LANGUAGE_MAX_RETRIES = 2;

async function runManagedStage(ctx: RunContext, spec: StageSpec): Promise<StageExecutionResult> {
	const { manifest } = ctx;
	const { record, stageName, loopNumber, statusMessage } = spec;
	const t = messages(manifest.language);
	ctx.runtimeControl?.ensureNotStopped();
	markStageRunning(record);
	await save(ctx);
	ctx.onStatus?.(statusMessage);
	emit(ctx, { type: "stage_started", message: statusMessage, stageName, stageStatus: record.status, loopNumber });

	try {
		let result = await runStageWithFallback(ctx, spec, spec.userPrompt);
		// MEDIA.md is exempt: it may quote long passages in the language of the file.
		for (let attempt = 1; stageName !== "media" && isWrongLanguage(result.text, manifest.language); attempt += 1) {
			if (attempt > LANGUAGE_MAX_RETRIES) throw new WorkflowError("wrong_language", t.errors.wrongLanguage(t.languageName));
			const message = t.progress.languageRetry(attempt, LANGUAGE_MAX_RETRIES);
			ctx.onStatus?.(message);
			emit(ctx, { type: "fallback", stageName, loopNumber, message });
			result = await runStageWithFallback(ctx, spec, [
				spec.userPrompt,
				`CRITICAL: Your previous response was rejected because it was written in the wrong language. Write all prose, headings, and tables in ${t.languageNameForPrompt}.`,
			].join("\n\n"));
		}
		try {
			spec.resultValidator?.(result);
		} catch (validationError) {
			throw new StageValidationError(validationError, result);
		}
		await spec.persistResult(result);
		markStageSuccess(record, result);
		await save(ctx);
		emit(ctx, {
			type: "stage_completed",
			message: t.progress.stageCompleted(t.stages[stageName], loopNumber, ctx.loops),
			stageName,
			stageStatus: record.status,
			loopNumber,
		});
		return result;
	} catch (error) {
		markStageFailure(record, error);
		await save(ctx);
		emit(ctx, {
			type: "stage_failed",
			message: error instanceof Error ? error.message : String(error),
			stageName,
			stageStatus: record.status,
			loopNumber,
			isError: true,
		});
		throw error;
	}
}

/** Keeps the rejected text for debugging; failing to write it must not break the retry flow. */
async function saveRawAttempt(ctx: RunContext, rawPath: string, paths: string[], error: unknown): Promise<void> {
	if (!(error instanceof StageValidationError)) return;
	try {
		await writeMarkdownFile(rawPath, error.result.text);
		const relativeRawPath = toProjectRelativePath(ctx.cwd, rawPath);
		if (!paths.includes(relativeRawPath)) paths.push(relativeRawPath);
		await save(ctx);
	} catch (rawWriteError) {
		console.error(`[idea-refinement] Failed to save raw attempt at ${rawPath}:`, rawWriteError);
	}
}

const STAGE_MAX_RETRIES = 3;

async function runBootstrapStage(ctx: RunContext, randomNumber: number, policy: DirectivePolicy): Promise<void> {
	const { cwd, workspace, manifest } = ctx;
	const { rootFiles } = workspace;
	const t = messages(manifest.language);
	const REQUIRED_FILES = ["DIRECTIVE.md", "LEARNING.md", "CRITERIA.md", "DIAGNOSIS.md", "METRICS.md", "BACKLOG.md"];

	for (let attempt = 1; ; attempt++) {
		try {
			await runManagedStage(ctx, {
				record: manifest.bootstrap,
				stageName: "bootstrap",
				systemPrompt: initialArtifactsSystemPrompt(promptProfile(ctx)),
				userPrompt: withPromptContext(ctx, buildInitialArtifactsUserPrompt({ cwd, workspace, randomNumber, policy, language: manifest.language })),
				statusMessage: `${t.progress.bootstrap(ctx.relativeCallDir)}${attempt > 1 ? t.progress.attempt(attempt, STAGE_MAX_RETRIES) : ""}`,
				earlySuccessValidator: (text) => doesNotThrow(() => extractMarkedSections(text, REQUIRED_FILES)),
				resultValidator: (result) => { extractMarkedSections(result.text, REQUIRED_FILES); },
				persistResult: async (result) => {
					const sections = extractMarkedSections(result.text, REQUIRED_FILES);
					await writeMarkdownFile(rootFiles.directive, sections["DIRECTIVE.md"]);
					await writeMarkdownFile(rootFiles.learning, sections["LEARNING.md"]);
					await writeMarkdownFile(rootFiles.criteria, sections["CRITERIA.md"]);
					await writeMarkdownFile(rootFiles.diagnosis, sections["DIAGNOSIS.md"]);
					await writeMarkdownFile(rootFiles.metrics, sections["METRICS.md"]);
					await writeMarkdownFile(rootFiles.backlog, sections["BACKLOG.md"]);
				},
			});
			return;
		} catch (error) {
			if (errorCode(error) !== "sections") throw error;
			const detail = (error as Error).message;
			const rawPath = path.join(workspace.callDir, `bootstrap-raw-attempt-${attempt}.md`);
			await saveRawAttempt(ctx, rawPath, manifest.rawAttemptPaths.bootstrap, error);
			ctx.onStatus?.(t.progress.bootstrapRetry(attempt, STAGE_MAX_RETRIES, detail));
			if (attempt === STAGE_MAX_RETRIES) throw new Error(t.errors.extraction(t.stages.bootstrap, attempt, rawPath, detail));
		}
	}
}

async function runLoop(ctx: RunContext, loopNumber: number): Promise<number | undefined> {
	const { cwd, workspace, manifest, loops } = ctx;
	const { rootFiles } = workspace;
	const { language } = manifest;
	const t = messages(language);
	ctx.runtimeControl?.ensureNotStopped();

	const randomNumber = generateRandomNumber();
	const loopDir = await ensureLoopDirectory(workspace, loopNumber);
	const loopEntry = createLoopEntry({ cwd, loopNumber, randomNumber, loopDir, logsDir: workspace.logsDir });
	manifest.loops.push(loopEntry);
	await save(ctx);

	// Snapshot C7: refinement artifacts before and after develop.
	const snapshot = () => takeSnapshot(workspace.callDir, { fileExtensions: [".md"], ignoreDirs: ["logs", "loops", "media"], maxDepth: 3, maxFiles: 5000 });
	const snapshotBefore = await snapshot();

	await runManagedStage(ctx, {
		record: loopEntry.stages.develop,
		stageName: "develop",
		loopNumber,
		systemPrompt: developmentSystemPrompt(promptProfile(ctx)),
		userPrompt: withPromptContext(ctx, buildDevelopmentUserPrompt({
			cwd, workspace, loopNumber, requestedLoops: loops, randomNumber, directivePolicy: manifest.directivePolicy, language,
		})),
		statusMessage: t.progress.develop(loopNumber, loops),
		persistResult: async (result) => {
			await writeMarkdownFile(rootFiles.response, result.text);
			await writeMarkdownFile(path.join(loopDir, "RESPONSE.md"), result.text);
		},
	});

	const c7Diff: SnapshotDiff = diffSnapshots(snapshotBefore, await snapshot());
	loopEntry.c7Snapshot = {
		hasChanges: c7Diff.hasChanges,
		diffSummary: formatSnapshotDiff(c7Diff),
		changedFiles: c7Diff.changed.length + c7Diff.added.length,
	};
	if (!c7Diff.hasChanges) {
		const message = t.progress.noChanges(loopNumber, loops);
		ctx.onStatus?.(message);
		emit(ctx, { type: "stage_progress", message, stageName: "develop", stageStatus: "running", loopNumber });
	}

	// D5 fix: evaluate and learning share one subprocess, which writes FEEDBACK.md, LEARNING.md and BACKLOG.md.
	const EVALUATE_FILES = ["FEEDBACK.md", "LEARNING.md", "BACKLOG.md"];
	const extractSections = (text: string, allowUnclosedFinalSection: boolean): Record<string, string> => {
		const sections = extractMarkedSections(text, EVALUATE_FILES, { allowUnclosedFinalSection });
		if (extractOverallScore(sections["FEEDBACK.md"]) === undefined) {
			throw new WorkflowError("score", `Missing or invalid ${t.artifacts.scores.overall} in FEEDBACK.md`);
		}
		return sections;
	};
	const basePrompt = withPromptContext(ctx, buildEvaluateLearningUserPrompt({ cwd, workspace, loopNumber, requestedLoops: loops, language }));
	let userPrompt = basePrompt;
	let feedback = "";
	let evaluateResult: StageExecutionResult | undefined;

	for (let attempt = 1; !evaluateResult; attempt += 1) {
		try {
			evaluateResult = await runManagedStage(ctx, {
				record: loopEntry.stages.evaluate,
				stageName: "evaluate",
				loopNumber,
				systemPrompt: evaluateLearningSystemPrompt(promptProfile(ctx)),
				userPrompt,
				statusMessage: `${t.progress.evaluate(loopNumber, loops)}${attempt > 1 ? t.progress.attempt(attempt, STAGE_MAX_RETRIES) : ""}`,
				earlySuccessValidator: (text) => doesNotThrow(() => extractSections(text, false)),
				resultValidator: (result) => { extractSections(result.text, attempt > 1); },
				persistResult: async (result) => {
					const sections = extractSections(result.text, attempt > 1);
					feedback = sections["FEEDBACK.md"];
					await writeMarkdownFile(rootFiles.feedback, feedback);
					await writeMarkdownFile(path.join(loopDir, "FEEDBACK.md"), feedback);
					await writeMarkdownFile(rootFiles.learning, sections["LEARNING.md"]);
					await writeMarkdownFile(rootFiles.backlog, sections["BACKLOG.md"]);
					await writeMarkdownFile(path.join(loopDir, "LEARNING.md"), sections["LEARNING.md"]);
					await writeMarkdownFile(path.join(loopDir, "BACKLOG.md"), sections["BACKLOG.md"]);
				},
			});
		} catch (error) {
			const code = errorCode(error);
			if (code !== "sections" && code !== "score") throw error;
			const detail = (error as Error).message;
			const rawPath = path.join(loopDir, `evaluate-raw-attempt-${attempt}.md`);
			await saveRawAttempt(ctx, rawPath, loopEntry.rawAttemptPaths.evaluate, error);
			ctx.onStatus?.(t.progress.evaluateRetry(loopNumber, loops, attempt, STAGE_MAX_RETRIES, detail));
			if (attempt === STAGE_MAX_RETRIES) throw new Error(t.errors.extraction(t.stages.evaluate, attempt, rawPath, detail));
			userPrompt = buildEvaluateRetryPrompt(basePrompt, error as StageValidationError, language);
			markStagePending(loopEntry.stages.evaluate);
			await save(ctx);
		}
	}

	// F-02 fix: sub-scores are persisted for audit; drift from the 60/40 formula is reported but does not gate the loop.
	const scores = extractComponentScores(feedback);
	const score = scores.overall;
	loopEntry.score = score;
	loopEntry.scoreComponents = scores;
	const formulaNote = !scores.complete
		? t.progress.formulaIncomplete
		: isScoreFormulaConsistent(scores, 2)
			? t.progress.formulaOk
			: t.progress.formulaDrift(Math.round(scores.materialResult! * 0.6 + scores.processRigor! * 0.4), scores.overall!);

	// F-03 fix: `learning` mirrors `evaluate` (same subprocess). `synthetic` keeps audits from counting its usage twice,
	// and usage is copied so the two records never share a reference.
	Object.assign(loopEntry.stages.learning, {
		status: "success",
		synthetic: true,
		startedAt: loopEntry.stages.evaluate.startedAt,
		completedAt: loopEntry.stages.evaluate.completedAt,
		exitCode: evaluateResult.exitCode,
		model: evaluateResult.model,
		stopReason: evaluateResult.stopReason,
		usage: { ...evaluateResult.usage },
	} satisfies Partial<StageRecord>);
	emit(ctx, { type: "stage_completed", stageName: "learning", stageStatus: "success", loopNumber, message: t.progress.learningUpdated });

	loopEntry.completedAt = new Date().toISOString();
	manifest.completedLoops = loopNumber;
	await save(ctx);
	emit(ctx, { type: "loop_completed", message: `${t.progress.loopCompleted(loopNumber, loops, score)} • ${formulaNote}`, loopNumber, score });
	return score;
}

/** Produces a whole-document artifact with mandatory headings, retrying with reinforcement when some are missing. */
async function runDocumentStage(ctx: RunContext, options: {
	record: StageRecord;
	stageName: "media" | "report" | "checklist";
	file: string;
	systemPrompt: string;
	userPrompt: string;
	statusMessage: string;
	validate: (text: string) => FinalArtifactValidationResult;
	env?: Record<string, string>;
}): Promise<void> {
	const { record, stageName, file, validate, ...spec } = options;
	const t = messages(ctx.manifest.language);
	const fileName = path.basename(file);
	let userPrompt = options.userPrompt;
	for (let attempt = 1; ; attempt++) {
		try {
			await runManagedStage(ctx, {
				...spec,
				record,
				stageName,
				userPrompt,
				resultValidator: (result) => {
					const { passed, missingHeadings } = validate(result.text);
					if (!passed) throw new WorkflowError("headings", t.errors.headings(fileName, missingHeadings.join(", ")));
				},
				persistResult: (result) => writeMarkdownFile(file, result.text),
			});
			return;
		} catch (error) {
			if (errorCode(error) !== "headings" || attempt === STAGE_MAX_RETRIES) throw error;
			userPrompt = `${options.userPrompt}\n\n${buildMissingHeadingReinforcement((error as Error).message)}`;
			markStagePending(record);
			await save(ctx);
			const message = t.progress.headingsRetry(fileName, attempt + 1, STAGE_MAX_RETRIES);
			ctx.onStatus?.(message);
			emit(ctx, { type: "stage_progress", message, stageName, stageStatus: "pending" });
		}
	}
}

function doesNotThrow(check: () => unknown): boolean {
	try {
		check();
		return true;
	} catch {
		return false;
	}
}

function buildMissingHeadingReinforcement(errorMessage: string): string {
	return [
		"CRITICAL: Your previous response was rejected because it was missing required headings.",
		errorMessage,
		"You MUST include these exact headings (case-insensitive) in your response.",
		"Do NOT skip or rename any heading from the mandatory structure.",
	].join("\n");
}

function buildEvaluateRetryPrompt(basePrompt: string, error: StageValidationError, language: Language): string {
	const { scores, feedbackTitle } = messages(language).artifacts;
	if (!error.markerless) {
		return [
			basePrompt,
			"",
			"CRITICAL: Your previous response was rejected by the workflow parser.",
			error.message,
			"Return FEEDBACK.md, LEARNING.md, and BACKLOG.md using the required markers.",
			"Each BEGIN marker must be a single line, e.g. <<<BEGIN FILE: FEEDBACK.md>>> — never put the filename on the line after <<<BEGIN FILE:",
			"Each END marker must be <<<END FILE: <same bare filename>>>.",
			`Include a plain-text line exactly matching ${scores.overall}: NN/100 (integer 1-100, not wrapped in bold/backticks).`,
		].join("\n");
	}

	return [
		"Your previous evaluate+learning response contained no file markers and was rejected.",
		"Do not explain tool restrictions, protected paths, parser rules, or what you are about to do.",
		"Do not apologize and do not write any prose outside the three marked files.",
		"Use the already provided project context and return ONLY this exact three-file payload shape:",
		"",
		"<<<BEGIN FILE: FEEDBACK.md>>>",
		feedbackTitle,
		`${scores.processRigor}: NN/100`,
		`${scores.materialResult}: NN/100`,
		`${scores.overall}: NN/100`,
		"...full evaluation content...",
		"<<<END FILE: FEEDBACK.md>>>",
		"<<<BEGIN FILE: LEARNING.md>>>",
		"...updated operational learning...",
		"<<<END FILE: LEARNING.md>>>",
		"<<<BEGIN FILE: BACKLOG.md>>>",
		"...updated prioritized backlog...",
		"<<<END FILE: BACKLOG.md>>>",
		"",
		basePrompt,
	].join("\n");
}

const DEFAULT_MEDIA_SUPPORT: MediaSupport = { image: true, pdf: true, audioVideo: false };

/** Copies the attachments, describes them once in MEDIA.md, and points every later prompt to it. */
async function runMediaStage(ctx: RunContext, attachments: Attachment[], support: MediaSupport): Promise<void> {
	const { cwd, workspace, manifest, policy } = ctx;
	const t = messages(manifest.language);
	const progress = (message: string, type: "stage_progress" | "fallback") => {
		ctx.onStatus?.(message);
		emit(ctx, { type, stageName: "media", message });
	};
	const record = manifest.media = createStageRecord(
		"media",
		toProjectRelativePath(cwd, path.join(workspace.logsDir, "media.jsonl")),
		toProjectRelativePath(cwd, path.join(workspace.logsDir, "media.stderr.log")),
	);
	const prepared = await prepareMedia({
		attachments,
		support,
		mediaDir: path.join(workspace.callDir, "media"),
		t,
		onConvert: (name) => progress(t.media.converting(name), "stage_progress"),
	}).catch((error) => {
		markStageFailure(record, error);
		throw error;
	});
	for (const warning of prepared.warnings) progress(warning, "fallback");
	manifest.attachments = prepared.attachments.map((attachment) => ({ ...attachment, path: toProjectRelativePath(cwd, attachment.path) }));
	const hasInline = prepared.inline.length > 0;
	const { fallbackModels } = policy;
	// Another model might ignore audio and video sent inline and make the content up.
	if (hasInline) policy.fallbackModels = [];
	try {
		await runDocumentStage(ctx, {
			record,
			stageName: "media",
			file: path.join(workspace.callDir, "MEDIA.md"),
			systemPrompt: mediaSystemPrompt(promptProfile(ctx)),
			userPrompt: buildMediaUserPrompt({ idea: workspace.rootFiles.idea, readable: prepared.readable, inline: prepared.inline.map(({ name }) => name) }),
			statusMessage: t.progress.media(attachments.length),
			validate: (text) => validateMediaArtifact(text, manifest.language),
			env: hasInline ? { [INLINE_MEDIA_ENV]: JSON.stringify(prepared.inline.map(({ path: file, mimeType }) => ({ path: file, mimeType }))) } : undefined,
		});
	} finally {
		policy.fallbackModels = fallbackModels;
	}
	addMediaContext(ctx);
}

function addMediaContext(ctx: RunContext): void {
	const files = (ctx.manifest.attachments ?? []).map((attachment) => attachment.path);
	ctx.promptContext.push(buildMediaPromptContext(`${ctx.relativeCallDir}/MEDIA.md`, files));
}

/** Stages from `startLoop` to the end, plus the success/failure bookkeeping shared by new and resumed runs. */
async function executeStages(ctx: RunContext, options: { bootstrap: boolean; startLoop: number; initialScore?: number; attachments?: Attachment[]; mediaSupport?: MediaSupport }): Promise<WorkflowRunResult> {
	const { cwd, workspace, manifest, loops, relativeCallDir } = ctx;
	const { language } = manifest;
	const t = messages(language);
	let latestScore = options.initialScore;
	try {
		if (options.attachments?.length) await runMediaStage(ctx, options.attachments, options.mediaSupport ?? DEFAULT_MEDIA_SUPPORT);
		if (options.bootstrap) {
			manifest.initialRandomNumber = generateRandomNumber();
			manifest.directivePolicy = determineDirectivePolicy(manifest.initialRandomNumber);
			await save(ctx);
			await runBootstrapStage(ctx, manifest.initialRandomNumber, manifest.directivePolicy);
		}

		for (let loopNumber = options.startLoop; loopNumber <= loops; loopNumber += 1) {
			latestScore = await runLoop(ctx, loopNumber) ?? latestScore;
		}

		ctx.runtimeControl?.ensureNotStopped();
		const finalPromptOptions = { cwd, workspace, requestedLoops: loops, completedLoops: manifest.completedLoops };
		await runDocumentStage(ctx, {
			record: manifest.report,
			stageName: "report",
			file: workspace.rootFiles.report,
			systemPrompt: reportSystemPrompt(promptProfile(ctx)),
			userPrompt: withPromptContext(ctx, buildReportUserPrompt(finalPromptOptions)),
			statusMessage: t.progress.report,
			validate: (text) => validateReportArtifact(text, language),
		});
		await runDocumentStage(ctx, {
			record: manifest.checklist,
			stageName: "checklist",
			file: workspace.rootFiles.checklist,
			systemPrompt: checklistSystemPrompt(promptProfile(ctx)),
			userPrompt: withPromptContext(ctx, buildChecklistUserPrompt(finalPromptOptions)),
			statusMessage: t.progress.checklist,
			validate: (text) => validateChecklistArtifact(text, language),
		});

		// O4 fix: workflow_completed is emitted only after report and checklist.
		manifest.status = "success";
		manifest.completedAt = new Date().toISOString();
		await save(ctx);
		const message = t.progress.workflowCompleted(relativeCallDir);
		ctx.onStatus?.(message);
		emit(ctx, { type: "workflow_completed", message, score: latestScore });
		return { callDir: workspace.callDir, relativeCallDir, manifest, latestScore };
	} catch (error) {
		manifest.status = "failed";
		manifest.completedAt = new Date().toISOString();
		manifest.lastError = error instanceof Error ? error.message : String(error);
		await save(ctx);
		const message = t.progress.workflowFailed(manifest.lastError);
		ctx.onStatus?.(message);
		emit(ctx, { type: "workflow_failed", message, isError: true });
		throw error;
	}
}

async function copyIfExists(sourcePath: string, targetPath: string): Promise<boolean> {
	return copyTextFileAtomic(sourcePath, targetPath);
}

async function ensureAuxiliaryManifestFiles(cwd: string, manifest: WorkflowManifest): Promise<void> {
	const guardAuditLogPath = path.resolve(cwd, manifest.auxiliaryFiles.guardAuditLog);
	// S-01 fix: the guard audit log records every blocked attempt by the subprocess to
	// access paths outside the protected roots (e.g. /etc/passwd, ~/.ssh). On multi-user
	// hosts, this file must NOT be world-readable. 0o600 is the standard 'user-only' mode.
	await atomicWriteTextFile(guardAuditLogPath, "", { mode: 0o600 });
}

async function seedResumedWorkspace(options: {
	cwd: string;
	workspace: CallWorkspace;
	manifest: WorkflowManifest;
	analysis: ResumeSourceAnalysis;
	workaroundInstructions: string;
	finalLoopCount: number;
}): Promise<string> {
	const { cwd, workspace, manifest, analysis, workaroundInstructions, finalLoopCount } = options;
	const sourceCallDir = analysis.sourceCallDir;
	const resumeContextPath = path.join(workspace.callDir, "RESUME_CONTEXT.md");
	await writeMarkdownFile(resumeContextPath, buildResumeContextDocument(analysis, workaroundInstructions, finalLoopCount, manifest.language));
	const relativeResumeContextPath = toProjectRelativePath(cwd, resumeContextPath);
	manifest.auxiliaryFiles.resumeContext = relativeResumeContextPath;

	const sourceIdeaPath = path.join(sourceCallDir, "IDEA.md");
	await copyIfExists(sourceIdeaPath, workspace.rootFiles.idea);

	const { media } = analysis.sourceManifest;
	if (media && isSuccessfulOrCarriedForwardStage(media.status)) {
		await fs.cp(path.join(sourceCallDir, "media"), path.join(workspace.callDir, "media"), { recursive: true });
		await copyIfExists(path.join(sourceCallDir, "MEDIA.md"), path.join(workspace.callDir, "MEDIA.md"));
		manifest.attachments = analysis.sourceManifest.attachments?.map((attachment) => ({
			...attachment,
			path: toProjectRelativePath(cwd, path.join(workspace.callDir, "media", path.basename(attachment.path))),
		}));
		manifest.media = createStageRecord("media", media.logPath, media.stderrPath);
		markStageCarriedForward(manifest.media, {
			sourceCallDir: analysis.sourceRelativeCallDir,
			sourceCallId: analysis.sourceManifest.callId,
			sourceStageName: "media",
			sourceStatus: media.status,
			sourceLogPath: media.logPath,
			sourceStderrPath: media.stderrPath,
			sourceStartedAt: media.startedAt,
		});
	}

	const carriedForwardLoopNumbers: number[] = [];
	manifest.resume = {
		sourceCallDir: analysis.sourceRelativeCallDir,
		sourceCallId: analysis.sourceManifest.callId,
		sourceStatus: analysis.sourceManifest.status,
		sourceRequestedLoops: analysis.sourceManifest.requestedLoops,
		lastConsistentLoop: analysis.lastConsistentLoop,
		resumeFailureCategory: analysis.failureCategory,
		workaroundInstructions,
		resumeContextPath: relativeResumeContextPath,
		carriedForwardLoopNumbers,
	};
	manifest.initialRandomNumber = analysis.sourceManifest.initialRandomNumber;
	manifest.directivePolicy = analysis.sourceManifest.directivePolicy;

	if (!analysis.canSkipBootstrap) {
		return relativeResumeContextPath;
	}

	await copyIfExists(path.join(sourceCallDir, "DIRECTIVE.md"), workspace.rootFiles.directive);
	await copyIfExists(path.join(sourceCallDir, "CRITERIA.md"), workspace.rootFiles.criteria);
	await copyIfExists(path.join(sourceCallDir, "DIAGNOSIS.md"), workspace.rootFiles.diagnosis);
	await copyIfExists(path.join(sourceCallDir, "METRICS.md"), workspace.rootFiles.metrics);

	if (analysis.lastConsistentLoop > 0) {
		const sourceLoopDir = path.join(sourceCallDir, "loops");
		for (let loopNumber = 1; loopNumber <= analysis.lastConsistentLoop; loopNumber += 1) {
			const loopDir = await ensureLoopDirectory(workspace, loopNumber);
			const sourceEntry = analysis.sourceManifest.loops.find((loop) => loop.loopNumber === loopNumber);
			if (!sourceEntry) break;
			await copyIfExists(path.join(sourceLoopDir, getLoopDirectoryName(loopNumber), "RESPONSE.md"), path.join(loopDir, "RESPONSE.md"));
			await copyIfExists(path.join(sourceLoopDir, getLoopDirectoryName(loopNumber), "FEEDBACK.md"), path.join(loopDir, "FEEDBACK.md"));
			await copyIfExists(path.join(sourceLoopDir, getLoopDirectoryName(loopNumber), "LEARNING.md"), path.join(loopDir, "LEARNING.md"));
			await copyIfExists(path.join(sourceLoopDir, getLoopDirectoryName(loopNumber), "BACKLOG.md"), path.join(loopDir, "BACKLOG.md"));

			manifest.loops.push(createCarriedForwardLoopEntry({
				cwd,
				loopNumber,
				randomNumber: sourceEntry.randomNumber,
				loopDir,
				logsDir: workspace.logsDir,
				source: {
					sourceCallDir: analysis.sourceRelativeCallDir,
					sourceCallId: analysis.sourceManifest.callId,
					sourceLoopNumber: loopNumber,
				},
				sourceStages: sourceEntry.stages,
				score: sourceEntry.score,
				c7Snapshot: sourceEntry.c7Snapshot,
			}));
			carriedForwardLoopNumbers.push(loopNumber);
		}

		const lastLoopDir = path.join(sourceCallDir, "loops", getLoopDirectoryName(analysis.lastConsistentLoop));
		await copyIfExists(path.join(lastLoopDir, "RESPONSE.md"), workspace.rootFiles.response);
		await copyIfExists(path.join(lastLoopDir, "FEEDBACK.md"), workspace.rootFiles.feedback);
		await copyIfExists(path.join(lastLoopDir, "LEARNING.md"), workspace.rootFiles.learning);
		await copyIfExists(path.join(lastLoopDir, "BACKLOG.md"), workspace.rootFiles.backlog);
		manifest.completedLoops = analysis.lastConsistentLoop;
	} else {
		await copyIfExists(path.join(sourceCallDir, "LEARNING.md"), workspace.rootFiles.learning);
		await copyIfExists(path.join(sourceCallDir, "BACKLOG.md"), workspace.rootFiles.backlog);
		manifest.completedLoops = 0;
	}

	markStageCarriedForward(manifest.bootstrap, {
		sourceCallDir: analysis.sourceRelativeCallDir,
		sourceCallId: analysis.sourceManifest.callId,
		sourceStageName: "bootstrap",
		sourceStatus: analysis.sourceManifest.bootstrap.status,
		sourceLogPath: analysis.sourceManifest.bootstrap.logPath,
		sourceStderrPath: analysis.sourceManifest.bootstrap.stderrPath,
		sourceStartedAt: analysis.sourceManifest.bootstrap.startedAt,
		sourceCompletedAt: analysis.sourceManifest.bootstrap.completedAt,
		sourceModel: analysis.sourceManifest.bootstrap.model,
		sourceStopReason: analysis.sourceManifest.bootstrap.stopReason,
		sourceErrorMessage: analysis.sourceManifest.bootstrap.errorMessage,
	});
	return relativeResumeContextPath;
}

async function createRunContext(input: WorkflowInputBase, loops: number, language: Language, assumptions: string[]): Promise<RunContext> {
	const { cwd, modelPattern, thinkingLevel, onStatus, onEvent, runtimeControl, invocation } = input;
	const { callNumber, workspace } = await allocateCallWorkspace(cwd);
	const manifest = createInitialManifest({ cwd, workspace, callNumber, requestedLoops: loops, model: modelPattern, thinkingLevel, assumptions, language });
	await ensureAuxiliaryManifestFiles(cwd, manifest);
	return {
		cwd,
		workspace,
		manifest,
		relativeCallDir: toProjectRelativePath(cwd, workspace.callDir),
		loops,
		policy: createModelPolicy({
			backend: (invocation?.backend ?? piBackend).name,
			model: modelPattern,
			thinkingLevel,
			loadExtensions: input.loadExtensions,
			fallbackModels: input.fallbackModels,
			retryDelaysMs: input.retryDelaysMs,
		}),
		promptContext: [],
		onStatus,
		onEvent,
		runtimeControl,
		invocation,
	};
}

export async function runIdeaRefinementResumeWorkflow(input: WorkflowResumeInput): Promise<WorkflowResumeResult> {
	const { cwd, sourceCallSpecifier, finalLoopCount, workaroundInstructions, runtimeControl } = input;
	runtimeControl?.ensureNotStopped();
	const analysis = await analyzeFailedRunForResume(cwd, sourceCallSpecifier, runtimeControl?.language);
	const { language } = analysis.sourceManifest;
	const t = messages(language);
	assertValidLoopCount(finalLoopCount, "finalLoops", language);
	if (finalLoopCount < analysis.lastConsistentLoop) {
		throw new Error(t.errors.finalBelowConsistent(finalLoopCount, analysis.lastConsistentLoop));
	}
	// The source copies are the attachments again when their description never finished.
	const attachments = isSuccessfulOrCarriedForwardStage(analysis.sourceManifest.media?.status)
		? []
		: (analysis.sourceManifest.attachments ?? []).map((attachment) => ({ ...attachment, path: path.join(analysis.sourceCallDir, "media", path.basename(attachment.path)) }));
	await assertMediaSupported(attachments, input.mediaSupport ?? DEFAULT_MEDIA_SUPPORT, t);
	const ctx = await createRunContext(input, finalLoopCount, language, [
		...WORKFLOW_ASSUMPTIONS,
		`Resume flow seeded from ${analysis.sourceRelativeCallDir}.`,
		`Resume failure category: ${analysis.failureCategory}.`,
	]);
	const resumeContextPath = await seedResumedWorkspace({ cwd, workspace: ctx.workspace, manifest: ctx.manifest, analysis, workaroundInstructions, finalLoopCount });
	ctx.promptContext.push(buildResumePromptContext(analysis, workaroundInstructions, finalLoopCount, resumeContextPath));
	if (ctx.manifest.media) addMediaContext(ctx);
	await save(ctx);
	emit(ctx, {
		type: "workflow_started",
		hasMedia: attachments.length > 0,
		message: t.progress.resumeStarted(ctx.relativeCallDir, analysis.sourceRelativeCallDir),
		carriedForward: [...(ctx.manifest.media ? ["media" as const] : []), ...(analysis.canSkipBootstrap ? ["bootstrap" as const] : [])],
		score: analysis.lastConsistentScore,
	});
	const result = await executeStages(ctx, {
		bootstrap: !analysis.canSkipBootstrap,
		startLoop: analysis.recommendedStartLoop,
		initialScore: analysis.lastConsistentScore,
		attachments,
		mediaSupport: input.mediaSupport,
	});
	return { ...result, resumeAnalysis: analysis };
}

export async function runIdeaRefinementWorkflow(input: WorkflowRunInput): Promise<WorkflowRunResult> {
	const { idea, loops, language = DEFAULT_LANGUAGE, attachments = [], mediaSupport, runtimeControl } = input;
	const t = messages(language);
	assertValidLoopCount(loops, "requestedLoops", language);
	runtimeControl?.ensureNotStopped();
	await assertMediaSupported(attachments, mediaSupport ?? DEFAULT_MEDIA_SUPPORT, t);
	const ctx = await createRunContext(input, loops, language, WORKFLOW_ASSUMPTIONS);
	const attachmentList = attachments.length > 0 ? ["", `## ${t.artifacts.attachedFiles}`, ...attachments.map(({ name }) => `- ${name}`)] : [];
	await writeMarkdownFile(ctx.workspace.rootFiles.idea, [idea, ...attachmentList].join("\n"));
	await save(ctx);
	emit(ctx, { type: "workflow_started", hasMedia: attachments.length > 0, message: t.progress.workflowStarted(ctx.relativeCallDir) });
	return executeStages(ctx, { bootstrap: true, startLoop: 1, attachments, mediaSupport });
}
