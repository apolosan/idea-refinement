import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../../plugins/idea-refinement/cli.ts";
import { messages } from "../../plugins/idea-refinement/lib/i18n.ts";
import { assertMediaSupported, findAttachments, MAX_FILE_MB, prepareMedia } from "../../plugins/idea-refinement/lib/media.ts";
import type { Attachment, MediaKind } from "../../plugins/idea-refinement/lib/types.ts";
import { runIdeaRefinementResumeWorkflow, runIdeaRefinementWorkflow } from "../../plugins/idea-refinement/lib/workflow.ts";
import { withDir, writeAgent } from "./fake-agent.ts";

const t = messages("en-US");
const PNG = Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1");
const MP3 = Buffer.from("ID3rest", "latin1");
const CLAUDE = { image: true, pdf: true, audioVideo: false };
const GEMINI = { image: true, pdf: false, audioVideo: true };

/** Runs `body` with only the given fake tools on PATH. Each one is a shell script. */
async function withTools(dir: string, tools: Record<string, string>, body: () => Promise<void>): Promise<void> {
	const bin = path.join(dir, "bin");
	await fs.rm(bin, { recursive: true, force: true });
	await fs.mkdir(bin);
	for (const [name, script] of Object.entries(tools)) await fs.writeFile(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	const previous = process.env.PATH;
	process.env.PATH = bin;
	try {
		await body();
	} finally {
		process.env.PATH = previous;
	}
}

export async function run(): Promise<void> {
	await withDir(async (dir) => {
		const cwd = path.join(dir, "project");
		await fs.mkdir(path.join(cwd, "sub"), { recursive: true });
		const outside = path.join(dir, "Área de Trabalho");
		await fs.mkdir(outside);
		await fs.writeFile(path.join(cwd, "tela.png"), PNG);
		await fs.writeFile(path.join(cwd, "sub/tela nova.PNG"), PNG);
		await fs.writeFile(path.join(outside, "reunião de hoje.mp3"), MP3);
		await fs.writeFile(path.join(outside, "notas.md"), "# notas");
		await fs.writeFile(path.join(cwd, "README.md"), "# readme");
		const find = async (idea: string) => {
			const { attachments, missing } = await findAttachments(idea, cwd, t);
			return [...attachments.map(({ name }) => name), ...missing.map((name) => `?${name}`)];
		};

		assert.deepEqual(await find("um app para organizar receitas"), []);
		assert.deepEqual(await find("melhore este fluxo: tela.png."), ["tela.png"]);
		assert.deepEqual(await find("compare @tela.png e ./tela.png"), ["tela.png"]);
		assert.deepEqual(await find('veja "sub/tela nova.PNG" e o resto'), ["tela nova.PNG"]);
		assert.deepEqual(await find("veja sub/tela\\ nova.PNG"), ["tela nova.PNG"]);
		assert.deepEqual(await find("sub/tela nova.PNG"), ["tela nova.PNG"], "the whole text is a path with spaces");
		assert.deepEqual(await find(`ouça '${outside}/reunião de hoje.mp3'`), ["reunião de hoje.mp3"]);
		assert.deepEqual(await find(`Contexto (${cwd}/tela.png), ok`), ["tela.png"]);
		assert.deepEqual(await find("use nao-existe.mp4 aqui"), ["?nao-existe.mp4"]);
		assert.deepEqual(await find("melhore o README.md"), [], "project text files stay where they are");
		assert.deepEqual(await find("README.md"), ["README.md"]);
		assert.deepEqual(await find(`"${outside}/notas.md"`), ["notas.md"]);
		assert.deepEqual(await find("https://example.com/foto.png"), []);
		const home = await fs.mkdtemp(path.join(os.homedir(), ".idea-refinement-test-"));
		try {
			await fs.writeFile(path.join(home, "a.png"), PNG);
			assert.deepEqual(await find(`~/${path.basename(home)}/a.png`), ["a.png"]);
		} finally {
			await fs.rm(home, { recursive: true, force: true });
		}
		console.log("✓ attachments are found by name, path, quotes, escapes, @ and ~");

		await fs.writeFile(path.join(cwd, "falso.png"), "not an image");
		await assert.rejects(find("falso.png"), /does not match its extension/);
		await fs.writeFile(path.join(cwd, "grande.png"), PNG);
		await fs.truncate(path.join(cwd, "grande.png"), MAX_FILE_MB * 1024 * 1024 + 1);
		await assert.rejects(find("grande.png"), /larger than the 20 MB/);
		for (let i = 0; i < 11; i++) await fs.writeFile(path.join(cwd, `i${i}.png`), PNG);
		await assert.rejects(find(Array.from({ length: 11 }, (_, i) => `i${i}.png`).join(" ")), /At most 10/);
		console.log("✓ fake extensions, big files and too many files are refused");

		const one = (kind: MediaKind, name: string): Attachment[] => [{ path: path.join(cwd, "tela.png"), name, kind, mimeType: "x/y" }];
		await withTools(dir, {}, async () => {
			const check = (kind: MediaKind, support: typeof CLAUDE) => assertMediaSupported(one(kind, "f"), support, t);
			await check("image", CLAUDE);
			await check("pdf", CLAUDE);
			await check("audio", GEMINI);
			await check("video", GEMINI);
			await assert.rejects(check("image", { ...CLAUDE, image: false }), /does not accept images/);
			await assert.rejects(check("pdf", GEMINI), /pdftotext/);
			await assert.rejects(check("audio", CLAUDE), /whisper/);
			await assert.rejects(check("video", CLAUDE), /ffmpeg/);
		});
		console.log("✓ media without a path to the model stops before spending");

		const FFPROBE = `echo '{"format":{"duration":"100"},"streams":[{"codec_type":"video"},{"codec_type":"audio"}]}'`;
		const FFMPEG = 'for last; do :; done; dir="${last%/*}"; echo "$*" > "$dir/args.log"; echo x > "$dir/frame_01.jpg"; echo x > "$dir/frame_02.jpg"';
		const WHISPER = 'for last; do :; done; echo transcript > "$last/fala.txt"';
		const prepare = (attachments: Attachment[], support: typeof CLAUDE, folder: string) =>
			prepareMedia({ attachments, support, mediaDir: path.join(dir, folder), t, onConvert: () => {} });
		await withTools(dir, { ffprobe: FFPROBE, ffmpeg: FFMPEG }, async () => {
			const video = await prepare(one("video", "demo do produto.mp4"), CLAUDE, "m1");
			assert.deepEqual(video.readable[0].files.map((file) => path.basename(file)), ["frame_01.jpg", "frame_02.jpg"]);
			assert.match(video.warnings[0], /audio track .* was not transcribed/);
			assert.equal(path.basename(video.attachments[0].path), "01_demo_do_produto.mp4");
			assert.equal((await fs.stat(video.attachments[0].path)).mode & 0o777, 0o600);
			assert.match(await fs.readFile(path.join(dir, "m1/01_converted/args.log"), "utf8"), /fps=0\.2,/, "20 frames over the whole video");
		});
		await withTools(dir, { ffprobe: FFPROBE, ffmpeg: FFMPEG, whisper: WHISPER }, async () => {
			const both = await prepare([...one("video", "a.mp4"), ...one("audio", "b.mp3")], CLAUDE, "m2");
			assert.deepEqual(both.readable.map(({ files }) => files.map((file) => path.basename(file))), [["frame_01.jpg", "frame_02.jpg", "fala.txt"], ["fala.txt"]]);
			assert.deepEqual(both.warnings, []);
			const native = await prepare(one("audio", "b.mp3"), GEMINI, "m3");
			assert.equal(native.inline.length, 1);
			assert.equal(native.readable.length, 0);
		});
		await withTools(dir, { whisper: "exit 1" }, async () => {
			await assert.rejects(prepare(one("audio", "b.mp3"), CLAUDE, "m4"), /"whisper" could not process b\.mp3/);
		});
		console.log("✓ video becomes frames, audio becomes a transcript, and Gemini gets the file itself");

		const { attachments } = await findAttachments(`"${outside}/reunião de hoje.mp3" e tela.png`, cwd, t);
		const base = { cwd, idea: "Uma ideia com anexos", loops: 1, language: "pt-BR" as const, attachments, mediaSupport: GEMINI };
		await assert.rejects(runIdeaRefinementWorkflow({ ...base, invocation: await writeAgent(dir, { failMedia: true }) }), /synthetic crash/);
		const sent = JSON.parse(await fs.readFile(path.join(dir, "media-prompt.json"), "utf8"));
		assert.deepEqual(JSON.parse(sent.inline).map((item: { path: string; mimeType: string }) => [path.basename(item.path), item.mimeType]), [["01_reunião_de_hoje.mp3", "audio/mp3"]]);
		assert.match(sent.prompt, /02_tela\.png[\s\S]*Attached directly to this message, in this order: reunião de hoje\.mp3/);

		await fs.rm(path.join(outside, "reunião de hoje.mp3"));
		const resume = { cwd, finalLoopCount: 1, workaroundInstructions: "Siga.", mediaSupport: GEMINI };
		const events: string[] = [];
		const second = await runIdeaRefinementResumeWorkflow({ ...resume, sourceCallSpecifier: "1", invocation: await writeAgent(dir, { failReport: true }) }).catch((error) => error);
		assert.match(second.message, /synthetic crash/);
		const third = await runIdeaRefinementResumeWorkflow({
			...resume, sourceCallSpecifier: "2", invocation: await writeAgent(dir),
			onEvent: (event) => events.push(event.type === "stage_started" ? event.stageName! : event.type),
		});
		assert.equal(third.manifest.media?.status, "carried_forward");
		assert.ok(!events.includes("media"), "media is sent to the model only once");
		assert.match(await fs.readFile(path.join(third.callDir, "IDEA.md"), "utf8"), /## Arquivos anexados\n- reunião de hoje\.mp3\n- tela\.png/);
		assert.match(await fs.readFile(path.join(third.callDir, "MEDIA.md"), "utf8"), /^# Mídia anexada/);
		for (const attachment of third.manifest.attachments!) await fs.access(path.join(cwd, attachment.path));
		console.log("✓ media is described once, survives the original file and is inherited by a resume");

		const output: string[] = [];
		await fs.writeFile(path.join(cwd, "idea.md"), "olhe sumiu.png");
		const args = ["run", "--cwd", cwd, "--idea-file", "idea.md", "--lang", "en-US", "--loops", "1"];
		const deps = { print: (line: string) => output.push(line), invocation: await writeAgent(dir) };
		assert.equal(await main(args, deps), 1);
		assert.match(output.join("\n"), /File not found: sumiu\.png\n.*--ignore-missing/);
		assert.equal(await main([...args, "--ignore-missing"], deps), 0);
		console.log("✓ a missing file is reported and only skipped on request");
	});
}
