import { DEFAULT_LANGUAGE, messages, type Language } from "./i18n.ts";

export interface FinalArtifactValidationResult {
	passed: boolean;
	missingHeadings: string[];
}

function normalizeLine(line: string): string {
	return line.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function validateRequiredHeadings(text: string, requiredHeadings: readonly string[]): FinalArtifactValidationResult {
	const normalizedLines = new Set(text.replace(/\r\n/g, "\n").split("\n").map(normalizeLine));
	const missingHeadings = requiredHeadings.filter((heading) => !normalizedLines.has(normalizeLine(heading)));
	return {
		passed: missingHeadings.length === 0,
		missingHeadings,
	};
}

export function validateMediaArtifact(text: string, language: Language): FinalArtifactValidationResult {
	return validateRequiredHeadings(text, messages(language).artifacts.mediaHeadings);
}

export function validateReportArtifact(text: string, language: Language = DEFAULT_LANGUAGE): FinalArtifactValidationResult {
	return validateRequiredHeadings(text, messages(language).artifacts.reportHeadings);
}

export function validateChecklistArtifact(text: string, language: Language = DEFAULT_LANGUAGE): FinalArtifactValidationResult {
	return validateRequiredHeadings(text, messages(language).artifacts.checklistHeadings);
}
