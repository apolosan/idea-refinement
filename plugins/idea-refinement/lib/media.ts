import { execFile } from "node:child_process";
import { promises as fs, constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Messages } from "./i18n.ts";

/** Set only for the media stage: files the Pi guard adds to a Google request, which Pi itself cannot send. */
export const INLINE_MEDIA_ENV = "PI_IDEA_REFINEMENT_INLINE_MEDIA";

export const MAX_FILE_MB = 20;
export const MAX_FILES = 10;
const MAX_FRAMES = 20;
const CONVERSION_TIMEOUT_MS = 30 * 60_000;

export type MediaKind = "image" | "pdf" | "text" | "audio" | "video";

export interface Attachment {
	path: string;
	name: string;
	kind: MediaKind;
	mimeType: string;
}

/** What the agent CLI and the chosen model take without conversion. Text is always accepted. */
export interface MediaSupport {
	image: boolean;
	pdf: boolean;
	audioVideo: boolean;
}

const has = (offset: number, ...texts: string[]) => (head: Buffer) =>
	texts.some((text) => head.subarray(offset, offset + text.length).toString("latin1") === text);
const riff = (format: string) => (head: Buffer) => has(0, "RIFF")(head) && has(8, format)(head);
const mpegFrame = (head: Buffer) => head[0] === 0xff && (head[1]! & 0xe0) === 0xe0;
const isText = (head: Buffer) => !head.includes(0);
const isMp4 = has(4, "ftyp");
const isMatroska = has(0, "\x1a\x45\xdf\xa3");

const TYPES: Record<string, [kind: MediaKind, mimeType: string, matches: (head: Buffer) => boolean]> = {
	png: ["image", "image/png", has(0, "\x89PNG")],
	jpg: ["image", "image/jpeg", has(0, "\xff\xd8\xff")],
	jpeg: ["image", "image/jpeg", has(0, "\xff\xd8\xff")],
	gif: ["image", "image/gif", has(0, "GIF8")],
	webp: ["image", "image/webp", riff("WEBP")],
	pdf: ["pdf", "application/pdf", has(0, "%PDF")],
	txt: ["text", "text/plain", isText],
	md: ["text", "text/markdown", isText],
	markdown: ["text", "text/markdown", isText],
	mp3: ["audio", "audio/mp3", (head) => has(0, "ID3")(head) || mpegFrame(head)],
	wav: ["audio", "audio/wav", riff("WAVE")],
	ogg: ["audio", "audio/ogg", has(0, "OggS")],
	opus: ["audio", "audio/ogg", has(0, "OggS")],
	flac: ["audio", "audio/flac", has(0, "fLaC")],
	aac: ["audio", "audio/aac", mpegFrame],
	m4a: ["audio", "audio/mp4", isMp4],
	mp4: ["video", "video/mp4", isMp4],
	m4v: ["video", "video/mp4", isMp4],
	mov: ["video", "video/quicktime", has(4, "ftyp", "moov", "wide", "mdat")],
	webm: ["video", "video/webm", isMatroska],
	mkv: ["video", "video/x-matroska", isMatroska],
	avi: ["video", "video/x-msvideo", riff("AVI ")],
};

const EXTENSION = `\\.(?:${Object.keys(TYPES).join("|")})`;
const REFERENCE_RE = new RegExp([
	`"([^"\\n]+${EXTENSION})"`,
	`'([^'\\n]+${EXTENSION})'`,
	`\`([^\`\\n]+${EXTENSION})\``,
	`((?:\\\\.|[^\\s"'\`<>()\\[\\]|*?])+${EXTENSION})(?![\\p{L}\\p{N}_/-])`,
].join("|"), "giu");

