import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Language } from "../../plugins/idea-refinement/lib/i18n.ts";

export const PROSE: Record<Language, string> = {
	"en-US": "The plan is good for the team and it is based on the evidence that we have from the last review of the product, with a clear owner for each of the steps.".repeat(2),
	"pt-BR": "O plano é bom para a equipe e tem por base a evidência que temos da última revisão do produto, com uma pessoa clara para cada um dos passos, que não são muitos.".repeat(2),
};

/**
 * Fake agent for both backends: valid artifacts in the language the system prompt asks for.
 * `wrongFirst` answers that many calls in English; `delayMs` keeps each call running.
 */
export async function writeAgent(dir: string, options: { failReport?: boolean; failMedia?: boolean; wrongFirst?: number; delayMs?: number } = {}): Promise<{ command: string; args: string[]; script: string }> {
	const script = path.join(dir, "agent.ts");
	const lib = path.resolve("plugins/idea-refinement/lib/i18n.ts");
	await fs.writeFile(path.join(dir, "count.txt"), "0");
	await fs.writeFile(script, `#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { readFileSync, writeFileSync } from "node:fs";
import { messages } from ${JSON.stringify(lib)};
const args = process.argv.slice(2);
const claude = args.includes("--safe-mode");
const system = readFileSync(args[args.indexOf(claude ? "--append-system-prompt-file" : "--append-system-prompt") + 1], "utf8");
await new Promise((resolve) => setTimeout(resolve, ${options.delayMs ?? 0}));
const prose = ${JSON.stringify(PROSE)};
const language = system.includes("Brazilian Portuguese") ? "pt-BR" : "en-US";
const counter = ${JSON.stringify(path.join(dir, "count.txt"))};
const calls = Number(readFileSync(counter, "utf8")) + 1;
writeFileSync(counter, String(calls));
const a = messages(language).artifacts;
const p = prose[calls <= ${options.wrongFirst ?? 0} ? "en-US" : language];
const tag = (n, c) => "<<<BEGIN FILE: " + n + ">>>\\n" + c + "\\n" + p + "\\n<<<END FILE: " + n + ">>>";
let text;
if (system.includes("You describe the files")) {
	writeFileSync(${JSON.stringify(path.join(dir, "media-prompt.json"))}, JSON.stringify({ prompt: readFileSync(0, "utf8"), inline: process.env.PI_IDEA_REFINEMENT_INLINE_MEDIA }));
	if (${options.failMedia ?? false}) { process.stderr.write("synthetic crash"); process.exit(3); }
	text = a.mediaHeadings.join("\\n" + p + "\\n") + "\\n" + p;
} else if (system.includes("bootstrap artifacts")) text = ["DIRECTIVE.md","LEARNING.md","CRITERIA.md","DIAGNOSIS.md","METRICS.md","BACKLOG.md"].map((n) => tag(n, a.selectedPolicy + ": " + a.policies.OPTIMIZATION + "\\n" + a.tags.fact)).join("\\n");
else if (system.includes("iterative idea development")) text = [a.responseTitle, ...Object.values(a.responseSections).map((s) => "## " + s + "\\n" + p)].join("\\n");
else if (system.includes("combined evaluation")) text = tag("FEEDBACK.md", a.scores.processRigor + ": 80/100\\n" + a.scores.materialResult + ": 70/100\\n" + a.scores.overall + ": 74/100") + tag("LEARNING.md", a.tags.hypothesis) + tag("BACKLOG.md", "P0");
else if (system.includes("REPORT.md.")) { if (${options.failReport ?? false}) { process.stderr.write("synthetic crash"); process.exit(3); } text = a.reportHeadings.join("\\n" + p + "\\n") + "\\n" + p; }
else text = a.checklistHeadings.join("\\n" + p + "\\n") + "\\n" + p;
process.stdout.write(JSON.stringify(claude
	? { type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: text, total_cost_usd: 0.5, usage: { input_tokens: 1, output_tokens: 1 } }
	: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: { input: 1, output: 1, cost: { total: 0.5 } }, stopReason: "stop" } }) + "\\n");
`);
	await fs.chmod(script, 0o755);
	return { script, command: process.execPath, args: ["--experimental-strip-types", "--no-warnings", script] };
}

export async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "idea-refinement-i18n-"));
	try {
		await body(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}
