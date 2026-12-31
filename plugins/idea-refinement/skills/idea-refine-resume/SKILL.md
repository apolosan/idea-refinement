---
description: Resume an idea-refinement run that failed or was interrupted, from its last consistent loop.
argument-hint: "<run number or path>"
disable-model-invocation: true
allowed-tools: Bash(node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" *), Read, Write(/docs/idea_refinement/.input/**), Edit(/docs/idea_refinement/.input/**)
---

# Resume a run

Source run: `$ARGUMENTS`

You only collect the input and start the runner. Never continue the refinement yourself. Talk to the user in their language.

1. If no source was given, ask for the run number (the `NN` in `docs/idea_refinement/artifacts_call_NN`). Accept only a number or a path of that form.
2. Run the analysis and show its result:

   ```bash
   node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" analyze --cwd "${CLAUDE_PROJECT_DIR}" "<source>"
   ```

   If it fails, report the message and stop.
3. With one AskUserQuestion call, ask for:
   - The final loop number. Suggest the number requested by the source run. It cannot be lower than the last consistent loop. Above 20, state the number of processes, get an explicit yes and add `--confirm-large`.
   - What should be different this time. Offer "just continue from where it stopped" as the first option.
4. Write the instructions to `${CLAUDE_PROJECT_DIR}/docs/idea_refinement/.input/instructions.md`. Never put them on a command line.
5. Start the runner **in the background** (`run_in_background: true`, `timeout: 7200000`). The language is inherited from the source run:

   ```bash
   node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" resume --cwd "${CLAUDE_PROJECT_DIR}" "<source>" --loops <N> --instructions-file docs/idea_refinement/.input/instructions.md --effort "${CLAUDE_EFFORT}" --fallback-models "${user_config.fallback_models}" --model "<exact model ID of this session>"
   ```

   Use the exact model ID stated in your environment information. If you do not know it, omit `--model`; never guess.
6. Tell the user it started and that `/idea-refine-status` shows the progress, then end your turn. Do not poll.
7. When the task ends, on success read the `REPORT.md` and `CHECKLIST.md` named in the output and summarize them in the run's language. On failure give the reason and the resume command. Do not restart on your own.
