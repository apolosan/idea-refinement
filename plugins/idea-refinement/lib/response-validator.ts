/**
 * B1: Response Validator
 *
 * Validates RESPONSE.md structure and content quality after generation.
 * Enforces minimum criteria to prevent metatext/planning-only patterns.
 *
 * Uses unified validation constants from validation-constants.ts.
 *
 * F-01 fix: the prior implementation exposed a 'fast' / 'full' dual-mode API,
 * but the 'fast' branch was never reached by any production caller (the only
 * caller, validator-check.ts, hard-codes 'full'). The JSDoc claimed 'fast' was
 * "used inside the workflow loop", but the workflow loop never imports this
 * module — it relies on the marker-parser instead. To remove the lying branch,
 * this file is now a single, post-hoc, non-blocking QA check.
 *
 * - 85-point scale, threshold 50.
 * - The previously 'full'-only C7 rule ([RISK] or [INFERENCE] required) is now
 *   the only C7 rule.
 * - The previously 'fast'-only C7 rule (prohibit "Adopt") is gone.
 */

import { DEFAULT_LANGUAGE, LANGUAGES, messages, type Language } from "./i18n.ts";
import {
	MIN_DECISION_COUNT,
	MIN_LINE_COUNT,
	MIN_TAG_COUNT,
	REQUIRED_SECTIONS,
} from "./validation-constants.ts";

export interface ValidationResult {
	passed: boolean;
	score: number;
	maxScore: number;
	checks: ValidationCheck[];
}

interface ValidationCheck {
	name: string;
	passed: boolean;
	detail?: string;
}

function getSectionLines(text: string, sectionName: string): string[] {
	const lines = text.split("\n");
	const targetHeading = sectionName.trim().toLowerCase();
	let startIndex = -1;

	for (let index = 0; index < lines.length; index += 1) {
		const trimmed = lines[index].trim().toLowerCase();
		if (trimmed === `## ${targetHeading}`) {
			startIndex = index + 1;
			break;
		}
	}

	if (startIndex === -1) return [];

	const sectionLines: string[] = [];
	for (let index = startIndex; index < lines.length; index += 1) {
		const trimmed = lines[index].trim();
		if (/^##\s+/.test(trimmed)) break;
		sectionLines.push(lines[index]);
	}
	return sectionLines;
}

function countMatrixRows(lines: string[]): number {
	return lines.filter((line) => {
		const trimmed = line.trim();
		return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 1;
	}).length;
}

export function validateResponse(rawText: string, language: Language = DEFAULT_LANGUAGE): ValidationResult {
	if (!LANGUAGES.includes(language)) {
		throw new Error(`validateResponse expects a supported language, received "${language}". The 'strictness' parameter was removed in F-01.`);
	}
	const { tags, decisionTerms, responseSections, validator: t } = messages(language).artifacts;
	const text = rawText.normalize("NFC");

	const checks: ValidationCheck[] = [];
	let points = 0;
	const maxPoints = 85;
	const threshold = 50;

	// C1: Minimum line count
	const lines = text.split("\n").filter((l) => l.trim().length > 0).length;
	const c1 = lines >= MIN_LINE_COUNT;
	checks.push({
		name: `C1: ${t.lines(MIN_LINE_COUNT)}`,
		passed: c1,
		detail: t.linesFound(lines),
	});
	if (c1) points += 10;

	// C2: Required sections present
	let missingSections = 0;
	for (const section of REQUIRED_SECTIONS.map((key) => responseSections[key])) {
		const found = text.includes(`## ${section}`) || text.includes(`## ${section.toLowerCase()}`);
		if (!found) missingSections += 1;
		checks.push({
			name: `C2: ${t.section(section)}`,
			passed: found,
		});
	}
	if (missingSections === 0) points += 15;
	else points += Math.max(0, 15 - missingSections * 3);

	// C3: At least 2 alternatives inside the dedicated matrix section
	const matrixSectionLines = getSectionLines(text, responseSections.matrix);
	const matrixRowCount = countMatrixRows(matrixSectionLines);
	const hasAlternatives = matrixRowCount >= 4; // header + separator + at least 2 alternatives
	checks.push({
		name: `C3: ${t.alternatives}`,
		passed: hasAlternatives,
		detail: matrixSectionLines.length === 0
			? t.noMatrix(responseSections.matrix)
			: hasAlternatives
				? t.alternativesFound(Math.max(0, matrixRowCount - 2))
				: t.fewRows,
	});
	if (hasAlternatives) points += 15;

	// C4: Epistemic tags used
	let tagCount = 0;
	for (const tag of Object.values(tags)) {
		tagCount += text.split(tag).length - 1;
	}
	const hasTags = tagCount >= MIN_TAG_COUNT;
	checks.push({
		name: `C4: ${t.tags}`,
		passed: hasTags,
		detail: t.tagsFound(tagCount),
	});
	if (hasTags) points += 10;

	// C5: Decision terms used
	let decisionCount = 0;
	for (const term of decisionTerms) {
		if (text.includes(term)) decisionCount += 1;
	}
	const hasDecisions = decisionCount >= MIN_DECISION_COUNT;
	checks.push({
		name: `C5: ${t.decisions}`,
		passed: hasDecisions,
		detail: t.decisionsFound(decisionCount),
	});
	if (hasDecisions) points += 10;

	// C6: [FACT] with file reference (>50%)
	const factWithRef = text.split(tags.fact).length - 1;
	const factRefs = text.match(new RegExp(`${tags.fact.replace(/[[\]]/g, "\\$&")}.*?[.:]\\s*[^\\s]+\\.(ts|md|json)`, "g"));
	const c6Passed = factWithRef === 0 || (factRefs !== null && factRefs.length >= Math.ceil(factWithRef * 0.5));
	checks.push({
		name: `C6: ${t.factRefs(tags.fact)}`,
		passed: c6Passed,
		detail: t.refs(factRefs?.length ?? 0, factWithRef),
	});
	if (c6Passed) points += 10;

	// C7: requires [RISK] or [INFERENCE] (was 'full' mode in the prior dual-mode API)
	const hasRisk = text.includes(tags.risk);
	const hasInference = text.includes(tags.inference);
	const c7Passed = hasRisk || hasInference;
	checks.push({
		name: `C7: ${t.riskOrInference(tags.risk, tags.inference)}`,
		passed: c7Passed,
		detail: hasRisk ? t.found(tags.risk) : hasInference ? t.found(tags.inference) : t.none,
	});
	if (c7Passed) points += 5;

	// C8: Metrics change described (before/after)
	const hasMetricDelta = /\bbefore\b.*\bafter\b|\bafter\b.*\bbefore\b|\bbaseline\b|\bantes\b.*\bdepois\b|\bdepois\b.*\bantes\b|\blinha de base\b/i.test(text);
	const hasNumbers = /\d+\s?%|\d+\s?ms|\d+\/\d+|\d+ (?:lines|linhas)|(?:score|nota) \d+/i.test(text);
	const c8 = hasMetricDelta && hasNumbers;
	checks.push({
		name: `C8: ${t.metrics}`,
		passed: c8,
		detail: c8 ? t.metricsFound : t.metricsMissing,
	});
	if (c8) points += 10;

	return {
		passed: points >= threshold,
		score: Math.round(points),
		maxScore: maxPoints,
		checks,
	};
}
