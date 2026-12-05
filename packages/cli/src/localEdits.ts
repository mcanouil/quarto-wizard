import { formatExtensionId, type ConfirmLocalEditsCallback } from "@quarto-wizard/core";
import type { Decider } from "./decisions";
import { cancelled, InputNeededError } from "./errors";
import type { Output } from "./output";

interface LocalEditsContext {
	decider: Decider;
	interactive: boolean;
	output: Output;
}

/**
 * Builds the question that core asks before it replaces an installed copy with local changes.
 * Core skips the question under `--force`.
 * Without a terminal, the run stops with exit code 3 and names `--force`.
 * In a terminal, the user is warned and asked, and a refusal ends the command.
 *
 * @param context - Decider, interactivity and output of the command
 * @param cancelMessage - Message when the user declines the replacement
 * @returns The callback for `InstallOptions.confirmLocalEdits` and `UseOptions.confirmLocalEdits`
 */
export function confirmLocalEdits(context: LocalEditsContext, cancelMessage: string): ConfirmLocalEditsCallback {
	return async (id, edits) => {
		const name = formatExtensionId(id);
		const files = edits.map((edit) => `${edit.path} (${edit.change})`).join(", ");
		if (!context.interactive) {
			throw new InputNeededError(`Replacing the locally edited ${name} (${files})`, "--force");
		}
		context.output.warn(`${name} has local changes: ${files}.`);
		if (!(await context.decider.confirm("Replace the edited copy?", "--force"))) {
			throw cancelled(cancelMessage);
		}
		return true;
	};
}
