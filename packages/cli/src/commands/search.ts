import { pluralise, search } from "@quarto-wizard/core";
import { resolveSettings } from "../config/settings";
import { toCliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandHandler } from "../main";
import { registryOptions } from "../registry";

export const searchCommand: CommandHandler = async ({ io, cwd, args, output }) => {
	const query = String(args[0] ?? "");
	const settings = resolveSettings(io, cwd);
	for (const warning of settings.warnings) {
		output.warn(warning);
	}
	let entries;
	try {
		entries = await search(query, registryOptions(io, settings, output));
	} catch (error) {
		throw toCliError(error);
	}
	const results = entries.map((entry) => ({
		id: entry.id,
		title: entry.name,
		description: entry.description,
		latestVersion: entry.latestVersion,
		stars: entry.stars,
	}));
	output.result({ query, results }, () => {
		if (entries.length === 0) {
			return `No extensions match "${query}".`;
		}
		const lines = entries.map((entry) => {
			const description = entry.description ? `: ${entry.description}` : "";
			return `${entry.id} ${entry.latestVersion ?? "untagged"} (${pluralise(entry.stars, "star")})${description}`;
		});
		lines.push(pluralise(entries.length, "result"));
		return lines.join("\n");
	});
	return ExitCode.Success;
};
