# Troubleshooting

**English** | [Português](TROUBLESHOOT.pt-BR.md)

## The progress panel does not appear (Claude Code)

The run does not depend on the panel. Use `/idea-refine-status` to see the progress as text.

- Mods may be turned off by your organization, or hooks by `disableAllHooks` in your settings. The short names come from the same mod, so use the full ones, such as `/idea-refinement:idea-refine`.
- The panel shows a finished run for one minute and an interrupted one for one hour.
- Restart Claude Code after installing or updating the plugin.

## `node: command not found` or `bad option: --experimental-strip-types`

The plugin needs Node.js 22.6 or newer in the `PATH` that Claude Code sees. Install it from [nodejs.org](https://nodejs.org) and open a new terminal. Nothing was spent.

## `Not logged in` or another access error

Each stage starts its own `claude` or `pi` process with your login. Run `claude` (or `pi`) in the same terminal, log in, and then `/idea-refine-resume <NN>`.

If your settings run commands in a sandbox without network access, the stages cannot reach the model. Allow network access for the runner.

## Usage limit reached

The run tries the next model in your fallback list, if you configured one. Otherwise it stops; resume it after the limit resets.

## The run was interrupted

Closing Claude Code or turning the computer off ends the run. `/idea-refine-resume <NN>` continues from the last consistent loop; the `NN` is the number in `artifacts_call_NN`.

## A stage repeats several times

The output was missing a section, a score or a heading, or was in the wrong language. Each stage is repeated a limited number of times. If it keeps failing, use a more capable model. Rejected outputs are kept as `*-raw-attempt-N.md` in the run folder.

## A fallback I did not expect

Every change of model or reasoning level is shown as a warning and recorded in `fallbacks`, in `run.json`. Only models in your own list are ever used as replacements.

## A file was not accepted

- `does not match its extension`: the content is of another type. Convert it instead of renaming it.
- `pdftotext`, `ffmpeg` or `whisper` missing: install the tool, choose a model that takes the file, or describe the content in text. The plugin installs nothing by itself.

---

# Fixed in earlier versions

## FIXED: `reasoning` field rejected by provider (v1.10.0+)

### Symptom

```
Error: 400 Error from provider: Extra inputs are not permitted, field: 'messages[2].reasoning', value: 'Let me first read the IDEA.md file to understand the original idea before generating the artifacts.'
```

### Root Cause

When `--thinking` is passed to the pi subprocess, some LLM providers (e.g., `opencode-go/mimo-v2.5-pro`) return reasoning/thinking content in their responses. When pi reconstructs the conversation history for the next turn, it includes a `reasoning` field on the message object. Providers that do not support this field reject it with a 400 error.

### Fix (v1.11.2+)

`runManagedStage()` in `lib/workflow.ts` automatically detects this provider error and retries the stage with **`--thinking off`** (not merely omitting the flag — pi otherwise reuses the user's saved thinking level and the retry fails again). Once detected, **all later stages in the same run** also use `--thinking off`.

**Detection pattern:**
```typescript
/Extra inputs are not permitted.*reasoning/i
/messages\[\d+\]\.reasoning/i
```

**Behavior:** On first detection, the stage is retried with `--thinking off` and a status message `⚠ Provider does not support thinking mode — retrying with --thinking off...` is shown.

### Workaround (pre-v1.10.0)

If using an older version, set the thinking level to `none` or `off` before running `/idea-refine`:

```
/thinking none
/idea-refine
```

---

## FIXED: `Missing marked section(s)` despite visible BEGIN/END markers (v1.12.0+)

### Symptom

```
Error: Missing marked section(s) for: FEEDBACK.md, LEARNING.md, BACKLOG.md.
[Diagnostic: 3 begin marker(s), 3 end marker(s) found in 17318 chars. Snippet near "FEEDBACK.md": <<<BEGIN FILE:
 FEEDBACK.md
 # Loop 2/15 Evaluation — ...]
```

### Root Cause

The evaluate+learning stage requires three machine-delimited blocks (`<<<BEGIN FILE: FEEDBACK.md>>>` … `<<<END FILE: FEEDBACK.md>>>`, etc.). Some models emit **split-line BEGIN headers**:

```
<<<BEGIN FILE:
FEEDBACK.md
# content...
<<<END FILE: FEEDBACK.md>>>
```

The diagnostic still counts `<<<BEGIN FILE:` substrings, but the strict parser could not pair them with `<<<END FILE: …>>>` because the BEGIN token never closed on one line.

### Fix (v1.12.0+)

`canonicalizeMarkerDelimiters()` in `lib/marker-parser.ts` folds malformed BEGIN/END headers into the canonical single-line form before extraction, including:

- split-line labels (`<<<BEGIN FILE:` then filename on the next line) — since v1.11.2
- `<<<` on its own line before `BEGIN FILE:` / `END FILE:` — since v1.12.0
- missing closing `>>>` before the newline — since v1.12.0
- `END OF FILE` variants on split lines — since v1.12.0

The evaluate stage already retries up to 3 times when parsing fails; with v1.12.0 the first attempt should succeed for these common malformed shapes.

### Workaround (pre-v1.12.0)

Re-run the loop or resume the failed run. If the model keeps breaking marker lines, lower thinking level or switch model.

---

## FIXED: REPORT.md missing required headings (v1.11.0+)

### Symptom

```
Error: REPORT.md is missing required heading(s): # Investigation Report

Error: Workflow failed: REPORT.md is missing required heading(s): # Investigation Report

Error: Idea refinement workflow failed: REPORT.md is missing required heading(s): # Investigation Report
```

### Root Cause

The LLM generating REPORT.md or CHECKLIST.md sometimes does not include all mandatory headings specified in the system prompt. This can happen due to:
- Model hallucination or creative interpretation of instructions
- Context length limitations causing truncation of the prompt
- Provider-specific behavior differences

### Fix (v1.11.0)

`runFinalStages()` in `lib/workflow.ts` now retries report and checklist generation **up to 3 times** when required headings are missing. On each retry:

1. The previous stage is reset to `pending` status via `markStagePending()`
2. The original user prompt is reinforced with the explicit error message listing the missing headings
3. A status message `⚠ Report/Checklist missing headings — retrying (attempt N/3)...` is displayed

### Required Headings

**REPORT.md:**
- `# Investigation Report`
- `## Executive summary`
- `## Context and investigation object`
- `## Applied methodology`
- `## Main findings (by criterion)`
- `## Score evolution (consolidated scoreboard)`
- `## Firm decisions and active hypotheses`
- `## Identified risks and mitigations`
- `## Final recommendations`
- `## Cross-references (artifacts by loop)`

**CHECKLIST.md:**
- `# Action Checklist`
- `## Immediate actions (P0)`
- `## Short-term actions (P1)`
- `## Medium-term actions (P2)`
- `## Long-term actions (P3)`
- `## Dependencies between actions`
- `## Acceptance criteria per action`
