---
description: Pause the active idea-refinement run, or continue it if it is paused.
disable-model-invocation: true
allowed-tools: Bash(node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" *)
---

Run this command once and show its output to the user in their language:

```bash
node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" pause --cwd "${CLAUDE_PROJECT_DIR}"
```
