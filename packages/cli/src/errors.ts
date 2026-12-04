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
