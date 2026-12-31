import type { Language } from "./i18n.ts";

export type MediaKind = "image" | "pdf" | "text" | "audio" | "video";

export interface Attachment {
	path: string;
	name: string;
	kind: MediaKind;
	mimeType: string;
}

export const IDEA_REFINEMENT_DIR_NAME = "idea_refinement";
export const CALL_DIR_PREFIX = "artifacts_call_";
export const LOOP_DIR_PREFIX = "loop_";
export const CURRENT_WORKFLOW_MANIFEST_SCHEMA_VERSION = 2;

export const ARTIFACT_FILE_NAMES = {
	idea: "IDEA.md",
	directive: "DIRECTIVE.md",
	learning: "LEARNING.md",
	criteria: "CRITERIA.md",
	diagnosis: "DIAGNOSIS.md",
	metrics: "METRICS.md",
	backlog: "BACKLOG.md",
	response: "RESPONSE.md",
	feedback: "FEEDBACK.md",
	manifest: "run.json",
	report: "REPORT.md",
	checklist: "CHECKLIST.md",
} as const;

export type StageName = "media" | "bootstrap" | "develop" | "evaluate" | "learning" | "report" | "checklist";
export type WorkflowStatus = "running" | "success" | "failed";
export type StageStatus = "pending" | "running" | "success" | "failed" | "carried_forward";
export type DirectivePolicy = "OPTIMIZATION" | "CREATIVITY/EXPLORATION";
export type ResumeFailureCategory = "bootstrap_failed" | "loop_develop_failed" | "loop_evaluate_failed" | "report_failed" | "checklist_failed" | "unknown_failed";

export interface StageUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	turns: number;
	contextTokens: number;
}

export interface StageExecutionResult {
	text: string;
	exitCode: number;
	stderr: string;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	usage: StageUsage;
}

export type UserPromptTransport = "argv" | "stdin";

export interface StageRequest {
	tempPromptPath: string;
	userPrompt: string;
	model?: string;
	thinkingLevel?: string;
	userPromptTransport?: UserPromptTransport;
	language?: Language;
	/** Pi only: keep the user extensions, for providers registered by one of them. */
	loadExtensions?: boolean;
}

/** Strategy: everything the stage runner needs to know about one agent CLI. */
export interface StageBackend {
	name: "pi" | "claude";
	/** Tool payload rules inserted in every system prompt. */
	toolContract: string;
	buildArgs(request: StageRequest): string[];
	resolveInvocation(args: string[]): { command: string; args: string[] };
	keepLogLine(line: string): boolean;
	/** One translator per stage: it may keep state. Output uses Pi's JSON event vocabulary. */
	createTranslator(): (event: Record<string, unknown>) => Record<string, unknown>[];
}

export interface StageInvocation {
	command?: string;
	args?: string[];
	backend?: StageBackend;
}

export type PiStageStreamEvent =
	| { type: "thinking_start" }
	| { type: "thinking_delta"; delta: string }
	| { type: "thinking_end" }
	| { type: "toolcall_start" }
	| { type: "toolcall_end"; toolName?: string }
	| { type: "text_start" }
	| { type: "text_end" }
	| { type: "tool_execution_start"; toolName: string; args?: unknown }
	| { type: "tool_execution_end"; toolName: string; isError: boolean }
	| { type: "message_end"; text?: string; model?: string; stopReason?: string; errorMessage?: string };

export type WorkflowProgressEventType =
	| "workflow_started"
	| "stage_started"
	| "stage_progress"
	| "thinking"
	| "tool_start"
	| "tool_end"
	| "stage_completed"
	| "stage_failed"
	| "fallback"
	| "loop_completed"
	| "workflow_completed"
	| "workflow_failed";

export interface WorkflowProgressEvent {
	type: WorkflowProgressEventType;
	relativeCallDir: string;
	requestedLoops: number;
	completedLoops: number;
	message: string;
	stageName?: StageName;
	stageStatus?: StageStatus;
	loopNumber?: number;
	toolName?: string;
	toolTarget?: string;
	/** On workflow_started: stages inherited from the resumed run. */
	carriedForward?: StageName[];
	/** On workflow_started: the idea has attachments, so the run has a media stage. */
	hasMedia?: boolean;
	thinkingDelta?: string;
	score?: number;
	isError?: boolean;
}

export interface CarriedForwardStageMetadata {
	sourceCallDir: string;
	sourceCallId: string;
	sourceLoopNumber?: number;
	sourceStageName: StageName;
	sourceStatus: StageStatus;
	sourceLogPath?: string;
	sourceStderrPath?: string;
	sourceStartedAt?: string;
	sourceCompletedAt?: string;
	sourceModel?: string;
	sourceStopReason?: string;
	sourceErrorMessage?: string;
}

