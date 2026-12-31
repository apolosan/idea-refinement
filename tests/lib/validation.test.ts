import assert from "node:assert/strict";
import {
	parsePositiveInteger,
	determineDirectivePolicy,
	extractOverallScore,
	extractComponentScores,
	isScoreFormulaConsistent,
} from "../../plugins/idea-refinement/lib/validation.ts";

export async function run(): Promise<void> {
	assert.equal(parsePositiveInteger("1"), 1);
	assert.equal(parsePositiveInteger("007"), 7);
	assert.equal(parsePositiveInteger("42"), 42);
	assert.equal(parsePositiveInteger("0"), undefined);
	assert.equal(parsePositiveInteger("-1"), undefined);
	assert.equal(parsePositiveInteger("3.2"), undefined);
	assert.equal(parsePositiveInteger("abc"), undefined);
	assert.equal(parsePositiveInteger(""), undefined);
	assert.equal(parsePositiveInteger("  5  "), 5);
	assert.equal(parsePositiveInteger("999999999999999999999"), undefined); // > MAX_SAFE_INTEGER
	console.log("✓ parsePositiveInteger validates positive integers");

	assert.equal(determineDirectivePolicy(1), "OPTIMIZATION");
	assert.equal(determineDirectivePolicy(80), "OPTIMIZATION");
	assert.equal(determineDirectivePolicy(81), "CREATIVITY/EXPLORATION");
	assert.equal(determineDirectivePolicy(100), "CREATIVITY/EXPLORATION");
	assert.throws(() => determineDirectivePolicy(0), /Invalid random number/);
	assert.throws(() => determineDirectivePolicy(101), /Invalid random number/);
	assert.throws(() => determineDirectivePolicy(-5), /Invalid random number/);
	assert.throws(() => determineDirectivePolicy(3.5), /Invalid random number/);
	console.log("✓ determineDirectivePolicy applies Pareto rule correctly");

	assert.equal(extractOverallScore("Overall score: 93/100"), 93);
	assert.equal(extractOverallScore("overall score: 7 / 100"), 7);
	assert.equal(extractOverallScore("no score"), undefined);
	assert.equal(extractOverallScore("Overall score: 0/100"), undefined); // < 1
	assert.equal(extractOverallScore("Overall score: 101/100"), undefined); // > 100
	assert.equal(extractOverallScore("Overall score: 050/100"), 50); // leading zeros
	assert.equal(extractOverallScore("Overall score: **70**/100"), 70);
	assert.equal(extractOverallScore("**Overall score: 70/100**"), 70);
	assert.equal(extractOverallScore("| Overall score | 70 / 100 |"), 70);
	assert.equal(extractOverallScore("<b>Overall score: 70/100</b>"), 70);
	assert.equal(extractOverallScore("Overall score = 70/100"), 70);
	console.log("✓ extractOverallScore finds total score correctly");

	// F-02 fix: extractProcessRigor, extractMaterialResult and the 60/40 formula validator
	// are now first-class. The Overall score is composable from sub-scores, not free-floating.
	assert.equal(extractComponentScores("Process Rigor score: 80/100\nMaterial Result score: 90/100\nOverall score: 86/100").processRigor, 80);
	assert.equal(extractComponentScores("Process Rigor score: 80/100\nMaterial Result score: 90/100\nOverall score: 86/100").materialResult, 90);
	assert.equal(extractComponentScores("Process Rigor score: 80/100\nMaterial Result score: 90/100\nOverall score: 86/100").overall, 86);
	assert.equal(extractComponentScores("Process Rigor score: 80/100\nMaterial Result score: 90/100\nOverall score: 86/100").complete, true);
	console.log("✓ extractComponentScores parses processRigor, materialResult, overall and tracks completeness");

	// Missing sub-scores should be parsed as undefined, not silently defaulted.
	assert.equal(extractComponentScores("Overall score: 86/100").processRigor, undefined);
	assert.equal(extractComponentScores("Overall score: 86/100").materialResult, undefined);
	assert.equal(extractComponentScores("Overall score: 86/100").complete, false);
	console.log("✓ extractComponentScores flags incomplete score components");

	// Out-of-range or malformed sub-scores are rejected (mirrors extractOverallScore contract).
	assert.equal(extractComponentScores("Process Rigor score: 0/100").processRigor, undefined);
	assert.equal(extractComponentScores("Material Result score: 150/100").materialResult, undefined);
	console.log("✓ extractComponentScores rejects out-of-range sub-scores");

	// Markdown emphasis and tables are tolerated, mirroring extractOverallScore tolerance.
	assert.equal(extractComponentScores("**Process Rigor score**: 70/100").processRigor, 70);
	assert.equal(extractComponentScores("| Material Result score | 60 / 100 |").materialResult, 60);
	console.log("✓ extractComponentScores tolerates markdown emphasis and tables");

	// Formula: 60% Material Result + 40% Process Rigor, rounded to nearest integer, ±2 tolerance.
	assert.equal(isScoreFormulaConsistent({ processRigor: 80, materialResult: 90, overall: 86, complete: true }, 2), true);
	assert.equal(isScoreFormulaConsistent({ processRigor: 50, materialResult: 50, overall: 50, complete: true }, 2), true);
	assert.equal(isScoreFormulaConsistent({ processRigor: 100, materialResult: 100, overall: 100, complete: true }, 2), true);
	assert.equal(isScoreFormulaConsistent({ processRigor: 80, materialResult: 90, overall: 50, complete: true }, 2), false); // wild mismatch
	console.log("✓ isScoreFormulaConsistent validates 60/40 formula with tolerance");

	// Boundary: 4-point gap (rounded expected) is just outside default tolerance.
	assert.equal(isScoreFormulaConsistent({ processRigor: 50, materialResult: 50, overall: 54, complete: true }, 2), false);
	assert.equal(isScoreFormulaConsistent({ processRigor: 50, materialResult: 50, overall: 53, complete: true }, 3), true);
	console.log("✓ isScoreFormulaConsistent honors custom tolerance bound");

	// Missing sub-scores: cannot validate the formula; returns false (caller decides policy).
	assert.equal(isScoreFormulaConsistent({ processRigor: undefined, materialResult: 90, overall: 90, complete: false }, 2), false);
	console.log("✓ isScoreFormulaConsistent returns false when sub-scores are missing");
}
