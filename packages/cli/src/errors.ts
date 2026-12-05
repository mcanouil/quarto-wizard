import { QuartoWizardError, RateLimitError } from "@quarto-wizard/core";
import { ExitCode } from "./exitCodes";

/**
 * An error that the command-line tool reports to the user and turns into an exit code.
 */
export class CliError extends Error {
	constructor(
		message: string,
		readonly exitCode: number,
		readonly suggestion?: string,
		readonly code?: string,
	) {
		super(message);
		this.name = "CliError";
	}
}

/**
 * A decision has no answer in a non-interactive run.
 */
export class InputNeededError extends CliError {
	constructor(
		readonly decision: string,
		readonly flag: string,
	) {
		super(
			`${decision} needs an answer. Run in a terminal, or pass ${flag}.`,
			ExitCode.InputNeeded,
			`Pass ${flag}.`,
			"INPUT_NEEDED",
		);
		this.name = "InputNeededError";
	}
}

/**
 * Turns an error raised by core into a `CliError` with exit code 1, or 2 for a bad target folder, and leaves any other
 * error as it is.
 * A rate limit error also names the time when the limit resets, if GitHub gave it.
 */
export function toCliError(error: unknown): unknown {
	if (error instanceof CliError || !(error instanceof QuartoWizardError)) {
		return error;
	}
	let message = error.message;
	if (error instanceof RateLimitError && error.resetAt) {
		message = `${message} The limit resets at ${error.resetAt.toISOString()}.`;
	}
	const exitCode = error.code === "INVALID_TARGET_FOLDER" ? ExitCode.Usage : ExitCode.Error;
	return new CliError(message, exitCode, error.suggestion, error.code);
}

/** The message of an error, after `toCliError`. */
export function errorMessage(error: unknown): string {
	const converted = toCliError(error);
	return converted instanceof Error ? converted.message : String(converted);
}

/** The error for a command that the user stopped at a prompt. */
export function cancelled(message: string): CliError {
	return new CliError(message, ExitCode.Error, undefined, "CANCELLED");
}
