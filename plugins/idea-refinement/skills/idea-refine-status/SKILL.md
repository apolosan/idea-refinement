---
description: Show the progress of the current or last idea-refinement run.
disable-model-invocation: true
allowed-tools: Bash(node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" *)
---

Run this command once and show its output to the user unchanged, in a code block:

```bash
node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" status --cwd "${CLAUDE_PROJECT_DIR}"
```
