/**
 * Shared constants for response validation.
 * Extracted to avoid duplication between response-validator.ts and validator-check.ts.
 */

/** Keys of `artifacts.responseSections` (i18n.ts) that a valid RESPONSE.md must contain. */
export const REQUIRED_SECTIONS = ["framing", "diagnosis", "matrix", "comparison", "decision", "discards", "nextFocuses"] as const;

/** Minimum non-empty lines for a valid response */
export const MIN_LINE_COUNT = 50;

/** Minimum epistemic tags required */
export const MIN_TAG_COUNT = 3;

/** Minimum decision terms required */
export const MIN_DECISION_COUNT = 2;

/** Minimum [FACT] citations required for passing C6 */
export const MIN_FACT_COUNT = 2;
