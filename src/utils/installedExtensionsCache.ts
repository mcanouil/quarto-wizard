import type * as vscode from "vscode";
import { discoverInstalledExtensions, getErrorMessage, type InstalledExtension } from "@quarto-wizard/core";
import { AsyncKeyedCache } from "./asyncKeyedCache";
import { logMessage } from "./log";
import { findOwningProjectRoot } from "./projectRootsRegistry";

const cache = new AsyncKeyedCache<InstalledExtension[]>(discoverInstalledExtensions);

export async function getInstalledExtensionsCached(workspacePath: string): Promise<InstalledExtension[]> {
	return cache.get(workspacePath);
}

export function invalidateInstalledExtensionsCache(workspacePath?: string): void {
	cache.invalidate(workspacePath);
}

/**
 * The extensions installed in the project that owns a document, as the YAML
 * providers read them.
 *
 * @param documentUri - The document the schemas are for.
 * @param purpose - What the extensions are read for, named in the warning
 *   when the discovery fails.
 * @returns The extensions, or none when no known project owns the document or
 *   the discovery fails.
 */
export async function getDocumentExtensions(documentUri: vscode.Uri, purpose: string): Promise<InstalledExtension[]> {
	const root = await findOwningProjectRoot(documentUri);
	if (!root) {
		return [];
	}
	try {
		return await getInstalledExtensionsCached(root);
	} catch (error) {
		logMessage(`Failed to discover ${purpose} in ${root}: ${getErrorMessage(error)}.`, "warn");
		return [];
	}
}
