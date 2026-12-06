import { execFile } from "node:child_process";
import type { ValidateQuartoVersionCallback } from "@quarto-wizard/core";
import * as semver from "semver";
import type { Decider } from "./decisions";
import { InputNeededError } from "./errors";
import { childProcessCwd, findExecutable } from "./executables";
import type { CliIO } from "./io";
import type { Output } from "./output";

export interface RunOptions {
	shell: false;
	timeout: number;
	cwd: string;
}

/** Builds the Quarto detection of a run; commands take it as a dependency so tests can replace it. */
export type QuartoDetectorFactory = (io: CliIO) => () => Promise<string | null>;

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
 * It runs `quarto --version` once, on the first call, with no shell, a 5 second timeout, the home directory as `cwd`
 * (the temporary folder when the home folder does not exist),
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
			const version = (
				await run(quarto, ["--version"], { shell: false, timeout: 5000, cwd: childProcessCwd() })
			).trim();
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

export interface QuartoCheckContext {
	detectQuarto: () => Promise<string | null>;
	output: Output;
	decider: Decider;
	interactive: boolean;
	/** True under `--ignore-quarto-version`: every requirement passes and Quarto is never run. */
	ignore: boolean;
	/** What the command does with the extension, for the question. */
	action: "Install" | "Update";
}

/**
 * Builds the `validateQuartoVersion` callback of core.
 * A requirement passes, with one warning, when Quarto is not found or its version cannot be compared.
 * A requirement that Quarto does not satisfy asks in a terminal, and stops the run with exit code 3
 * and `--ignore-quarto-version` without one.
 * A requirement that the user accepted is not asked again in the same run.
 */
export function createQuartoVersionCheck(context: QuartoCheckContext): ValidateQuartoVersionCallback {
	let warnedNoQuarto = false;
	const accepted = new Set<string>();
	return async (required) => {
		if (context.ignore) {
			return true;
		}
		const found = await context.detectQuarto();
		if (found === null) {
			if (!warnedNoQuarto) {
				context.output.warn("Quarto was not found, so the check of quarto-required was skipped.");
				warnedNoQuarto = true;
			}
			return true;
		}
		const version = semver.coerce(found)?.version;
		if (!version || !semver.validRange(required)) {
			context.output.warn(
				`Cannot compare Quarto ${found} with quarto-required "${required}", so the check was skipped.`,
			);
			return true;
		}
		if (semver.satisfies(version, required)) {
			return true;
		}
		if (!context.interactive) {
			throw new InputNeededError(
				`${context.action === "Install" ? "Installing" : "Updating"} for Quarto ${required} (found ${found})`,
				"--ignore-quarto-version",
			);
		}
		if (accepted.has(required)) {
			return true;
		}
		const proceed = await context.decider.confirm(
			`This extension needs Quarto ${required}, and Quarto ${found} is installed. ${context.action} it anyway?`,
			"--ignore-quarto-version",
		);
		if (proceed) {
			accepted.add(required);
		}
		return proceed;
	};
}
