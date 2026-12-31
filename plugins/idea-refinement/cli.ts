/** Claude Code adapter: the skills call this file. Ideas and instructions arrive as files, never as shell text. */
import * as fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { claudeBackend } from "./lib/claude-backend.ts";
import { parseConfig } from "./lib/config.ts";
import { messages, parseLanguage, suggestLanguage, type Language } from "./lib/i18n.ts";
import { findAttachments } from "./lib/media.ts";
import { markStageFailure, readManifest, saveManifest } from "./lib/manifest.ts";
import { posixJobControlSupported, shouldUseUnicode } from "./lib/platform-support.ts";
import { computeProgress, formatDuration, renderProgress } from "./lib/progress-view.ts";
import { runSession, type RunPresenter, type RunSessionHooks } from "./lib/run-session.ts";
import { isStale, isUnfinished, parseRunStatus, RUN_STATUS_PATH, RUN_STATUS_SCHEMA, stateAt, type RunStatus } from "./lib/run-status.ts";
import type { StageInvocation } from "./lib/types.ts";
import type { IdeaRefinementMonitorState } from "./lib/ui-monitor.ts";
import { parsePositiveInteger } from "./lib/validation.ts";
import { runResponseValidatorCheck } from "./lib/validator-check.ts";
import { LOOP_COUNT_SOFT_CONFIRM_THRESHOLD, stageCount } from "./lib/workflow-limits.ts";
import { WorkflowRuntimeControl } from "./lib/workflow-runtime-control.ts";
import { analyzeFailedRunForResume, formatResumeAnalysis, runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow, type WorkflowRunResult } from "./lib/workflow.ts";

const STATUS_WRITE_MS = 1_000;
const STATUS_WIDTH = 100;
/** The skills write the idea and the instructions here; both end up in the run folder, so the drafts are removed. */
const INPUT_DIR = "docs/idea_refinement/.input";

const OPTIONS = {
	"cwd": { type: "string" },
	"idea-file": { type: "string" },
	"instructions-file": { type: "string" },
	"loops": { type: "string" },
	"lang": { type: "string" },
	"model": { type: "string" },
	"effort": { type: "string" },
	"fallback-models": { type: "string" },
	"confirm-large": { type: "boolean" },
	"ignore-missing": { type: "boolean" },
} as const;

export interface CliDeps {
	print: (line: string) => void;
	/** Tests replace the agent CLI. */
	invocation?: StageInvocation;
}

