import {
	findEmbeddingParent,
	findInstalledExtension,
	findProjectRoot,
	formatExtensionId,
	pluralise,
	remove,
	toRelativePosixPath,
	type InstalledExtension,
} from "@quarto-wizard/core";
import { cancelled, CliError, errorMessage, InputNeededError, parseIdArgument } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandHandler } from "../main";

interface RemovedItem {
	id: string;
	path: string;
}

interface FailedItem {
	id: string;
	error: string;
}

export const removeCommand: CommandHandler = async ({ io, cwd, args, options, output, decider, interactive }) => {
	const inputs = (args[0] as string[])
		.map((input) => input.trim())
		.map((input) => ({ input, id: parseIdArgument(input, "extension id") }));
	const yes = options.yes === true;
	const projectDir = findProjectRoot(cwd);
	io.interrupt.arm();

	const failed: FailedItem[] = [];
	const targets: InstalledExtension[] = [];
	for (const { input, id } of inputs) {
		try {
			const extension = await findInstalledExtension(projectDir, id, { includeInvalid: true });
			if (extension) {
				if (!targets.some((target) => target.directory === extension.directory)) {
					targets.push(extension);
				}
				continue;
			}
			const parent = await findEmbeddingParent(projectDir, id);
			failed.push({
				id: input,
				error: parent
					? `${input} is embedded in ${formatExtensionId(parent.id)}, so only removing or updating ${formatExtensionId(parent.id)} changes it.`
					: `Extension not found: ${input}. Run "list" to see the installed extensions.`,
			});
		} catch (error) {
			failed.push({ id: input, error: errorMessage(error) });
		}
	}

	if (targets.length > 0 && !yes) {
		const question = `Removing ${pluralise(targets.length, "extension")}`;
		if (!interactive) {
			throw new InputNeededError(question, "--yes");
		}
		const names = targets.map((target) => formatExtensionId(target.id)).join(", ");
		const confirmed = await decider.confirm(
			`Remove ${names}? This deletes the folders, local edits included.`,
			"--yes",
			{ default: false },
		);
		if (!confirmed) {
			throw cancelled("Removal cancelled.");
		}
	}

	const removed: RemovedItem[] = [];
	for (const extension of targets) {
		if (io.interrupt.signal.aborted) {
			break;
		}
		const id = formatExtensionId(extension.id);
		try {
			await remove(extension, { projectDir });
			removed.push({ id, path: toRelativePosixPath(projectDir, extension.directory) });
		} catch (error) {
			failed.push({ id, error: errorMessage(error) });
		}
	}

	if (removed.length === 0) {
		throw new CliError(
			failed.map((item) => (failed.length === 1 ? item.error : `${item.id}: ${item.error}`)).join("\n"),
			ExitCode.Error,
			undefined,
			"REMOVE_FAILED",
		);
	}

	if (!output.json) {
		for (const item of failed) {
			output.warn(`Could not remove ${item.id}: ${item.error}`);
		}
	}
	output.result({ removed, failed }, () => removed.map((item) => `Removed ${item.id} from ${item.path}`).join("\n"));
	return failed.length > 0 ? ExitCode.PartialFailure : ExitCode.Success;
};
