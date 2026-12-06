/**
 * @title Command-Line Settings
 * @description Settings of the quarto-wizard command-line tool.
 *
 * Each variable sets one setting of the user configuration file for a single run.
 *
 * @module settings
 *
 * @envvar QUARTO_WIZARD_REGISTRY_URL - URL of the extension registry (`registry.url`).
 * @envvar QUARTO_WIZARD_CACHE_TTL_MINUTES - Minutes that the registry cache stays fresh (`cache.ttlMinutes`).
 * @envvar QUARTO_WIZARD_CONFIRM_INSTALL - `ask` or `never`: whether to confirm an install in a terminal (`ask.confirmInstall`).
 * @envvar QUARTO_WIZARD_NO_PROMPT - Set to anything other than empty, `0` or `false` to never prompt.
 *
 * A flag overrides a variable, and a variable overrides the user configuration file.
 *
 * @example Never prompt in a script
 * ```bash
 * export QUARTO_WIZARD_NO_PROMPT=1
 * ```
 *
 * @note The command-line tool reads these variables, and the Visual Studio Code extension does not.
 */

import * as fs from "node:fs";
import {
	DEFAULT_UPDATE_POLICY,
	findProjectRoot,
	getDefaultRegistryUrl,
	loadProjectConfig,
	type ProjectConfig,
	type UpdatePolicy,
	type UpdateStrategy,
} from "@quarto-wizard/core";
import * as yaml from "js-yaml";
import { CliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CliIO } from "../io";
import type { Output } from "../output";
import { userConfigDir, userConfigFile } from "./paths";
import { readTrustedAuthors } from "./trust";

export type SettingSource = "flag" | "env" | "project" | "user" | "default";

export interface Setting<T> {
	value: T;
	source: SettingSource;
}

export interface Settings {
	registryUrl: Setting<string>;
	cacheTtlMinutes: Setting<number>;
	confirmInstall: Setting<"ask" | "never">;
	trustedAuthors: string[];
	update: { value: UpdatePolicy; sources: Record<keyof UpdatePolicy, SettingSource> };
	projectDir: string;
	projectConfigPath: string | null;
	userConfigPath: string;
	warnings: string[];
}

/** Update policy flags of one run, each absent when not given. */
export interface UpdateFlags {
	strategy?: UpdateStrategy;
	include?: string[];
	exclude?: string[];
}

export const DEFAULT_CACHE_TTL_MINUTES = 30;

const KNOWN_USER_KEYS: Record<string, readonly string[]> = {
	registry: ["url"],
	cache: ["ttlMinutes"],
	ask: ["confirmInstall"],
	trust: ["authors"],
};

function isMapping(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUserConfig(file: string, warnings: string[]): Record<string, unknown> {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return {};
		}
		throw new CliError(
			`Cannot read ${file}: ${(error as Error).message}`,
			ExitCode.Error,
			undefined,
			"CONFIG_UNREADABLE",
		);
	}
	let raw: unknown;
	try {
		raw = yaml.load(text);
	} catch (error) {
		throw new CliError(
			`${file} is not valid YAML: ${(error as Error).message}`,
			ExitCode.Error,
			"Fix the file, or remove it.",
			"CONFIG_INVALID",
		);
	}
	if (raw == null) {
		return {};
	}
	if (!isMapping(raw)) {
		warnings.push(`${file}: ignored the file: not a mapping.`);
		return {};
	}
	for (const [key, value] of Object.entries(raw)) {
		const known = Object.hasOwn(KNOWN_USER_KEYS, key) ? KNOWN_USER_KEYS[key] : undefined;
		if (!known) {
			warnings.push(`${file}: ignored unknown key ${key}.`);
			continue;
		}
		if (!isMapping(value)) {
			warnings.push(`${file}: ignored ${key}: not a mapping.`);
			continue;
		}
		for (const sub of Object.keys(value).filter((sub) => !known.includes(sub))) {
			warnings.push(`${file}: ignored unknown key ${key}.${sub}.`);
		}
	}
	return raw;
}

/**
 * Loads the nearest `.quarto-wizard.yml`.
 * A file that cannot be read or is not valid gives one warning that names the file, the default policy, and
 * `policyInvalid`, so that `update` applies nothing for that project.
 */
export function loadProject(startDir: string): ProjectConfig {
	try {
		return loadProjectConfig(startDir);
	} catch (error) {
		return {
			path: null,
			update: { ...DEFAULT_UPDATE_POLICY, include: [], exclude: [] },
			directories: [],
			warnings: [`${(error as Error).message} The default update policy applies.`],
			policyInvalid: true,
		};
	}
}

function isHttpUrl(value: string): boolean {
	const protocol = URL.parse(value)?.protocol;
	return protocol === "https:" || protocol === "http:";
}

function userValue(raw: Record<string, unknown>, section: string, key: string): unknown {
	const group = raw[section];
	return isMapping(group) ? group[key] : undefined;
}

/**
 * Resolves each setting with its source.
 * The order is flag, environment variable, project file (update policy only), user file, default.
 * The registry URL, the cache TTL and the confirmation setting never come from the project file.
 *
 * @throws CliError when the user file or the trusted authors file cannot be read or is not valid YAML.
 */