function readStatus(cwd: string): RunStatus | undefined {
	try {
		return parseRunStatus(fs.readFileSync(path.join(cwd, RUN_STATUS_PATH), "utf8"));
	} catch {
		return undefined;
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function isActive(status: RunStatus): boolean {
	return isUnfinished(status) && !isStale(status, Date.now()) && isAlive(status.pid);
}

/** Leaving Claude Code kills background tasks. Such a run becomes `failed`, so it can be resumed. */
async function closeInterruptedRun(cwd: string, status: RunStatus | undefined, message: string): Promise<void> {
	if (!status || !isUnfinished(status) || isActive(status) || !status.state.relativeCallDir) return;
	const manifestPath = path.join(cwd, status.state.relativeCallDir, "run.json");
	if (!fs.existsSync(manifestPath)) return;
	const manifest = await readManifest(manifestPath);
	if (manifest.status !== "running") return;
	const records = [manifest.media, manifest.bootstrap, manifest.report, manifest.checklist, ...manifest.loops.flatMap((loop) => Object.values(loop.stages))];
	for (const record of records) if (record?.status === "running") markStageFailure(record, new Error(message));
	Object.assign(manifest, { status: "failed", completedAt: new Date().toISOString(), lastError: message });
	await saveManifest(manifestPath, manifest);
}

function writeStatus(cwd: string, language: Language, state: IdeaRefinementMonitorState): void {
	const filePath = path.join(cwd, RUN_STATUS_PATH);
	const status: RunStatus = { schemaVersion: RUN_STATUS_SCHEMA, pid: process.pid, updatedAt: Date.now(), language, state };
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(`${filePath}.tmp`, JSON.stringify(status), { mode: 0o600 });
	fs.renameSync(`${filePath}.tmp`, filePath);
}

/** One line per event in the background task output, plus runner.json for the panel. */
function createCliPresenter(cwd: string, language: Language, print: CliDeps["print"]): RunPresenter {
	let latest: IdeaRefinementMonitorState | undefined;
	let lastWrite = 0;
	const write = () => {
		if (!latest) return;
		lastWrite = Date.now();
		try {
			writeStatus(cwd, language, latest);
		} catch (error) {
			// The panel is optional; the run is not.
			console.error("[idea-refinement] Failed to write runner.json:", error);
		}
	};
	return {
		render(state) {
			latest = state;
			if (Date.now() - lastWrite >= STATUS_WRITE_MS) write();
		},
		notify(message) {
			print(latest ? `[${formatDuration(latest.elapsedMs ?? 0)} ${computeProgress(latest).percent}%] ${message}` : message);
			write();
		},
		close: write,
	};
}

function readInput(cwd: string, file: string, emptyMessage: (file: string) => string): string {
	const text = fs.readFileSync(path.resolve(cwd, file), "utf8").trim();
	if (!text) throw new Error(emptyMessage(file));
	return text;
}

/** Runs the workflow in this process, obeying the signals sent by `pause`, `stop` and Claude Code. */
async function execute(options: {
	cwd: string;
	language: Language;
	loops: number;
	print: CliDeps["print"];
	run: (hooks: RunSessionHooks) => Promise<WorkflowRunResult>;
}): Promise<number> {
	const { cwd, language, loops, print } = options;
	const t = messages(language);
	const runtimeControl = new WorkflowRuntimeControl();
	runtimeControl.language = language;
	const presenter = createCliPresenter(cwd, language, print);
	const stop = () => { runtimeControl.requestStop(); };
	const pause = () => { presenter.notify(runtimeControl.togglePause().message, "info"); };
	const stopSignals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
	for (const signal of stopSignals) process.on(signal, stop);
	if (posixJobControlSupported()) process.on("SIGUSR2", pause);
	try {
		const result = await runSession({
			cwd,
			language,
			requestedLoops: loops,
			presenter,
			runtimeControl,
			validatorCheck: runResponseValidatorCheck,
			startMessage: t.cli.started(process.pid),
			execute: async (hooks) => {
				const value = await options.run(hooks);
				fs.rmSync(path.join(cwd, INPUT_DIR), { recursive: true, force: true });
				return value;
			},
		});
		if (result) {
			print([t.cli.read, ...["REPORT.md", "CHECKLIST.md"].map((file) => path.join(result.callDir, file))].join("\n"));
			return 0;
		}
		const call = readStatus(cwd)?.state.relativeCallDir?.match(/\d+$/)?.[0];
		if (call) print(t.cli.resumeHint(call));
		return 1;
	} finally {
		for (const signal of stopSignals) process.off(signal, stop);
		process.off("SIGUSR2", pause);
	}
}

export async function main(argv: string[], deps: CliDeps): Promise<number> {
	const { print } = deps;
	let t = messages(suggestLanguage());
	try {
		const { values, positionals: [command, target] } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
		const cwd = path.resolve(values.cwd ?? process.cwd());
		const status = readStatus(cwd);
		const chosen = parseLanguage(values.lang);
		t = messages(chosen ?? status?.language ?? suggestLanguage());
		const required = (name: "idea-file" | "instructions-file" | "loops" | "lang"): string => {
			const value = values[name];
			if (!value) throw new Error(t.cli.needsOption(name));
			return value;
		};
		const loopCount = (): number => {
			const loops = parsePositiveInteger(required("loops"));
			if (loops === undefined) throw new Error(t.cli.badOption("loops", values.loops!));
			if (loops > LOOP_COUNT_SOFT_CONFIRM_THRESHOLD && !values["confirm-large"]) throw new Error(t.cli.confirmLarge(loops, stageCount(loops)));
			return loops;
		};
		const common = {
			cwd,
			modelPattern: values.model || undefined,
			thinkingLevel: values.effort || undefined,
			fallbackModels: parseConfig({ fallbackModels: values["fallback-models"] }).fallbackModels,
			invocation: deps.invocation ?? { backend: claudeBackend },
		};
		// shortcut: two starts within the same second both pass this check, use a lock file if that ever happens.
		const ensureFree = async () => {
			if (status && isActive(status)) throw new Error(t.host.alreadyRunning);
			await closeInterruptedRun(cwd, status, t.cli.interrupted);
		};

		switch (command) {
			case "run": {
				const language = parseLanguage(required("lang"));
				if (!language) throw new Error(t.cli.badOption("lang", values.lang!));
				const loops = loopCount();
				const idea = readInput(cwd, required("idea-file"), t.cli.emptyFile);
				const { attachments, missing } = await findAttachments(idea, cwd, t);
				if (missing.length > 0 && !values["ignore-missing"]) {
					throw new Error([...missing.map(t.media.missing), t.cli.ignoreMissing].join("\n"));
				}
				await ensureFree();
				return await execute({ cwd, language, loops, print, run: (hooks) => runIdeaRefinementWorkflow({ ...common, idea, loops, language, attachments, ...hooks }) });
			}
			case "analyze": {
				await ensureFree();
				const analysis = await analyzeFailedRunForResume(cwd, target ?? "", chosen);
				const { language } = analysis.sourceManifest;
				print([`language: ${language}`, ...formatResumeAnalysis(analysis, chosen ?? language)].join("\n"));
				return 0;
			}
			case "resume": {
				const finalLoopCount = loopCount();
				const workaroundInstructions = readInput(cwd, required("instructions-file"), t.cli.emptyFile);
				await ensureFree();
				const { language } = (await analyzeFailedRunForResume(cwd, target ?? "", chosen)).sourceManifest;
				return await execute({
					cwd, language, loops: finalLoopCount, print,
					run: (hooks) => runIdeaRefinementResumeWorkflow({ ...common, sourceCallSpecifier: target, finalLoopCount, workaroundInstructions, ...hooks }),
				});
			}
			case "status": {
				if (!status) throw new Error(t.cli.noRun);
				const lines = renderProgress(stateAt(status, Date.now()), {
					language: chosen ?? status.language,
					width: STATUS_WIDTH,
					tick: Math.floor(Date.now() / 33),
					unicode: shouldUseUnicode(),
					interrupted: isUnfinished(status) && !isActive(status),
				});
				print(lines.map((line) => line.map(([text]) => text).join("").trimEnd()).join("\n"));
				return 0;
			}
			case "pause":
			case "stop": {
				if (!status || !isActive(status)) throw new Error(t.cli.notRunning);
				if (command === "pause" && !posixJobControlSupported()) throw new Error(t.cli.pauseUnsupported);
				process.kill(status.pid, command === "pause" ? "SIGUSR2" : "SIGTERM");
				print(t.cli.signalSent[command]);
				return 0;
			}
			default:
				throw new Error(t.cli.usage);
		}
	} catch (error) {
		print(error instanceof Error ? error.message : String(error));
		return 1;
	}
}

if (import.meta.filename === fs.realpathSync(process.argv[1] ?? "")) {
	process.exitCode = await main(process.argv.slice(2), { print: (line) => console.log(line) });
}
