/**
 * @title Install Source Resolution Module
 * @description Resolve install sources, including bare names, before an install.
 *
 * @module operations
 */

import * as os from "node:os";
import * as path from "node:path";
import { ExtensionError } from "../errors.js";
import { pathExists } from "../filesystem/walk.js";
import { fetchRegistry, type RegistryOptions } from "../registry/fetcher.js";
import { splitSourceRef } from "../types/manifest.js";
import { isBareName, parseInstallSource, type InstallSource } from "./install.js";

/**
 * Resolve an install source string.
 *
 * A bare name, such as `lightbox@v1.0.0`, matches the repository segment of each registry key
 * (`quarto-ext/lightbox`), exactly and case-insensitively, not the display title.
 * A local source must exist, and `~/` in its path is expanded to the home directory.
 * Any other input goes to `parseInstallSource`.
 *
 * @param input - Source string (bare name, GitHub ref, URL, or local path)
 * @param options - Registry options, used for a bare name only
 * @returns Parsed InstallSource
 * @throws ExtensionError when a bare name has no match or several matches (code `AMBIGUOUS_NAME`),
 *   or when a local path does not exist
 */
export async function resolveInstallSource(input: string, options: RegistryOptions = {}): Promise<InstallSource> {
	if (isBareName(input)) {
		return resolveBareName(input, options);
	}

	const source = parseInstallSource(input);
	if (source.type !== "local") {
		return source;
	}
	const localPath = expandHome(source.path);
	if (!(await pathExists(localPath))) {
		throw new ExtensionError(`Path not found: ${source.path}`);
	}
	return { type: "local", path: localPath };
}

async function resolveBareName(input: string, options: RegistryOptions): Promise<InstallSource> {
	const { base: name, ref } = splitSourceRef(input.trim());
	const versionSuffix = ref === undefined ? "" : `@${ref}`;
	const wanted = name.toLowerCase();

	const registry = await fetchRegistry(options);
	const matches = Object.keys(registry)
		.filter((key) => key.split("/")[1]?.toLowerCase() === wanted)
		.sort((a, b) => a.localeCompare(b));

	if (matches.length === 0) {
		throw new ExtensionError(`No extension named "${name}" in the registry`, {
			suggestion: 'Use "owner/repo", or search the registry',
		});
	}
	if (matches.length > 1) {
		throw new ExtensionError(`Several extensions are named "${name}": ${matches.join(", ")}`, {
			code: "AMBIGUOUS_NAME",
			suggestion: 'Use "owner/repo" to choose one',
		});
	}
	return parseInstallSource(`${matches[0]}${versionSuffix}`);
}

function expandHome(sourcePath: string): string {
	return sourcePath.startsWith("~/") ? path.join(os.homedir(), sourcePath.slice(2)) : sourcePath;
}
