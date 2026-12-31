export function posixJobControlSupported(): boolean {
	// SIGSTOP/SIGCONT for cooperative pause/resume of child processes are POSIX semantics.
	// Windows (and some embedded targets) do not implement them for Node child processes.
	return process.platform !== "win32";
}

/**
 * Returns true if the terminal likely supports Unicode box-drawing and symbols.
 * Checks TERM and LC_ALL/LC_CTYPE for known Unicode-capable values.
 */
export function shouldUseUnicode(): boolean {
	const term = (process.env.TERM ?? "").toLowerCase();
	const lcAll = (process.env.LC_ALL ?? process.env.LC_CTYPE ?? "").toLowerCase();

	// Known non-Unicode terminals
	if (term === "dumb" || term === "vt100" || term === "vt52") return false;

	// Known Unicode-capable terminals
	const unicodeTermPrefixes = ["xterm", "screen", "tmux", "rxvt", "alacritty", "kitty", "wezterm", "foot", "st-"];
	for (const prefix of unicodeTermPrefixes) {
		if (term.startsWith(prefix)) return true;
	}

	// Locale indicates UTF-8
	if (lcAll.includes("utf-8") || lcAll.includes("utf8")) return true;

	// Default: assume Unicode support on modern terminals
	return true;
}
