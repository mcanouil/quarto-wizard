import * as fs from "node:fs";
import * as path from "node:path";

/**
 * First `<name>` (`<name>.exe` on Windows) in the absolute entries of `PATH`.
 * A relative entry, an empty entry or `.` is skipped, so a program planted in a cloned repository never runs.
 * On Windows an absolute entry starts with a drive letter or a UNC root: `\tools` alone names a folder on the drive
 * of the current folder, which can be a cloned repository.
 * A candidate that is not a file, or that cannot run on POSIX, is skipped and the search goes on.
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
	const file = platform === "win32" ? `${name}.exe` : name;
	const isAbsolute = platform === "win32" ? isWin32FullPath : path.posix.isAbsolute;
	const delimiter = platform === "win32" ? ";" : path.delimiter;
	for (const entry of (env.PATH ?? env.Path ?? "").split(delimiter)) {
		if (entry === "" || entry === "." || !isAbsolute(entry)) {
			continue;
		}
		const candidate = path.join(entry, file);
		if (isRunnable(candidate, platform)) {
			return candidate;
		}
	}
	return null;
}

function isWin32FullPath(entry: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(entry) || /^[\\/]{2}[^\\/]/.test(entry);
}

function isRunnable(candidate: string, platform: NodeJS.Platform): boolean {
	try {
		if (!fs.statSync(candidate).isFile()) {
			return false;
		}
		if (platform !== "win32") {
			fs.accessSync(candidate, fs.constants.X_OK);
		}
		return true;
	} catch {
		return false;
	}
}
