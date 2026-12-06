import {
	findInstalledExtension,
	findProjectRoot,
	lookupRegistryEntry,
	parseExtensionId,
	type ExtensionId,
	type Registry,
	type RegistryEntry,
} from "@quarto-wizard/core";
import { loadSettings } from "../config/settings";
import { CliError, errorMessage, toCliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandHandler } from "../main";
import { readRegistry } from "../registry";
import { toListItem, type ListItem } from "./list";

function findEntry(registry: Registry, id: string): RegistryEntry | null {
	if (id.includes("/")) {
		return lookupRegistryEntry(registry, id);
	}
	const wanted = id.toLowerCase();
	const matches = Object.keys(registry)
		.filter((key) => key.split("/")[1]?.toLowerCase() === wanted)
		.sort((a, b) => a.localeCompare(b));
	if (matches.length > 1) {
		throw new CliError(
			`Several extensions are named "${id}": ${matches.join(", ")}`,
			ExitCode.Error,
			'Use "owner/name" to choose one.',
			"AMBIGUOUS_NAME",
		);
	}
	return matches.length === 1 ? lookupRegistryEntry(registry, matches[0]) : null;
}

function registryLines(entry: RegistryEntry): string[] {
	return [
		`registry: ${entry.id}`,
		`  latest version: ${entry.latestVersion ?? "untagged"}`,
		`  description: ${entry.description ?? "none"}`,
		`  stars: ${entry.stars}`,
		`  licence: ${entry.licence ?? "none"}`,
		`  url: ${entry.htmlUrl}`,
	];
}

function installedLines(item: ListItem): string[] {
	return [
		`installed: ${item.id}`,
		`  version: ${item.version}`,
		`  source: ${item.source ?? "unknown"}`,
		`  path: ${item.path}`,
	];
}

export const infoCommand: CommandHandler = async ({ io, cwd, args, output }) => {
	const id = String(args[0] ?? "").trim();
	let parsedId: ExtensionId;
	try {
		parsedId = parseExtensionId(id);
	} catch (error) {
		throw new CliError(`Invalid extension id "${id}": ${errorMessage(error)}`, ExitCode.Usage, undefined, "USAGE");
	}
	const settings = loadSettings(io, cwd, output);
	const registry = await readRegistry(io, settings, output);
	const entry = findEntry(registry, id);

	let installed: ListItem | null = null;
	try {
		const projectDir = findProjectRoot(cwd);
		const found =
			(await findInstalledExtension(projectDir, parsedId)) ??
			(entry ? await findInstalledExtension(projectDir, parseExtensionId(entry.id)) : null);
		installed = found ? toListItem(found) : null;
	} catch (error) {
		throw toCliError(error);
	}

	if (!entry && !installed) {
		throw new CliError(
			`No extension "${id}" in the registry or in the project.`,
			ExitCode.Error,
			"Run quarto-wizard search to find one.",
			"NOT_FOUND",
		);
	}
	output.result({ id: entry ? entry.id : id, registry: entry, installed }, () =>
		[
			...(entry ? registryLines(entry) : ["registry: not listed"]),
			...(installed ? installedLines(installed) : ["installed: no"]),
		].join("\n"),
	);
	return ExitCode.Success;
};
