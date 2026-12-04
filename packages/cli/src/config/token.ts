import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveEnvToken, type TokenSource } from "@quarto-wizard/core";
import type { CliIO } from "../io";

export interface ResolvedToken {
	token?: string;
	source: TokenSource | "gh" | "none";
}

/**
 * First `gh` (`gh.exe` on Windows) in the absolute entries of `PATH`.
 * A relative entry, an empty entry or `.` is skipped, so a `gh` planted in a cloned repository never runs.
 */
export function findGh(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
	const name = platform === "win32" ? "gh.exe" : "gh";
	const isAbsolute = platform === "win32" ? path.win32.isAbsolute : path.posix.isAbsolute;
	const delimiter = platform === "win32" ? ";" : path.delimiter;
	for (const entry of (env.PATH ?? env.Path ?? "").split(delimiter)) {
		if (entry === "" || entry === "." || !isAbsolute(entry)) {
			continue;
		}
		const candidate = path.join(entry, name);
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}
	return null;
}

function defaultRunGh(io: CliIO): string | null {
	const gh = findGh(io.env, process.platform);
	if (gh === null) {
		return null;
	}
	try {
		return execFileSync(gh, ["auth", "token", "--hostname", "github.com"], {
			shell: false,
			timeout: 5000,
			cwd: os.homedir(),
			stdio: ["ignore", "pipe", "ignore"],
			encoding: "utf8",
		});
	} catch {
		return null;
	}
}

/**
 * Resolves the GitHub token: `QUARTO_WIZARD_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, then `gh auth token`.
 * It is lazy: a command calls it just before its first network request.
 * `gh` does not run when an environment token is set.
 */
export function resolveToken(io: CliIO, runGh: () => string | null = () => defaultRunGh(io)): ResolvedToken {
	const fromEnv = resolveEnvToken(io.env);
	if (fromEnv) {
		return fromEnv;
	}
	const token = runGh()?.trim();
	return token ? { token, source: "gh" } : { source: "none" };
}
