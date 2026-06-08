# TDD Implementation Log — IMPROVEMENTS_REPORT.md

Tracking the red-green-refactor cycle for each finding being implemented.

## Conventions

- **RED** = failing test(s) committed first that capture the desired behavior
- **GREEN** = minimal implementation to make tests pass
- **REFACTOR** = cleanup without changing behavior; tests still pass
- Each finding ends with `npm run typecheck && npm test` to confirm no regression

## Tier 1 (highest impact, smallest scope) — DONE

- [x] **F-01** 🔴 Remove dead `"fast"` mode from `validateResponse`
  - RED: 4 new tests in `tests/lib/response-validator.test.ts` (C7 redefinition, 85-point scale, removed-parameter guard).
  - GREEN: refactored `lib/response-validator.ts` to a single post-hoc check, removed `strictness` param, removed the C7 "Adopt" branch. Updated call site in `lib/validator-check.ts`.
- [x] **F-02** 🟠 Add `extractComponentScores` + 60/40 formula validation
  - RED: 7 new tests in `tests/lib/validation.test.ts` covering processRigor/materialResult/overall extraction, completeness, out-of-range, markdown tolerance, formula consistency with tolerance, missing sub-scores.
  - GREEN: added `extractComponentScores()` and `isScoreFormulaConsistent()` to `lib/validation.ts`; added `scoreComponents` to `LoopManifestEntry` type with normalizer; integrated into `lib/workflow.ts` loop completion (persists on manifest + emits formula note in `loop_completed` event).
  - 2 round-trip tests added in `tests/lib/manifest.test.ts`.
  - 1 integration test added in `tests/lib/workflow.test.ts` (asserts Process Rigor=72, Material Result=68, Overall=70, complete=true).
- [x] **F-03** 🟠 `stages.learning.synthetic = true` + deep-clone `usage`
  - RED: integration test in `tests/lib/workflow.test.ts` asserting `synthetic: true` and that mutating `stages.learning.usage` does NOT affect `stages.evaluate.usage`.
  - GREEN: added `synthetic?: boolean` to `StageRecord` type with normalizer support; added `cloneStageUsage()` helper; updated `lib/workflow.ts` to set `synthetic: true` and deep-clone usage.
- [x] **F-04** 🟠 `try/finally` cleanup guarantee in `runPiStage`
  - RED: 2 new tests in `tests/lib/runner.test.ts` (sync subprocess failure does not leak listeners, sequential runs do not accumulate listeners).
  - GREEN: hoisted `invokeCleanup` out of the Promise executor and added a try/finally that calls it after the await completes. `cleanup()` is idempotent (early-returns when already called by `proc.on("error")` / `proc.on("close")`).
  - **Note:** the existing `proc.on("error")` and `proc.on("close")` handlers already call `cleanup()`, so the new try/finally is a **defensive structural guarantee** that prevents future regressions where a code path could bypass the event handlers.
- [x] **S-01** 🟠 `mode: 0o600` in `atomicWriteTextFile` for `guard-denials.jsonl`
  - RED: 2 new tests in `tests/lib/io.test.ts` (mode: 0o600 honored, default mode umask-dependent).
  - GREEN: added `mode?: number` to `AtomicWriteOptions`; `fs.open(tempPath, "w", options.mode)` passes the mode; `fs.chmod()` belt-and-suspenders pass after close. Applied `{ mode: 0o600 }` at the call site in `lib/workflow.ts:ensureAuxiliaryManifestFiles()`.
  - 1 workflow-level test added in `tests/lib/workflow.test.ts` asserting the actual `guard-denials.jsonl` is 0o600 after a full workflow run.

## Verification

- `npm run typecheck` — passes
- `npm test` — 24/24 suites pass, no regressions

## Tier 2 (refactorings) — TODO (out of scope for this session)

- [ ] A-01 Break up `lib/workflow.ts` (1341 lines)
- [ ] A-02 Split `lib/manifest.ts` (validation vs creation)
- [ ] A-03 Break up `lib/runner.ts` (args/stream/lifecycle/transport)
- [ ] P-01 Split spinner timer from widget refresh
- [ ] S-04 Allowlist env vars for subprocess

## Tier 3 (polish + coverage) — TODO (out of scope for this session)

- [ ] T-01..T-06 test coverage expansion
- [ ] D-04 clean up `// X fix:` orphan comments
- [ ] Q-03 generic `ensure()` helper for manifest
- [ ] C-02 unify `RESUME_CONTEXT.md` path
- [ ] U-03 dedupe notifications by (stage, status, timeWindow)

## Tier 4 (cosmetic) — TODO (out of scope for this session)

- [ ] D-02, D-05 docs for widget limit and MARKER_CONTRACT
- [ ] D-03 rename `IMPROVEMENTS.md` to `docs/HISTORICAL_IMPROVEMENTS.md`
- [ ] P-02, P-03 hash cache, idempotent mkdir
- [ ] Q-04 more terminal types in `shouldUseUnicode` test
- [ ] S-05 warning UI for prompt injection in workaroundInstructions