export interface StageRecord {
	name: StageName;
	status: StageStatus;
	startedAt?: string;
	completedAt?: string;
	logPath: string;
	stderrPath: string;
	exitCode?: number;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	usage?: StageUsage;
	carriedForwardFrom?: CarriedForwardStageMetadata;
	/**
	 * F-03 fix: marks a stage as a synthetic alias populated from another stage's result
	 * (e.g. 'stages.learning' is a synthetic mirror of 'stages.evaluate' because they
	 * are produced by the same subprocess call). Audit tools that aggregate per-stage
	 * token usage MUST skip stages with `synthetic: true` to avoid double-counting.
	 */
	synthetic?: boolean;
}

export interface C7Snapshot {
	hasChanges: boolean;
	diffSummary: string;
	changedFiles: number;
}

export interface LoopRawAttemptPaths {
	develop: string[];
	evaluate: string[];
	learning: string[];
}

export interface LoopCarriedForwardMetadata {
	sourceCallDir: string;
	sourceCallId: string;
	sourceLoopNumber: number;
}

export interface LoopManifestEntry {
	loopNumber: number;
	randomNumber: number;
	startedAt?: string;
	completedAt?: string;
	carriedForwardAt?: string;
	carriedForwardFrom?: LoopCarriedForwardMetadata;
	/** True when this loop row was imported from a prior failed run instead of freshly executed in this call. */
	carriedForward: boolean;
	/** When carried forward, identifies the source run (typically the source manifest `callId`). */
	seededFromRun?: string;
	/** When carried forward, identifies the source loop number within the seeded run. */
	seededFromLoop?: number;
	score?: number;
	/**
	 * F-02 fix: the three sub-scores required by the 60/40 formula contract.
	 * `complete: true` only when all three sub-scores are present.
	 */
	scoreComponents?: {
		processRigor?: number;
		materialResult?: number;
		overall?: number;
		complete: boolean;
	};
	c7Snapshot?: C7Snapshot;
	responsePath: string;
	feedbackPath: string;
	learningPath: string;
	backlogPath: string;
	rawAttemptPaths: LoopRawAttemptPaths;
	stages: {
		develop: StageRecord;
		evaluate: StageRecord;
		learning: StageRecord;
	};
}

export interface ResumeMetadata {
	sourceCallDir: string;
	sourceCallId: string;
	sourceStatus: WorkflowStatus;
	sourceRequestedLoops: number;
	lastConsistentLoop: number;
	resumeFailureCategory: ResumeFailureCategory;
	workaroundInstructions: string;
	resumeContextPath: string;
	carriedForwardLoopNumbers: number[];
}

export interface ResumeSourceAnalysis {
	sourceCallDir: string;
	sourceRelativeCallDir: string;
	sourceManifestPath: string;
	sourceManifest: WorkflowManifest;
	failureCategory: ResumeFailureCategory;
	lastConsistentLoop: number;
	lastConsistentScore?: number;
	bootstrapConsistent: boolean;
	failedLoopNumber?: number;
	recommendedStartLoop: number;
	canSkipBootstrap: boolean;
	failureReason?: string;
	missingArtifacts: string[];
}

export interface WorkflowAuxiliaryFiles {
	guardAuditLog: string;
	resumeContext?: string;
	responseValidatorOutput?: string;
	lastValidatorCheckScore?: number;
}

export interface WorkflowRawAttemptPaths {
	bootstrap: string[];
	report: string[];
	checklist: string[];
}

export interface FallbackRecord {
	from: string;
	to: string;
	reason: string;
}

export interface WorkflowManifest {
	schemaVersion: number;
	status: WorkflowStatus;
	cwd: string;
	callNumber: number;
	callId: string;
	callDir: string;
	startedAt: string;
	completedAt?: string;
	requestedLoops: number;
	completedLoops: number;
	model?: string;
	thinkingLevel?: string;
	initialRandomNumber?: number;
	directivePolicy?: DirectivePolicy;
	resume?: ResumeMetadata;
	files: {
		idea: string;
		directive: string;
		learning: string;
		criteria: string;
		diagnosis: string;
		metrics: string;
		backlog: string;
		response: string;
		feedback: string;
		report: string;
		checklist: string;
	};
	auxiliaryFiles: WorkflowAuxiliaryFiles;
	rawAttemptPaths: WorkflowRawAttemptPaths;
	/** Present only when the idea has attachments. */
	media?: StageRecord;
	/** Copies of the user's files; `path` is relative to the project. */
	attachments?: Attachment[];
	bootstrap: StageRecord;
	report: StageRecord;
	checklist: StageRecord;
	loops: LoopManifestEntry[];
	assumptions: string[];
	/** Language of the generated artifacts. Manifests written before 1.13 have none and mean en-US. */
	language: Language;
	/** Permanent model/reasoning adjustments made after provider errors. */
	fallbacks?: FallbackRecord[];
	/** Sum of the cost reported by every agent process, including discarded attempts. */
	totalCostUsd?: number;
	lastError?: string;
}
