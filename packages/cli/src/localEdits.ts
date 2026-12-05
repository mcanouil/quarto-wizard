import { formatExtensionId, LocalEditsError } from "@quarto-wizard/core";
import type { Decider } from "./decisions";
import { cancelled, InputNeededError } from "./errors";
import type { Output } from "./output";

interface LocalEditsContext {
	decider: Decider;
	interactive: boolean;
	output: Output;
}

/**
 * Runs an install step, and handles an installed copy that was edited locally.
 * Without `--force`, a terminal asks before it replaces the copy, and other runs stop with exit code 3.
 *
 * @param attempt - The install step, which takes the value of `force`
 * @param force - True when the user passed `--force`
 * @param context - Decider, interactivity and output of the command
 * @param cancelMessage - Message when the user declines the replacement
 */
export async function withLocalEditsPrompt<T>(
	attempt: (force: boolean) => Promise<T>,
	force: boolean,
	context: LocalEditsContext,
	cancelMessage: string,
): Promise<T> {
	try {
		return await attempt(force);
	} catch (error) {
		if (!(error instanceof LocalEditsError) || force) {
			throw error;
		}
		const id = formatExtensionId(error.extensionId);
		const files = error.edits.map((edit) => `${edit.path} (${edit.change})`).join(", ");
		if (!context.interactive) {
			throw new InputNeededError(`Replacing the locally edited ${id} (${files})`, "--force");
		}
		context.output.warn(`${id} has local changes: ${files}.`);
		if (!(await context.decider.confirm("Replace the edited copy?", "--force"))) {
			throw cancelled(cancelMessage);
		}
		return attempt(true);
	}
}
