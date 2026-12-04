import * as fs from "node:fs";
import * as path from "node:path";
import {
	DEFAULT_UPDATE_POLICY,
	findProjectRoot,
	getDefaultRegistryUrl,
	loadProjectConfig,
	type UpdatePolicy,
	type UpdateStrategy,
} from "@quarto-wizard/core";
import * as yaml from "js-yaml";
import { CliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CliIO } from "../io";
import { USER_CONFIG_FILE, userConfigDir } from "./paths";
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
	update: Setting<UpdatePolicy>;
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
		const known = KNOWN_USER_KEYS[key];
		if (!known) {
			warnings.push(`${file}: ignored unknown key ${key}.`);
			continue;
		}
		if (isMapping(value)) {
			for (const sub of Object.keys(value).filter((sub) => !known.includes(sub))) {
				warnings.push(`${file}: ignored unknown key ${key}.${sub}.`);
			}
		}
	}
	return raw;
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
 * @throws CliError when the user file is not valid YAML, and ExtensionError when the project file is not.
 */
export function resolveSettings(io: CliIO, startDir: string, flags: UpdateFlags = {}): Settings {
	const warnings: string[] = [];
	const dir = userConfigDir(io.env, process.platform);
	const userConfigPath = path.join(dir, USER_CONFIG_FILE);
	const user = readUserConfig(userConfigPath, warnings);

	const registryEnv = io.env.QUARTO_WIZARD_REGISTRY_URL;
	const registryUser = userValue(user, "registry", "url");
	let registryUrl: Setting<string> = { value: getDefaultRegistryUrl(), source: "default" };
	if (registryEnv) {
		registryUrl = { value: registryEnv, source: "env" };
	} else if (typeof registryUser === "string" && registryUser !== "") {
		registryUrl = { value: registryUser, source: "user" };
	} else if (registryUser !== undefined) {
		warnings.push(`${userConfigPath}: ignored registry.url: not a string.`);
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

	const project = loadProjectConfig(startDir);
	warnings.push(...project.warnings);
	const base: UpdatePolicy = {
		...project.update,
		include: [...project.update.include],
		exclude: [...project.update.exclude],
	};
	const flagged = flags.strategy !== undefined || flags.include !== undefined || flags.exclude !== undefined;
	const policy: UpdatePolicy = {
		strategy: flags.strategy ?? base.strategy,
		include: flags.include ?? base.include,
		exclude: flags.exclude ?? base.exclude,
	};
	const projectSet = JSON.stringify(base) !== JSON.stringify(DEFAULT_UPDATE_POLICY);
	const update: Setting<UpdatePolicy> = {
		value: policy,
		source: flagged ? "flag" : projectSet ? "project" : "default",
	};

	return {
		registryUrl,
		cacheTtlMinutes,
		confirmInstall,
		trustedAuthors: readTrustedAuthors(dir),
		update,
		projectDir: findProjectRoot(startDir),
		projectConfigPath: project.path,
		userConfigPath,
		warnings,
	};
}