export function resolveSettings(io: CliIO, startDir: string, flags: UpdateFlags = {}): Settings {
	const warnings: string[] = [];
	const dir = userConfigDir(io.env, process.platform);
	const userConfigPath = userConfigFile(io.env, process.platform);
	const user = readUserConfig(userConfigPath, warnings);

	const registryEnv = io.env.QUARTO_WIZARD_REGISTRY_URL;
	const registryUser = userValue(user, "registry", "url");
	let registryUrl: Setting<string> = { value: getDefaultRegistryUrl(), source: "default" };
	if (registryEnv) {
		if (isHttpUrl(registryEnv)) {
			registryUrl = { value: registryEnv, source: "env" };
		} else {
			warnings.push(`Ignored QUARTO_WIZARD_REGISTRY_URL=${registryEnv}: not an http or https URL.`);
		}
	}
	if (registryUrl.source === "default" && registryUser !== undefined) {
		if (typeof registryUser === "string" && isHttpUrl(registryUser)) {
			registryUrl = { value: registryUser, source: "user" };
		} else {
			warnings.push(`${userConfigPath}: ignored registry.url: not an http or https URL.`);
		}
	}

	const ttl = (value: unknown): number | null =>
		typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
	let cacheTtlMinutes: Setting<number> = { value: DEFAULT_CACHE_TTL_MINUTES, source: "default" };
	const ttlEnv = io.env.QUARTO_WIZARD_CACHE_TTL_MINUTES;
	const ttlUser = userValue(user, "cache", "ttlMinutes");
	if (ttlEnv !== undefined && ttlEnv !== "") {
		const parsed = ttl(Number(ttlEnv));
		if (parsed === null) {
			warnings.push(`Ignored QUARTO_WIZARD_CACHE_TTL_MINUTES=${ttlEnv}: not a number of minutes.`);
		} else {
			cacheTtlMinutes = { value: parsed, source: "env" };
		}
	}
	if (cacheTtlMinutes.source === "default" && ttlUser !== undefined) {
		const parsed = ttl(ttlUser);
		if (parsed === null) {
			warnings.push(`${userConfigPath}: ignored cache.ttlMinutes: not a number of minutes.`);
		} else {
			cacheTtlMinutes = { value: parsed, source: "user" };
		}
	}

	const confirmValues = ["ask", "never"];
	let confirmInstall: Setting<"ask" | "never"> = { value: "ask", source: "default" };
	const confirmEnv = io.env.QUARTO_WIZARD_CONFIRM_INSTALL;
	const confirmUser = userValue(user, "ask", "confirmInstall");
	if (confirmEnv !== undefined && confirmEnv !== "") {
		if (confirmValues.includes(confirmEnv)) {
			confirmInstall = { value: confirmEnv as "ask" | "never", source: "env" };
		} else {
			warnings.push(`Ignored QUARTO_WIZARD_CONFIRM_INSTALL=${confirmEnv}: use ask or never.`);
		}
	}
	if (confirmInstall.source === "default" && confirmUser !== undefined) {
		if (typeof confirmUser === "string" && confirmValues.includes(confirmUser)) {
			confirmInstall = { value: confirmUser as "ask" | "never", source: "user" };
		} else {
			warnings.push(`${userConfigPath}: ignored ask.confirmInstall: use ask or never.`);
		}
	}

	const trustAuthorsUser = userValue(user, "trust", "authors");
	if (Array.isArray(trustAuthorsUser)) {
		for (const entry of trustAuthorsUser.filter((entry) => typeof entry !== "string" || entry === "")) {
			warnings.push(`${userConfigPath}: ignored trust.authors entry ${JSON.stringify(entry)}: not a name.`);
		}
	} else if (trustAuthorsUser !== undefined) {
		warnings.push(`${userConfigPath}: ignored trust.authors: not a list.`);
	}

	const project = loadProject(startDir);
	warnings.push(...project.warnings);
	const fromProject = project.update;
	const update: Settings["update"] = {
		value: {
			strategy: flags.strategy ?? fromProject.strategy,
			include: flags.include ?? fromProject.include,
			exclude: flags.exclude ?? fromProject.exclude,
		},
		sources: {
			strategy:
				flags.strategy !== undefined
					? "flag"
					: fromProject.strategy !== DEFAULT_UPDATE_POLICY.strategy
						? "project"
						: "default",
			include: flags.include !== undefined ? "flag" : fromProject.include.length > 0 ? "project" : "default",
			exclude: flags.exclude !== undefined ? "flag" : fromProject.exclude.length > 0 ? "project" : "default",
		},
	};

	return {
		registryUrl,
		cacheTtlMinutes,
		confirmInstall,
		trustedAuthors: readTrustedAuthors(dir, user),
		update,
		projectDir: findProjectRoot(startDir),
		projectConfigPath: project.path,
		userConfigPath,
		warnings,
	};
}

/**
 * Resolves the settings and prints each warning on the output.
 *
 * @throws CliError as `resolveSettings` does.
 */
export function loadSettings(io: CliIO, startDir: string, output: Output, flags: UpdateFlags = {}): Settings {
	const settings = resolveSettings(io, startDir, flags);
	for (const warning of settings.warnings) {
		output.warn(warning);
	}
	return settings;
}
