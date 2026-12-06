import { checkbox, confirm, select } from "@inquirer/prompts";
import { CliError, InputNeededError } from "./errors";
import { ExitCode } from "./exitCodes";
import type { CliIO } from "./io";

export type TrustAnswer = "once" | "always" | "no";

/** Options of a yes or no question. */
export interface ConfirmOptions {
	/** The answer that Enter gives. Without it, Enter answers yes. */
	default?: boolean;
}

/**
 * Answers the decisions of a command.
 * Each decision names the flag that answers it, so a non-interactive run can say which flag to pass.
 * Callers check their flags before they ask.
 */
export interface Decider {
	confirm(question: string, flag: string, options?: ConfirmOptions): Promise<boolean>;
	select<T>(question: string, choices: { name: string; value: T }[], flag: string): Promise<T[]>;
	/** `always` is false when remembering the author would trust too much, such as every URL on a host. */
	trust(author: string, options?: { always: boolean }): Promise<TrustAnswer>;
}

const nonInteractive: Decider = {
	confirm: async (question, flag) => {
		throw new InputNeededError(question, flag);
	},
	select: async (question, _choices, flag) => {
		throw new InputNeededError(question, flag);
	},
	trust: async (author) => {
		throw new InputNeededError(`Trust of the author "${author}"`, "--trust");
	},
};

function isPromptCancel(error: unknown): boolean {
	return error instanceof Error && (error.name === "ExitPromptError" || error.name === "AbortPromptError");
}

export function createDecider(io: CliIO, interactive: boolean): Decider {
	if (!interactive) {
		return nonInteractive;
	}

	const context = { input: io.stdin, output: io.stderr, signal: io.interrupt.signal };

	const ask = async <T>(prompt: () => Promise<T>): Promise<T> => {
		try {
			return await prompt();
		} catch (error) {
			if (isPromptCancel(error)) {
				throw new CliError("Cancelled.", io.interrupt.exitCode() ?? ExitCode.Interrupted, undefined, "CANCELLED");
			}
			throw error;
		}
	};

	return {
		confirm: (question, _flag, options = {}) =>
			ask(() =>
				confirm({ message: question, ...(options.default === undefined ? {} : { default: options.default }) }, context),
			),
		select: (question, choices) => ask(() => checkbox({ message: question, choices }, context)),
		trust: (author, options = { always: true }) =>
			ask(() =>
				select<TrustAnswer>(
					{
						message: `Trust extensions by "${author}"?`,
						choices: [
							{ name: "Yes, this time", value: "once" },
							...(options.always ? [{ name: "Yes, and remember this author", value: "always" as const }] : []),
							{ name: "No", value: "no" },
						],
					},
					context,
				),
			),
	};
}
