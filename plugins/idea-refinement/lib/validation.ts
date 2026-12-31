import type { DirectivePolicy } from "./types.ts";

export function parsePositiveInteger(input: string): number | undefined {
	const trimmed = input.trim();
	if (!/^\d+$/.test(trimmed)) return undefined;
	const value = Number.parseInt(trimmed, 10);
	if (!Number.isSafeInteger(value) || value <= 0) return undefined;
	return value;
}

export function determineDirectivePolicy(randomNumber: number): DirectivePolicy {
	if (!Number.isInteger(randomNumber) || randomNumber < 1 || randomNumber > 100) {
		throw new Error(`Invalid random number for directive policy: ${randomNumber}`);
	}

	return randomNumber <= 80 ? "OPTIMIZATION" : "CREATIVITY/EXPLORATION";
}

function parseScoreMatch(match: RegExpMatchArray | null): number | undefined {
	if (!match) return undefined;
	const score = Number.parseInt(match[1], 10);
	if (!Number.isInteger(score) || score < 1 || score > 100) return undefined;
	return score;
}

function parseOverallScoreMatch(match: RegExpMatchArray | null): number | undefined {
	return parseScoreMatch(match);
}

function defangText(text: string): { defanged: string; htmlStripped: string; normalized: string } {
	const normalized = text.replace(/\r\n/g, "\n");
	const htmlStripped = normalized.replace(/<[^>]{0,200}?>/gi, "");
	const defanged = htmlStripped.replace(/\*+/g, "").replace(/_+/g, "").replace(/`+/g, "");
	return { defanged, htmlStripped, normalized };
}

/**
 * Extracts the machine-readable overall score from FEEDBACK.md.
 * Tolerates common LLM formatting drift (markdown emphasis, light HTML, markdown tables).
 */
export function extractOverallScore(feedbackText: string): number | undefined {
	const { defanged, htmlStripped, normalized } = defangText(feedbackText);

	const patterns: RegExp[] = [
		/\bOverall score\s*:\s*(\d{1,3})\s*\/\s*100\b/i,
		/\|\s*Overall score\s*\|\s*(\d{1,3})\s*\/\s*100\b/i,
		/\bOverall score\s*=\s*(\d{1,3})\s*\/\s*100\b/i,
	];

	for (const textCandidate of [defanged, htmlStripped, normalized]) {
		for (const re of patterns) {
			const parsed = parseOverallScoreMatch(textCandidate.match(re));
			if (typeof parsed === "number") return parsed;
		}
	}
	return undefined;
}

export interface ComponentScores {
	processRigor?: number;
	materialResult?: number;
	overall?: number;
	complete: boolean;
}

const PROCESS_RIGOR_PATTERNS: RegExp[] = [
	/\bProcess Rigor score\s*:\s*(\d{1,3})\s*\/\s*100\b/i,
	/\|\s*Process Rigor score\s*\|\s*(\d{1,3})\s*\/\s*100\b/i,
	/\bProcess Rigor score\s*=\s*(\d{1,3})\s*\/\s*100\b/i,
];

const MATERIAL_RESULT_PATTERNS: RegExp[] = [
	/\bMaterial Result score\s*:\s*(\d{1,3})\s*\/\s*100\b/i,
	/\|\s*Material Result score\s*\|\s*(\d{1,3})\s*\/\s*100\b/i,
	/\bMaterial Result score\s*=\s*(\d{1,3})\s*\/\s*100\b/i,
];

/**
 * F-02 fix: parses the three required score components (Process Rigor, Material Result, Overall)
 * from FEEDBACK.md. The 60/40 formula contract (Material Result must weigh at least 60%) is
 * only verifiable when all three components are present, which `complete` reports.
 *
 * Tolerates the same LLM formatting drift as extractOverallScore.
 */
export function extractComponentScores(feedbackText: string): ComponentScores {
	const { defanged, htmlStripped, normalized } = defangText(feedbackText);
	const candidates = [defanged, htmlStripped, normalized];

	const processRigor = firstMatchingScore(candidates, PROCESS_RIGOR_PATTERNS);
	const materialResult = firstMatchingScore(candidates, MATERIAL_RESULT_PATTERNS);
	const overall = extractOverallScore(feedbackText);

	const complete =
		typeof processRigor === "number" &&
		typeof materialResult === "number" &&
		typeof overall === "number";

	return { processRigor, materialResult, overall, complete };
}

function firstMatchingScore(candidates: string[], patterns: RegExp[]): number | undefined {
	for (const candidate of candidates) {
		for (const re of patterns) {
			const parsed = parseScoreMatch(candidate.match(re));
			if (typeof parsed === "number") return parsed;
		}
	}
	return undefined;
}

/**
 * F-02 fix: the prompts.ts contract requires Material Result to weigh at least 60% of the
 * final score, i.e. overall = round(materialResult * 0.6 + processRigor * 0.4).
 *
 * Returns false (does not throw) if any sub-score is missing — callers must decide whether
 * to retry, warn, or proceed.
 */
export function isScoreFormulaConsistent(
	scores: ComponentScores,
	tolerance: number = 2,
): boolean {
	if (typeof scores.processRigor !== "number") return false;
	if (typeof scores.materialResult !== "number") return false;
	if (typeof scores.overall !== "number") return false;
	if (!Number.isInteger(tolerance) || tolerance < 0) return false;

	const expected = Math.round(scores.materialResult * 0.6 + scores.processRigor * 0.4);
	const diff = Math.abs(expected - scores.overall);
	return diff <= tolerance;
}

