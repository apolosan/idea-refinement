# ADR 0002: Two Hosts, One Core

Status: Accepted.

Date: 2026-12-30

## Context

The workflow ran only in Pi. It now also runs in Claude Code, in two languages, with any provider of either host. The core barely knew Pi: the coupling was in the UI (`index.ts`), the guard, and the arguments and events of the stage runner.

## Decisions

### Ports and adapters

- `plugins/idea-refinement/lib` is the only core. `index.ts` (Pi) and `plugins/idea-refinement/cli.ts` (Claude Code) are thin adapters behind the `RunPresenter` port.
- `runSession()` holds the skeleton of a run once; callers pass `execute`.
- `StageBackend` is a strategy with arguments, event translation and tool rules of one agent CLI. The runner sees a single event vocabulary, the one Pi emits.
- The core lives inside the plugin folder because Claude Code copies only that folder on install and refuses links that leave it.

### One process per stage in Claude Code

Native Claude Code workflows cannot touch the disk or draw random numbers, and the core needs both. Each stage is a `claude -p` process with `--safe-mode`, read-only tools and `--permission-mode dontAsk`, so isolation comes from the CLI flags, not from hooks.

### The mod only draws

`hooks/register.tsx` reads `runner.json`, draws the panel and maps the short command names to the skills. The mod API may change between versions, so the run never depends on it: any error draws nothing, `status` shows the same panel, and the full skill names always work. A weekly CI job tests the newest Claude Code.

### Language as data

Instructions to the agents stay in English. Headings, tags, labels and messages come from one typed catalog, read by both the prompts and the validators, so they cannot diverge. File names, markers, manifest keys and enums are protocol and never translated. Control flow uses error codes, never message text.

### Fallbacks stay inside the user's choices

`fallback.ts` classifies provider errors and takes one step at a time. It never uses a model outside the user's list, because that would send the idea, and the bill, somewhere the user did not choose. Every step is announced and recorded.

### Media once

Attachments are copied to the run and described once in `MEDIA.md`. Later stages read the text. Pi has no audio or video type, so its guard adds the file to Google's request format, and ends the process if the format is another one.

## Consequences

- A fix in the core reaches both hosts.
- A change in the `stream-json` format or in `--safe-mode` affects the Claude backend only. Sanitized recordings in `tests/fixtures` document the expected format.
- Provider errors are recognized by their text. An unknown message fails the run, which can be resumed.
