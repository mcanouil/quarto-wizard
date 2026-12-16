/**
 * @title Extension Removal Module
 * @description Extension removal operations.
 *
 * Handles removing installed extensions from a project.
 *
 * @module operations
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionId } from "../types/extension.js";
import { formatExtensionId } from "../types/extension.js";
import { ExtensionError, getErrorMessage } from "../errors.js";
import { findInstalledExtension, getExtensionsDir, type InstalledExtension } from "../filesystem/discovery.js";
import { isEmbeddedInInstalledParent } from "../filesystem/projects.js";
import { collectFiles } from "../filesystem/walk.js";

/**
 * Options for removal.
 */
export interface RemoveOptions {
	/** Project directory. */
	projectDir: string;
	/** Clean up empty parent directories. */
	cleanupEmpty?: boolean;
}

/**
 * Result of removal.
 */
export interface RemoveResult {
	/** Whether removal succeeded. */
	success: boolean;
	/** Removed extension details. */
	extension: InstalledExtension;
	/** Files removed. */
	filesRemoved: string[];
	/** Directories cleaned up. */
	directoriesRemoved: string[];
}

/**
 * Remove an installed extension.
 *
 * @param target - Extension to remove: its identifier, or the installed extension a lookup already found
 * @param options - Removal options
 * @returns Removal result
 *
 * @example
 * ```typescript
 * const result = await remove(
 *   { owner: "quarto-ext", name: "fontawesome" },
 *   { projectDir: ".", cleanupEmpty: true }
 * );
 * console.log(`Removed ${result.filesRemoved.length} files`);
 * ```
 */
export async function remove(target: ExtensionId | InstalledExtension, options: RemoveOptions): Promise<RemoveResult> {
	const { projectDir, cleanupEmpty = true } = options;
	if ("directory" in target) {
		return removeFound(target, projectDir, cleanupEmpty);
	}
	const extensionId = target;

	// A folder whose manifest cannot be read is still removed, since it may be the reason to remove it.
	const extension = await findInstalledExtension(projectDir, extensionId, { includeInvalid: true });

	if (!extension) {
		throw new ExtensionError(`Extension not found: ${formatExtensionId(extensionId)}`, {
			suggestion: "Use 'list' to see installed extensions",
		});
	}

	return removeFound(extension, projectDir, cleanupEmpty);
}

/**
 * Delete the folder of an installed extension, and the parent folders it leaves empty when `cleanupEmpty` is set.
 * An extension embedded in an installed parent ships with that parent, so it is refused.
 */
async function removeFound(
	extension: InstalledExtension,
	projectDir: string,
	cleanupEmpty: boolean,
): Promise<RemoveResult> {
	if (isEmbeddedInInstalledParent(extension.directory)) {
		throw new ExtensionError(
			`${formatExtensionId(extension.id)} is embedded in an installed extension, so it changes only when that extension is removed or updated.`,
			{ suggestion: "Remove or update the extension that embeds it" },
		);
	}
	const filesRemoved = await collectFiles(extension.directory);
	const directoriesRemoved: string[] = [];

	await fs.promises.rm(extension.directory, { recursive: true, force: true });
	directoriesRemoved.push(extension.directory);

	if (cleanupEmpty) {
		const extensionsDir = getExtensionsDir(projectDir);
		const startDir = extension.id.owner ? path.dirname(extension.directory) : extensionsDir;
		const cleaned = await cleanupEmptyDirectories(startDir, extensionsDir);
		directoriesRemoved.push(...cleaned);
	}

	return {
		success: true,
		extension,
		filesRemoved,
		directoriesRemoved,
	};
}

/**
 * Remove multiple extensions.
 *
 * @param extensionIds - Extensions to remove
 * @param options - Removal options
 * @returns Array of removal results
 */
export async function removeMultiple(
	extensionIds: ExtensionId[],
	options: RemoveOptions,
): Promise<(RemoveResult | { extensionId: ExtensionId; error: string })[]> {
	const results: (RemoveResult | { extensionId: ExtensionId; error: string })[] = [];

	for (const id of extensionIds) {
		try {
			const result = await remove(id, options);
			results.push(result);
		} catch (error) {
			results.push({
				extensionId: id,
				error: getErrorMessage(error),
			});
		}
	}

	return results;
}

/**
 * Clean up empty parent directories up to and including the stop directory.
 */
async function cleanupEmptyDirectories(startDir: string, stopAt: string): Promise<string[]> {
	const removed: string[] = [];
	let currentDir = startDir;

	while (currentDir.startsWith(stopAt)) {
		try {
			const entries = await fs.promises.readdir(currentDir);

			if (entries.length === 0) {
				await fs.promises.rmdir(currentDir);
				removed.push(currentDir);

				if (currentDir === stopAt) {
					break;
				}
				currentDir = path.dirname(currentDir);
			} else {
				break;
			}
		} catch {
			break;
		}
	}

	return removed;
}