function resolveReference(cwd: string, reference: string): string {
	const plain = reference.replace(/^@/, "").replace(/^file:\/\//, "");
	return plain.startsWith("~/") ? path.join(os.homedir(), plain.slice(2)) : path.resolve(cwd, plain);
}

async function isFile(filePath: string): Promise<boolean> {
	return fs.stat(filePath).then((stat) => stat.isFile(), () => false);
}

function typeOf(filePath: string) {
	return TYPES[path.extname(filePath).slice(1).toLowerCase()];
}

/**
 * Files named in the idea: a name, a path, quoted, escaped, with ~ or @, or the whole text.
 * `missing` lists what looks like media but does not exist, so the host can ask before going on.
 */
export async function findAttachments(idea: string, cwd: string, t: Messages): Promise<{ attachments: Attachment[]; missing: string[] }> {
	const whole = idea.trim();
	const isWholeFile = !whole.includes("\n") && typeOf(whole) !== undefined && await isFile(resolveReference(cwd, whole));
	const references = isWholeFile
		? [whole]
		: [...idea.matchAll(REFERENCE_RE)].map((match) => match[1] ?? match[2] ?? match[3] ?? match[4]!.replace(/\\(.)/g, "$1"));

	const attachments = new Map<string, Attachment>();
	const missing = new Set<string>();
	for (const reference of references) {
		const filePath = resolveReference(cwd, reference);
		const type = typeOf(filePath);
		if (!type) continue;
		const [kind, mimeType, matches] = type;
		const inProject = !path.relative(cwd, filePath).startsWith("..");
		// "improve README.md" is not an attachment: the agents already read text files of the project.
		if (kind === "text" && !isWholeFile && inProject) continue;
		if (!await isFile(filePath)) {
			if (kind !== "text" && !/^https?:/i.test(reference)) missing.add(reference);
			continue;
		}
		const name = path.basename(filePath);
		const handle = await fs.open(filePath);
		try {
			if ((await handle.stat()).size > MAX_FILE_MB * 1024 * 1024) throw new Error(t.media.tooLarge(name, MAX_FILE_MB));
			const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
			if (!matches(buffer.subarray(0, bytesRead))) throw new Error(t.media.typeMismatch(name));
		} finally {
			await handle.close();
		}
		attachments.set(filePath, { path: filePath, name, kind, mimeType });
	}
	if (attachments.size > MAX_FILES) throw new Error(t.media.tooMany(MAX_FILES));
	return { attachments: [...attachments.values()], missing: [...missing] };
}

async function hasTool(name: string): Promise<boolean> {
	const names = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`] : [name];
	for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!directory) continue;
		for (const file of names) {
			if (await fs.access(path.join(directory, file), fsConstants.X_OK).then(() => true, () => false)) return true;
		}
	}
	return false;
}

const runFile = promisify(execFile);

async function convert(t: Messages, name: string, tool: string, args: string[]): Promise<string> {
	try {
		return (await runFile(tool, args, { timeout: CONVERSION_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout;
	} catch (error) {
		console.error(`[idea-refinement] ${tool} failed:`, error);
		throw new Error(t.media.conversionFailed(name, tool));
	}
}

/** Throws when some attachment has no way to reach the model. Runs before anything is created or spent. */
export async function assertMediaSupported(attachments: Attachment[], support: MediaSupport, t: Messages): Promise<void> {
	for (const { kind, name } of attachments) {
		if (kind === "image" && !support.image) throw new Error(t.media.imageUnsupported(name));
		if (kind === "pdf" && !support.pdf && !await hasTool("pdftotext")) throw new Error(t.media.pdfUnsupported(name));
		if (kind === "audio" && !support.audioVideo && !await hasTool("whisper")) throw new Error(t.media.audioUnsupported(name));
		if (kind === "video" && !support.audioVideo && !(support.image && await hasTool("ffmpeg") && await hasTool("ffprobe"))) {
			throw new Error(t.media.videoUnsupported(name));
		}
	}
}

export interface PreparedMedia {
	/** The user's files as copied into the run folder. */
	attachments: Attachment[];
	/** Files the agent opens with its read tool, by attachment name. */
	readable: Array<{ name: string; files: string[] }>;
	/** Files sent inside the request. */
	inline: Attachment[];
	warnings: string[];
}

async function extractFrames(t: Messages, source: Attachment, outDir: string): Promise<{ files: string[]; hasAudio: boolean }> {
	const probe = JSON.parse(await convert(t, source.name, "ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", source.path])) as {
		format?: { duration?: string };
		streams?: Array<{ codec_type?: string }>;
	};
	const duration = Number(probe.format?.duration) || 0;
	const rate = duration > MAX_FRAMES ? MAX_FRAMES / duration : 1;
	await convert(t, source.name, "ffmpeg", [
		"-nostdin", "-v", "error", "-i", source.path, "-vf", `fps=${rate},scale='min(1280,iw)':-2`, "-frames:v", String(MAX_FRAMES), path.join(outDir, "frame_%02d.jpg"),
	]);
	return {
		files: (await fs.readdir(outDir)).filter((file) => file.startsWith("frame_")).sort().map((file) => path.join(outDir, file)),
		hasAudio: probe.streams?.some((stream) => stream.codec_type === "audio") ?? false,
	};
}

async function transcribe(t: Messages, source: Attachment, outDir: string): Promise<string[]> {
	await convert(t, source.name, "whisper", [source.path, "--output_format", "txt", "--output_dir", outDir]);
	return (await fs.readdir(outDir)).filter((file) => file.endsWith(".txt")).map((file) => path.join(outDir, file));
}

/** Copies the attachments into `mediaDir` and converts what the model cannot take as is. Originals are never changed. */
export async function prepareMedia(options: {
	attachments: Attachment[];
	support: MediaSupport;
	mediaDir: string;
	t: Messages;
	onConvert: (name: string) => void;
}): Promise<PreparedMedia> {
	const { attachments, support, mediaDir, t, onConvert } = options;
	const result: PreparedMedia = { attachments: [], readable: [], inline: [], warnings: [] };
	await fs.mkdir(mediaDir, { recursive: true, mode: 0o700 });
	for (const [index, attachment] of attachments.entries()) {
		const { name, kind } = attachment;
		const number = String(index + 1).padStart(2, "0");
		const safeName = name.normalize("NFC").replace(/^\d{2}_/, "").replace(/[^\p{L}\p{N}._-]+/gu, "_");
		const copy = { ...attachment, path: path.join(mediaDir, `${number}_${safeName}`) };
		await fs.copyFile(attachment.path, copy.path);
		await fs.chmod(copy.path, 0o600);
		result.attachments.push(copy);

		if ((kind === "audio" || kind === "video") && support.audioVideo) {
			result.inline.push(copy);
			continue;
		}
		if (kind === "text" || kind === "image" || (kind === "pdf" && support.pdf)) {
			result.readable.push({ name, files: [copy.path] });
			continue;
		}

		onConvert(name);
		const outDir = path.join(mediaDir, `${number}_converted`);
		await fs.mkdir(outDir, { mode: 0o700 });
		if (kind === "pdf") {
			const textPath = path.join(outDir, "text.txt");
			await convert(t, name, "pdftotext", ["-layout", copy.path, textPath]);
			result.readable.push({ name, files: [textPath] });
		} else if (kind === "audio") {
			result.readable.push({ name, files: await transcribe(t, copy, outDir) });
		} else {
			const { files, hasAudio } = await extractFrames(t, copy, outDir);
			if (hasAudio && await hasTool("whisper")) files.push(...await transcribe(t, copy, outDir));
			else if (hasAudio) result.warnings.push(t.media.audioTrackSkipped(name));
			result.readable.push({ name, files });
		}
	}
	return result;
}
