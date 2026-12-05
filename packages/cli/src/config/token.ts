import { execFileSync } from "node:child_process";
import * as os from "node:os";
import { resolveEnvToken, type TokenSource } from "@quarto-wizard/core";
import { findExecutable } from "../executables";
import type { CliIO } from "../io";

export interface ResolvedToken {
	token?: string;
	source: TokenSource | "gh" | "none";
}

function defaultRunGh(io: CliIO): string | null {
	const gh = findExecutable("gh", io.env, process.platform);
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
