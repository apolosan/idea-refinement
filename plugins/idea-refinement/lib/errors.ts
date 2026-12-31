export type WorkflowErrorCode =
	| "sections" // marked sections missing or too short
	| "score" // no parseable overall score
	| "headings"
	| "wrong_language"
	| "inactive"
	| "stopped";

/** Error classified by code, so retries never depend on translated message text. */
export class WorkflowError extends Error {
	readonly code: WorkflowErrorCode;
	/** Set for "sections" errors: the output had no file marker at all. */
	readonly markerless: boolean;

	constructor(code: WorkflowErrorCode, message: string, options: { markerless?: boolean } = {}) {
		super(message);
		this.name = "WorkflowError";
		this.code = code;
		this.markerless = options.markerless ?? false;
	}
}
