/**
 * @title Project Configuration Module
 * @description Reads the update policy of a project from `.quarto-wizard.yml`.
 *
 * The file holds the update policy only.
 * It holds no registry URL and no trust keys, because a repository must not choose
 * the registry that resolves names, or trust its own authors.
 *
 * @module config
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { ExtensionError, getErrorMessage } from "../errors.js";
import { isInside } from "../filesystem/walk.js";

/** Name of the project configuration file. */
export const PROJECT_CONFIG_FILENAME = ".quarto-wizard.yml";

/** Which updates apply: every update, minor and patch updates, or patch updates only. */
export type UpdateStrategy = "all" | "minor" | "patch";

/**
 * Update policy of a project.
 */
export interface UpdatePolicy {
	/** Which version changes apply. */
	strategy: UpdateStrategy;
	/** When not empty, only these extensions are updated, as `owner/name` or a repository name. */
	include: string[];
	/** Extensions that are never updated, as `owner/name` or a repository name. Wins over `include`. */
	exclude: string[];
}

/**
 * Project configuration read from `.quarto-wizard.yml`.
 */
export interface ProjectConfig {
	/** Absolute path of the file, or null when there is none. */
	path: string | null;
	/** Update policy, with the default for each key that is absent or invalid. */
	update: UpdatePolicy;
	/** Absolute paths of the `update.directories` entries that stay inside the folder of the file. */
	directories: string[];
	/** One message for each key that was ignored, as `<path>: ignored <key>: <why>`. */
	warnings: string[];
	/**
	 * True when the file could not be read, or when `update`, `update.strategy`, `update.include` or `update.exclude` holds
	 * a value that cannot be used, so the default policy applies where the project meant to hold updates back.
	 * A tool that writes updates must not apply them for such a project.
	 */
	policyInvalid: boolean;
}

/** Update policy when the project sets none. */
export const DEFAULT_UPDATE_POLICY: UpdatePolicy = { strategy: "all", include: [], exclude: [] };

const UPDATE_STRATEGIES: readonly UpdateStrategy[] = ["all", "minor", "patch"];
const TRUST_KEY = /^trust/i;

function isMapping(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function forbiddenKeyReason(key: string): string {
	if (TRUST_KEY.test(key)) {
		return "a repository cannot trust authors";
	}
	if (key === "registry") {
		return "a repository cannot choose the registry";
	}
	return "unknown key";
}

/**
 * Find the project configuration file that applies to a folder.
 *
 * The search goes up to the root of the file system, so a file above the Quarto project also applies.
 *
 * @param startDir - Folder to start from
 * @returns Absolute path of `.quarto-wizard.yml` in the nearest folder, `startDir` included, or null
 */
export function findProjectConfig(startDir: string): string | null {
	for (let directory = path.resolve(startDir); ; directory = path.dirname(directory)) {
		const candidate = path.join(directory, PROJECT_CONFIG_FILENAME);
		if (fs.existsSync(candidate)) {
			return candidate;
		}
		if (path.dirname(directory) === directory) {
			return null;
		}
	}
}

/** Loaded YAML of the file, undefined when it holds no document (empty, or comments only). */
function readConfigFile(file: string): unknown {
	let documents: unknown[];
	try {
		documents = yaml.loadAll(fs.readFileSync(file, "utf-8"));
	} catch (error) {
		throw new ExtensionError(`Cannot read ${file}: ${getErrorMessage(error)}`, { cause: error });
	}
	if (documents.length > 1) {
		throw new ExtensionError(`Cannot read ${file}: the file holds more than one YAML document`);
	}
	return documents[0];
}

/** Real path of a folder, following links: the nearest folder that exists is resolved, and the rest is kept as written. */
function realPathOrSelf(target: string): string {
	try {
		return fs.realpathSync(target);
	} catch {
		const parent = path.dirname(target);
		return parent === target ? target : path.join(realPathOrSelf(parent), path.basename(target));
	}
}

function readDirectories(file: string, entries: string[], warn: (key: string, why: string) => void): string[] {
	const base = path.dirname(file);
	const realBase = realPathOrSelf(base);
	const directories: string[] = [];
	for (const entry of entries) {
		const key = `update.directories "${entry}"`;
		if (path.isAbsolute(entry) || path.win32.isAbsolute(entry)) {
			warn(key, "absolute path");
			continue;
		}
		const resolved = path.resolve(base, entry);
		if (!isInside(base, resolved) || !isInside(realBase, realPathOrSelf(resolved))) {
			warn(key, "leaves the folder of the file");
			continue;
		}
		directories.push(resolved);
	}
	return directories;
}

/**
 * Load the project configuration that applies to a folder.
 *
 * No file, or an empty file, gives the defaults.
 * A key that is unknown, forbidden or invalid gives a warning, and its default applies.
 *
 * @param startDir - Folder to start from, see `findProjectConfig`
 * @returns The configuration, with `path: null` when no file applies
 * @throws ExtensionError when the file cannot be read or is not valid YAML
 */
export function loadProjectConfig(startDir: string): ProjectConfig {
	const file = findProjectConfig(startDir);
	const config: ProjectConfig = {
		path: file,
		update: { ...DEFAULT_UPDATE_POLICY, include: [], exclude: [] },
		directories: [],
		warnings: [],
		policyInvalid: false,
	};
	if (file === null) {
		return config;
	}

	const warn = (key: string, why: string) => config.warnings.push(`${file}: ignored ${key}: ${why}`);
	const raw = readConfigFile(file);
	if (raw == null) {
		return config;
	}
	if (!isMapping(raw)) {
		warn("the file", "not a mapping");
		config.policyInvalid = true;
		return config;
	}
	for (const key of Object.keys(raw).filter((key) => key !== "update")) {
		warn(key, forbiddenKeyReason(key));
	}

	const update = raw.update;
	if (update == null) {
		return config;
	}
	if (!isMapping(update)) {
		warn("update", "not a mapping");
		config.policyInvalid = true;
		return config;
	}
	for (const [key, value] of Object.entries(update)) {
		const label = `update.${key}`;
		if (key === "strategy") {
			if (UPDATE_STRATEGIES.includes(value as UpdateStrategy)) {
				config.update.strategy = value as UpdateStrategy;
			} else {
				warn(label, `${JSON.stringify(value)} is not all, minor or patch`);
				config.policyInvalid = true;
			}
		} else if (key !== "include" && key !== "exclude" && key !== "directories") {
			warn(label, forbiddenKeyReason(key));
		} else if (!isStringList(value)) {
			warn(label, "not a list of strings");
			config.policyInvalid ||= key !== "directories";
		} else if (key === "directories") {
			config.directories = readDirectories(file, value, warn);
		} else {
			config.update[key] = value;
		}
	}

	return config;
}
