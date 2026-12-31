import { run as runIoTests } from "./lib/io.test.ts";
import { run as runMarkerParserTests } from "./lib/marker-parser.test.ts";
import { run as runPathUtilsTests } from "./lib/path-utils.test.ts";
import { run as runPathGuardsTests } from "./lib/path-guards.test.ts";
import { run as runManifestTests } from "./lib/manifest.test.ts";
import { run as runPostHocCheckTests } from "./lib/post-hoc-check.test.ts";
import { run as runValidationTests } from "./lib/validation.test.ts";
import { run as runResponseValidatorTests } from "./lib/response-validator.test.ts";
import { run as runFinalArtifactValidatorTests } from "./lib/final-artifact-validator.test.ts";
import { run as runWorkflowLimitsTests } from "./lib/workflow-limits.test.ts";
import { run as runValidatorCheckTests } from "./lib/validator-check.test.ts";
import { run as runUiMonitorTests } from "./lib/ui-monitor.test.ts";
import { run as runRunnerTests } from "./lib/runner.test.ts";
import { run as runNumberGeneratorTests } from "./lib/number-generator.test.ts";
import { run as runPromptsTests } from "./lib/prompts.test.ts";
import { run as runArtifactGuardTests } from "./lib/artifact-guard.test.ts";
import { run as runIndexTests } from "./lib/index.test.ts";
import { run as runArtifactGuardCorruptedTests } from "./lib/artifact-guard-corrupted.test.ts";
import { run as runTerminalStateCacheTests } from "./lib/terminal-state-cache.test.ts";
import { run as runValidatorCheckConcurrencyTests } from "./lib/validator-check-concurrency.test.ts";
import { run as runTempDirPermissionsTests } from "./lib/temp-dir-permissions.test.ts";
import { run as runWorkflowTests } from "./lib/workflow.test.ts";
import { run as runWorkflowRuntimeControlTests } from "./lib/workflow-runtime-control.test.ts";
import { run as runRunSessionTests } from "./lib/run-session.test.ts";
import { run as runRunLockTests } from "./lib/run-lock.test.ts";
import { run as runClaudeBackendTests } from "./lib/claude-backend.test.ts";
import { run as runCliTests } from "./lib/cli.test.ts";
import { run as runConfigTests } from "./lib/config.test.ts";
import { run as runFallbackTests } from "./lib/fallback.test.ts";
import { run as runI18nTests } from "./lib/i18n.test.ts";
import { run as runMediaTests } from "./lib/media.test.ts";
import { run as runProgressViewTests } from "./lib/progress-view.test.ts";

// Results must not depend on the locale of the machine that runs the tests.
process.env.IDEA_REFINEMENT_LANGUAGE = "en-US";

async function run(): Promise<void> {
	const suites = [
		{ name: "io", run: runIoTests },
		{ name: "marker-parser", run: runMarkerParserTests },
		{ name: "path-utils", run: runPathUtilsTests },
		{ name: "path-guards", run: runPathGuardsTests },
		{ name: "manifest", run: runManifestTests },
		{ name: "post-hoc-check", run: runPostHocCheckTests },
		{ name: "validation", run: runValidationTests },
		{ name: "response-validator", run: runResponseValidatorTests },
		{ name: "final-artifact-validator", run: runFinalArtifactValidatorTests },
		{ name: "workflow-limits", run: runWorkflowLimitsTests },
		{ name: "validator-check", run: runValidatorCheckTests },
		{ name: "ui-monitor", run: runUiMonitorTests },
		{ name: "runner", run: runRunnerTests },
		{ name: "number-generator", run: runNumberGeneratorTests },
		{ name: "prompts", run: runPromptsTests },
		{ name: "artifact-guard", run: runArtifactGuardTests },
		{ name: "index", run: runIndexTests },
		{ name: "artifact-guard-corrupted", run: runArtifactGuardCorruptedTests },
		{ name: "terminal-state-cache", run: runTerminalStateCacheTests },
		{ name: "validator-check-concurrency", run: runValidatorCheckConcurrencyTests },
		{ name: "temp-dir-permissions", run: runTempDirPermissionsTests },
		{ name: "workflow", run: runWorkflowTests },
		{ name: "workflow-runtime-control", run: runWorkflowRuntimeControlTests },
		{ name: "run-session", run: runRunSessionTests },
		{ name: "run-lock", run: runRunLockTests },
		{ name: "claude-backend", run: runClaudeBackendTests },
		{ name: "cli", run: runCliTests },
		{ name: "config", run: runConfigTests },
		{ name: "fallback", run: runFallbackTests },
		{ name: "i18n", run: runI18nTests },
		{ name: "media", run: runMediaTests },
		{ name: "progress-view", run: runProgressViewTests },
	];

	const only = process.argv.slice(2);
	const selected = only.length > 0 ? suites.filter((suite) => only.includes(suite.name)) : suites;
	let passed = 0;
	let failed = 0;

	for (const suite of selected) {
		const startedAt = Date.now();
		try {
			await suite.run();
			console.log(`[${suite.name}] ${Date.now() - startedAt}ms`);
			passed++;
		} catch (error) {
			failed++;
			console.error(`\n✗ Suite "${suite.name}" failed:`);
			console.error(error);
		}
	}

	console.log(`\n========================================`);
	console.log(`Suites: ${passed} passed, ${failed} failed out of ${selected.length} total`);
	console.log(`========================================`);

	if (failed > 0) {
		process.exitCode = 1;
	}
}

run().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
