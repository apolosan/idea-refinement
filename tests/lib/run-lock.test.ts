import assert from "node:assert/strict";
import { createIdeaRefinementExtension } from "../../index.ts";

/** A dialog that throws while collecting resume input must not leave the extension locked. */
export async function run(): Promise<void> {
	const commands = new Map<string, (args: string, ctx: any) => Promise<void>>();
	createIdeaRefinementExtension({
		analyzeFailedRunForResume: async () => { throw new Error("analysis reached"); },
		runIdeaRefinementResumeWorkflow: async () => { throw new Error("not used"); },
		runIdeaRefinementWorkflow: async () => { throw new Error("not used"); },
		runResponseValidatorCheck: async () => {},
	})({
		registerCommand: (name: string, options: any) => commands.set(name, options.handler),
		registerShortcut: () => {},
	} as any);

	const notifications: string[] = [];
	const ctx = {
		cwd: "/nowhere",
		hasUI: true,
		model: { provider: "p", id: "m" },
		isIdle: () => true,
		ui: {
			input: async () => { throw new Error("dialog failed"); },
			notify: (message: string) => notifications.push(message),
		},
	};
	const resume = commands.get("idea-refine-resume")!;
	await assert.rejects(resume("", ctx), /dialog failed/);
	await resume("1", ctx);
	assert.ok(notifications.some((message) => message.includes("analysis reached")), notifications.join(" | "));
	console.log("✓ a failed dialog releases the run lock");
}
