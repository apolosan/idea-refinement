# Idea Refinement

**English** | [Português](README.pt-BR.md)

Refines an idea through forced loops of development, critical evaluation and learning, and delivers a report and a prioritized action checklist. Works as a **[Claude Code](https://code.claude.com) plugin** and as a **[Pi](https://pi.dev) extension**, with artifacts in **English** or **Brazilian Portuguese**.

```text
/idea-refine an app that helps roommates split house cleaning
```

```text
idea-refinement · 07 · running · 12m41s · score 74/100
▃▆█▅▂▄▇▆▃▅█▆▂▄▇▅▃▆▇▄▁▁▁▁▁▁▁▁▁▁▁▁  61% · 8 of 13 stages
✔ Initial artifacts                  1m52s
✔ Loops 1 to 3 of 5                  8m20s
⠹ Loop 4 · evaluation                0m38s   using Read lib/workflow.ts
· Report   · Action checklist
```

It works for raw ideas and for problems: a bug, an architecture decision, a product question. The order of the stages is enforced by code, not by the agent. It is slow on purpose: a run with 1 loop takes around 3 to 10 minutes.

## Install

You need **Node.js 22.6 or newer** on both hosts.

### Claude Code

In a shell (Claude Code 2.1.323 or newer):

```bash
claude plugin install idea-refinement --marketplace apolosan/idea-refinement
```

Or inside a session:

```text
/plugin install idea-refinement --marketplace apolosan/idea-refinement
```

In VS Code, type `/plugins`, add the marketplace `apolosan/idea-refinement` and install the plugin.

Update with `claude plugin update idea-refinement@apolosan`. To update automatically, open `/plugin` → **Marketplaces** → `apolosan` → **Enable auto-update**. Remove with `claude plugin uninstall idea-refinement@apolosan`.

### Pi

```bash
pi install npm:@apolosan/idea-refinement
```

Add `-l` to install only in the current project. Update with `pi update --extensions`, remove with `pi remove npm:@apolosan/idea-refinement`.

## Use

| Command | What it does |
|---|---|
| `/idea-refine <idea>` | Refines the idea. Asks for whatever is missing: language and number of loops |
| `/idea-refine-resume <NN>` | Continues a run that failed or was stopped, from its last consistent loop |
| `/idea-refine-pause` | Pauses, or continues if paused (Linux and macOS) |
| `/idea-refine-stop` | Stops the run. It can be resumed |
| `/idea-refine-status` | Claude Code only: shows the progress as text |

In Pi, use `Ctrl+Alt+P` to pause and `Ctrl+Alt+X` to stop: Pi holds typed commands until the run ends.

In Claude Code the run goes on in the background and you can keep working. When you exit, Claude Code asks whether to stop it; a stopped run can be resumed. If another plugin takes a short name, use the full one, such as `/idea-refinement:idea-refine`.

### Images, audio, video and documents

Name the file anywhere in the idea, or paste an image with Ctrl+V:

```text
/idea-refine improve this flow: sketch.png
/idea-refine "~/Videos/product demo.mp4" focus on onboarding
/idea-refine meeting.mp3
```

| Type | Claude Code | Pi |
|---|---|---|
| PNG, JPEG, GIF, WebP | Yes | If the model accepts images |
| PDF | Yes | Text only, needs `pdftotext` |
| Text, Markdown | Yes | Yes |
| Audio | Transcript, needs `whisper` | Direct with Gemini models through Google's API; otherwise needs `whisper` |
| Video | Up to 20 frames, needs `ffmpeg`; speech needs `whisper` | Direct with Gemini models through Google's API; otherwise as in Claude Code |

If there is no way to send a file, the run stops before spending anything and tells you why. Limits: 10 files, 20 MB each. In Claude Code, if a pasted image does not come with its path, you are asked for the path.

## Configure

Everything works without configuration. The three options mean the same on both hosts:

| Option | Default | Claude Code | Pi (environment variable) |
|---|---|---|---|
| Language: `ask`, `en-US`, `pt-BR` | `ask` | `language` | `IDEA_REFINEMENT_LANGUAGE` |
| Suggested loops, 1 to 1000 | `5` | `default_loops` | `IDEA_REFINEMENT_DEFAULT_LOOPS` |
| Fallback models, separated by commas | none | `fallback_models` | `IDEA_REFINEMENT_FALLBACK_MODELS` |

In Claude Code, change them in `/plugin` → **Installed** → `idea-refinement` → **Configure options**.

### Models, providers and reasoning

The run uses the model and the reasoning level of your session, passed on as they are, so new models work without an update.

- **Claude Code**: whatever your Claude Code uses, including subscription, API, Amazon Bedrock, Google Cloud, Microsoft Foundry and gateways.
- **Pi**: any provider, including the ones in `models.json` and the ones registered by extensions.

When a provider refuses a request, the run adapts instead of failing, tells you, and records it in `run.json`:

| Problem | What happens |
|---|---|
| Reasoning level refused | Goes down one level at a time, until off |
| Model not found | Claude Code: your default model. Pi: one more try with your extensions loaded |
| Overload, rate limit, network | Waits 30 s, then 120 s |
| Still failing, or out of quota | The next model in **your** fallback list, if any |
| Login or billing | Stops and tells you how to resume |

It never switches to a model or provider that you did not choose.

## Cost, privacy and safety

- **Cost**: a run with N loops starts 3 + 2N agent processes, one more with attachments, plus retries. They count against your plan or API credit. Above 20 loops you are asked to confirm. The cost reported by the provider appears at the end. As a reference, 1 loop with an image on Claude Haiku 5.5 cost US$ 0.10.
- **Privacy**: the idea and the attachments go to the provider of the model you use, and nowhere else. There is no telemetry. Copies of the attachments stay in `media/` inside the run folder: check it before committing `docs/idea_refinement/`.
- **Read-only agents**: the agents cannot edit files or run commands that change anything, and cannot read outside the project, not even through symlinks. Denied attempts go to `logs/guard-denials.jsonl`. They can read any file inside the project, so keep secrets out of it.

## Output

Each run has its own folder, `docs/idea_refinement/artifacts_call_NN/`:

```text
REPORT.md, CHECKLIST.md       final result
IDEA.md, MEDIA.md, media/     what you provided
DIRECTIVE.md, CRITERIA.md, DIAGNOSIS.md, METRICS.md
LEARNING.md, BACKLOG.md, RESPONSE.md, FEEDBACK.md     latest version
loops/loop_NN/                version of each loop
validator-check-output.md     quality check, informative only
run.json, logs/               manifest and logs
```

## How it works

1. **Initial artifacts**: a directive, criteria, a diagnosis, metrics and a backlog. A random draw sets the policy: 80% optimization, 20% creativity/exploration. The directive never changes again.
2. **Each loop**: one agent develops the idea in `RESPONSE.md`; another evaluates it, scores it from 1 to 100 and updates the learning and the backlog.
3. **At the end**: a report and a checklist.

Each stage is a separate process with a clean context. The code validates every output, repeats the stage when something is missing or in the wrong language, and writes the files itself. Design decisions are in [`docs/adr`](docs/adr).

## Help

See [Troubleshooting](docs/TROUBLESHOOT.md) or [open an issue](https://github.com/apolosan/idea-refinement/issues).

Windows works without pause. Claude Code's chat and Cowork modes are not supported.

## Development

```bash
npm ci
npm run release:check                               # types, tests, audit and package
claude plugin validate --strict plugins/idea-refinement
claude plugin test plugins/idea-refinement
claude --plugin-dir plugins/idea-refinement         # try it without installing
```

`plugins/idea-refinement/lib` is the core shared by both hosts; `index.ts` adapts it to Pi and `plugins/idea-refinement/cli.ts` to Claude Code.

## License

MIT. The progress bar is adapted from [cli-kit](https://github.com/benjilx/cli-kit) (MIT).
