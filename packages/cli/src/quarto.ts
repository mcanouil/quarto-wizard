import { execFile } from "node:child_process";
import * as os from "node:os";
import { findExecutable } from "./executables";
import type { CliIO } from "./io";

export interface RunOptions {
	shell: false;
	timeout: number;
	cwd: string;
}

/** Runs a program and resolves with its stdout. */
export type RunProgram = (file: string, args: string[], options: RunOptions) => Promise<string>;

export interface QuartoDetectorOptions {
	platform?: NodeJS.Platform;
	run?: RunProgram;
}

const VERSION_PATTERN = /^\d+(\.\d+)*(-[0-9A-Za-z.-]+)?$/;

const runProgram: RunProgram = (file, args, options) =>
	new Promise((resolve, reject) => {
		execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout) => {
			if (error) {
				reject(error);
			} else {
				resolve(stdout);
			}
		});
	});

/**
 * Returns a function that finds the Quarto version.
 * It runs `quarto --version` once, on the first call, with no shell, a 5 second timeout, the home directory as `cwd`,
 * and the first `quarto` in the absolute entries of `PATH`.
 * The function resolves with the version, or null when Quarto is not found or its output is not a version.
 */
export function createQuartoDetector(io: CliIO, options: QuartoDetectorOptions = {}): () => Promise<string | null> {
	const run = options.run ?? runProgram;
	const platform = options.platform ?? process.platform;
	let detection: Promise<string | null> | undefined;

	const detect = async (): Promise<string | null> => {
		const quarto = findExecutable("quarto", io.env, platform);
		if (quarto === null) {
			return null;
		}
		try {
			const version = (await run(quarto, ["--version"], { shell: false, timeout: 5000, cwd: os.homedir() })).trim();
			return VERSION_PATTERN.test(version) ? version : null;
		} catch {
			return null;
		}
	};

	return () => {
		detection ??= detect();
		return detection;
	};
}
