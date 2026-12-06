import { formatExtensionId, formatLocalEdit, type ConfirmLocalEditsCallback } from "@quarto-wizard/core";
import type { Decider } from "./decisions";
import { cancelled, InputNeededError } from "./errors";
import type { Output } from "./output";

interface LocalEditsContext {
	decider: Decider;
	interactive: boolean;
	output: Output;
}

/**
 * Builds the question that core asks before it replaces installed copies with local changes.
 * Core asks once, with every edited extension, and skips the question under `--force`.
 * Without a terminal, the run stops with exit code 3 and names `--force`.
 * In a terminal, the user is warned about each copy and asked once, and a refusal ends the command.
 *
 * @param context - Decider, interactivity and output of the command
 * @param cancelMessage - Message when the user declines the replacement
 * @returns The callback for `InstallOptions.confirmLocalEdits` and `UseOptions.confirmLocalEdits`
 */
export function confirmLocalEdits(context: LocalEditsContext, cancelMessage: string): ConfirmLocalEditsCallback {
	return async (edited) => {
		const described = edited.map(({ id, edits }) => ({
			name: formatExtensionId(id),
			files: edits.map(formatLocalEdit).join(", "),
		}));
		if (!context.interactive) {
			const list = described.map(({ name, files }) => `${name} (${files})`).join("; ");
			throw new InputNeededError(`Replacing the locally edited ${list}`, "--force");
		}
		for (const { name, files } of described) {
			context.output.warn(`${name} has local changes: ${files}.`);
		}
		const question = edited.length === 1 ? "Replace the edited copy?" : "Replace the edited copies?";
		if (!(await context.decider.confirm(question, "--force", { default: false }))) {
			throw cancelled(cancelMessage);
		}
		return true;
	};
}
