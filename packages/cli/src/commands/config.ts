import { resolveSettings, type Settings } from "../config/settings";
import { userConfigDir } from "../config/paths";
import { resolveToken } from "../config/token";
import { ExitCode } from "../exitCodes";
import type { CommandHandler } from "../main";
import * as path from "node:path";

export const configPathCommand: CommandHandler = async ({ io, output }) => {
	const file = path.join(userConfigDir(io.env, process.platform), "config.yml");
	output.result({ path: file }, () => file);
	return ExitCode.Success;
};

function settingsTable(settings: Settings): Record<string, { value: unknown; source: string }> {
	return {
		"registry.url": settings.registryUrl,
		"cache.ttlMinutes": settings.cacheTtlMinutes,
		"ask.confirmInstall": settings.confirmInstall,
		"trust.authors": {
			value: settings.trustedAuthors,
			source: settings.trustedAuthors.length > 0 ? "user" : "default",
		},
		"update.strategy": { value: settings.update.value.strategy, source: settings.update.source },
		"update.include": { value: settings.update.value.include, source: settings.update.source },
		"update.exclude": { value: settings.update.value.exclude, source: settings.update.source },
	};
}

export const configListCommand: CommandHandler = async ({ io, cwd, output }) => {
	const settings = resolveSettings(io, cwd);
	for (const warning of settings.warnings) {
		output.warn(warning);
	}
	const token = resolveToken(io);
	const table = settingsTable(settings);
	output.result({ settings: table, projectConfig: settings.projectConfigPath, tokenSource: token.source }, () => {
		const lines = Object.entries(table).map(
			([key, { value, source }]) => `${key} = ${JSON.stringify(value)} (${source})`,
		);
		lines.push(`project file: ${settings.projectConfigPath ?? "none"}`);
		lines.push(`token source: ${token.source}`);
		return lines.join("\n");
	});
	return ExitCode.Success;
};
