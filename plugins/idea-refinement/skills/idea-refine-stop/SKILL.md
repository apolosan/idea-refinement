---
description: Stop the active idea-refinement run. It can be resumed later.
disable-model-invocation: true
allowed-tools: Bash(node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" *)
---

Run this command once and show its output to the user in their language. If a run was stopped, add that `/idea-refine-resume` continues it:

```bash
node --experimental-strip-types --no-warnings "${CLAUDE_PLUGIN_ROOT}/cli.ts" stop --cwd "${CLAUDE_PROJECT_DIR}"
```
