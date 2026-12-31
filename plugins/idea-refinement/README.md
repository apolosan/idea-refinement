# Idea Refinement for Claude Code

Refines an idea through forced loops of development, critical evaluation and learning, and delivers a report and an action checklist, in English or Brazilian Portuguese. [Documentação em português](https://github.com/apolosan/idea-refinement/blob/main/README.pt-BR.md).

```text
/plugin install idea-refinement --marketplace apolosan/idea-refinement
```

Requires Claude Code 2.1.323 or newer and Node.js 22.6 or newer.

## Examples

```text
/idea-refine an app that helps roommates split house cleaning
/idea-refine improve this checkout flow: sketch.png
/idea-refine should we split the billing service? read docs/billing.md first
```

You are asked for the language and the number of loops. `/idea-refine-status`, `/idea-refine-pause`, `/idea-refine-stop` and `/idea-refine-resume <NN>` control the run.

## What it runs on your computer

- **`cli.ts`**, with your Node.js, started by the skills in a background task. It writes only inside `docs/idea_refinement/` of the project.
- **`claude -p`**, once per stage, with your own login and model, in safe mode and with read-only tools (`Read`, `Glob`, `Grep`) limited to the project.
- **`ffmpeg`, `ffprobe`, `whisper`**, only if they are installed and the idea has audio or video.
- **`hooks/register.tsx`**, a mod. It reads `docs/idea_refinement/runner.json`, draws the progress above the prompt and registers the short command names. It uses no model and changes nothing else. If mods are turned off, the run works the same; use `/idea-refinement:idea-refine-status` to see the progress.

No telemetry, no dependencies, no network access other than the one Claude Code makes.

## Cost

N loops start 3 + 2N agent processes, one more with attachments, plus retries, all counted against your plan or API credit. Above 20 loops you are asked to confirm.

Options, attachments, fallbacks, privacy and help: [main README](https://github.com/apolosan/idea-refinement#readme).

## License

MIT
