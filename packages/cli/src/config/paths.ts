import * as os from "node:os";
import * as path from "node:path";

/**
 * Folder of the user configuration and state files.
 * `XDG_CONFIG_HOME` applies on every platform when it is set.
 * Otherwise Windows uses `%APPDATA%` and every other platform uses `~/.config`.
 */
export function userConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
	if (env.XDG_CONFIG_HOME) {
		return path.join(env.XDG_CONFIG_HOME, "quarto-wizard");
	}
	if (platform === "win32" && env.APPDATA) {
		return path.join(env.APPDATA, "quarto-wizard");
	}
	return path.join(os.homedir(), ".config", "quarto-wizard");
}

export const USER_CONFIG_FILE = "config.yml";
export const TRUSTED_AUTHORS_FILE = "trusted-authors.yml";

/** Path of the user `config.yml`. */
export function userConfigFile(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
	return path.join(userConfigDir(env, platform), USER_CONFIG_FILE);
}
