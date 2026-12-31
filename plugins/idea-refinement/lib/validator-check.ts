/**
 * Validator check: executes a final, non-blocking QA pass on the latest root RESPONSE.md
 * and stores the result next to that artifact as validator-check-output.md.
 *
 * This is intentionally asynchronous and does not gate workflow success (see docs/adr/0001-response-validator-role.md).
 *
 * Delegates to the unified validateResponse (post-hoc, 85-point scale, threshold 50).
 * F-01 fix: previously called with strictness='full' explicitly. The dual-mode API
 * was removed; the single post-hoc check is the only contract now.
 * When `manifestPath` and `cwd` are provided, the output path and score are also recorded on run.json for auditability.
 */

import { access, readFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { atomicWriteTextFile } from "./io.ts";
import { DEFAULT_LANGUAGE, messages } from "./i18n.ts";
import { readManifest, recordValidatorCheckOnManifest } from "./manifest.ts";
import { toProjectRelativePath } from "./path-utils.ts";
import { validateResponse } from "./response-validator.ts";

function escapeMarkdownTableCell(value: unknown): string {
	return String(value ?? "")
		.replace(/\|/g, "\\|")
		.replace(/\r?\n/g, "<br>")
		.replace(/`/g, "\\`");
}

export async function runResponseValidatorCheck(
	responsePath: string,
	options: { manifestPath?: string; cwd?: string } = {},
): Promise<void> {
	try {
		await access(responsePath);
	} catch {
		return;
	}

	const text = await readFile(responsePath, "utf-8");
	const language = options.manifestPath ? (await readManifest(options.manifestPath)).language : DEFAULT_LANGUAGE;
	const t = messages(language).artifacts.validator;
	const { checks, score, maxScore, passed } = validateResponse(text, language);

	const outputPath = resolve(dirname(responsePath), "validator-check-output.md");
	await mkdir(dirname(outputPath), { recursive: true });
	const displayResponsePath = options.cwd ? toProjectRelativePath(options.cwd, responsePath) : responsePath;

	const output = [
		t.title,
		"",
		`- **RESPONSE.md**: ${displayResponsePath}`,
		`- **${t.score}**: ${score}/${maxScore}`,
		`- **${t.status}**: ${passed ? t.pass : t.fail}`,
		"",
		`## ${t.checks}`,
		"",
		`| ${t.columns.join(" | ")} |`,
		"|-------|------|--------|--------|",
		...checks.map((c) => {
			const [checkId, ...nameParts] = c.name.split(":");
			return `| ${escapeMarkdownTableCell(checkId)} | ${escapeMarkdownTableCell(nameParts.join(":").trim())} | ${c.passed ? "✓" : "✗"} | ${escapeMarkdownTableCell(c.detail)} |`;
		}),
		"",
		"---",
		t.generatedAt(new Date().toISOString()),
	].join("\n");

	const normalizedOutput = output.endsWith("\n") ? output : `${output}\n`;
	await atomicWriteTextFile(outputPath, normalizedOutput);

	if (options.manifestPath && options.cwd) {
		const relativeOutputPath = toProjectRelativePath(options.cwd, outputPath);
		await recordValidatorCheckOnManifest({
			manifestPath: options.manifestPath,
			validatorOutputRelativePath: relativeOutputPath,
			score,
		});
	}
}
