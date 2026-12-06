import type * as vscode from "vscode";
import { discoverInstalledExtensions, getErrorMessage, type InstalledExtension } from "@quarto-wizard/core";
import { AsyncKeyedCache } from "./asyncKeyedCache";
import { logMessage } from "./log";
import { findDocumentProjectRoots } from "./projectRootsRegistry";

const cache = new AsyncKeyedCache<InstalledExtension[]>(discoverInstalledExtensions);

export async function getInstalledExtensionsCached(workspacePath: string): Promise<InstalledExtension[]> {
	return cache.get(workspacePath);
}

export function invalidateInstalledExtensionsCache(workspacePath?: string): void {
	cache.invalidate(workspacePath);
}

/**
 * The extensions installed in the project that owns a document, or in every
 * known project when none owns it.
 *
 * @param documentUri - The document the extensions are for.
 * @param purpose - What the extensions are read for, named in the warning
 *   when the discovery fails.
 * @returns The extensions, without those of a project whose discovery fails.
 */
export async function getDocumentExtensions(documentUri: vscode.Uri, purpose: string): Promise<InstalledExtension[]> {
	const roots = await findDocumentProjectRoots(documentUri);
	const perRoot = await Promise.all(
		roots.map(async (root) => {
			try {
				return await getInstalledExtensionsCached(root);
			} catch (error) {
				logMessage(`Failed to discover ${purpose} in ${root}: ${getErrorMessage(error)}.`, "warn");
				return [];
			}
		}),
	);
	return perRoot.flat();
}
