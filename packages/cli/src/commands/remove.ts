import * as path from "node:path";
import {
	discoverInstalledExtensions,
	discoverProjectDirs,
	findInstalledExtension,
	findProjectRoot,
	formatExtensionId,
	isSameExtensionId,
	parseExtensionId,
	pluralise,
	remove,
	type ExtensionId,
	type InstalledExtension,
} from "@quarto-wizard/core";
import { CliError, InputNeededError, toCliError } from "../errors";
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

function messageOf(error: unknown): string {
	const converted = toCliError(error);
	return converted instanceof Error ? converted.message : String(converted);
}

/** The installed extension that embeds `id`, or null when no installed extension embeds it. */
async function findEmbeddingParent(projectDir: string, id: ExtensionId): Promise<ExtensionId | null> {
	const parents = discoverProjectDirs(projectDir, { maxDepth: 0 }).filter((project) => project.embeddedIn);
	for (const parent of parents) {
		const children = await discoverInstalledExtensions(parent.directory);
		if (children.some((child) => (id.owner ? isSameExtensionId(child.id, id) : child.id.name === id.name))) {
			return parent.embeddedIn!.id;
		}
	}
	return null;
}

export const removeCommand: CommandHandler = async ({ io, cwd, args, options, output, decider, interactive }) => {
	const inputs = (args[0] as string[]).map((input) => input.trim());
	const yes = options.yes === true;
	const projectDir = findProjectRoot(cwd);
	io.interrupt.arm();

	const failed: FailedItem[] = [];
	const targets: { input: string; extension: InstalledExtension }[] = [];
	for (const input of inputs) {
		try {
			const id = parseExtensionId(input);
			const extension = await findInstalledExtension(projectDir, id);
			if (extension) {
				if (!targets.some((target) => target.extension.directory === extension.directory)) {
					targets.push({ input, extension });
				}
				continue;
			}
			const parent = await findEmbeddingParent(projectDir, id);
			failed.push({
				id: input,
				error: parent
					? `${input} is embedded in ${formatExtensionId(parent)}, so only removing or updating ${formatExtensionId(parent)} changes it.`
					: `Extension not found: ${input}. Run "list" to see the installed extensions.`,
			});
		} catch (error) {
			failed.push({ id: input, error: messageOf(error) });
		}
	}

	if (targets.length > 0 && !yes) {
		const question = `Removing ${pluralise(targets.length, "extension")}`;
		if (!interactive) {
			throw new InputNeededError(question, "--yes");
		}
		const names = targets.map((target) => formatExtensionId(target.extension.id)).join(", ");
		const confirmed = await decider.confirm(
			`Remove ${names}? This deletes the folders, local edits included.`,
			"--yes",
		);
		if (!confirmed) {
			throw new CliError("Removal cancelled.", ExitCode.Error, undefined, "CANCELLED");
		}
	}

	const removed: RemovedItem[] = [];
	for (const { extension } of targets) {
		const id = formatExtensionId(extension.id);
		try {
			await remove(extension.id, { projectDir });
			removed.push({ id, path: path.relative(projectDir, extension.directory) });
		} catch (error) {
			failed.push({ id, error: messageOf(error) });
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
