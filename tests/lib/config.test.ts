import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { parseConfig } from "../../plugins/idea-refinement/lib/config.ts";

const readJson = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));

export async function run(): Promise<void> {
	assert.deepEqual(parseConfig({}), { language: undefined, defaultLoops: 5, fallbackModels: [] });
	assert.deepEqual(parseConfig({ language: "pt", defaultLoops: "12", fallbackModels: " a/b , ,c" }), { language: "pt-BR", defaultLoops: 12, fallbackModels: ["a/b", "c"] });
	assert.deepEqual(parseConfig({ language: "xx", defaultLoops: "1001", fallbackModels: "none" }), { language: undefined, defaultLoops: 5, fallbackModels: [] });
	console.log("✓ options fall back to their defaults");

	const plugin = await readJson("plugins/idea-refinement/.claude-plugin/plugin.json");
	assert.equal(plugin.version, (await readJson("package.json")).version, "Claude Code users only get a release whose plugin version went up");
	assert.ok(Object.values(plugin.userConfig).every((option) => (option as { default?: unknown }).default !== undefined), "a skill receives the raw placeholder of an option without default");
	console.log("✓ package and plugin have the same version and every option has a default");
}
