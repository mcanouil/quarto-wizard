import * as vscode from "vscode";
import type { SchemaCache, ExtensionSchema } from "@quarto-wizard/schema";
import { formatExtensionId, getErrorMessage, type InstalledExtension } from "@quarto-wizard/core";
import { getInstalledExtensionsCached } from "./installedExtensionsCache";
import { AsyncKeyedCache } from "./asyncKeyedCache";
import { logMessage } from "./log";
import { findDocumentProjectRoots } from "./projectRootsRegistry";

/** One installed extension that has a schema. */
export interface SchemaEntry {
	extension: InstalledExtension;
	schema: ExtensionSchema;
}

export interface WorkspaceSchemaIndex {
	schemaMap: Map<string, ExtensionSchema>;
	extMap: Map<string, InstalledExtension>;
	/** Every extension with a schema, in discovery order. */
	entries: SchemaEntry[];
}

const invalidated = new vscode.EventEmitter<void>();

/**
 * Fires after the schemas of a project may have changed: a schema file, the
 * installed extensions or the `metadata-files:` of a project changed.
 */
export const onDidInvalidateWorkspaceSchemaIndex = invalidated.event;

const caches = new Map<SchemaCache, AsyncKeyedCache<WorkspaceSchemaIndex>>();

function ensureCache(schemaCache: SchemaCache): AsyncKeyedCache<WorkspaceSchemaIndex> {
	let cache = caches.get(schemaCache);
	if (!cache) {
		cache = new AsyncKeyedCache((workspacePath: string) => buildWorkspaceSchemaIndex(workspacePath, schemaCache));
		caches.set(schemaCache, cache);
	}
	return cache;
}

async function buildWorkspaceSchemaIndex(
	workspacePath: string,
	schemaCache: SchemaCache,
): Promise<WorkspaceSchemaIndex> {
	const extensions = await getInstalledExtensionsCached(workspacePath);
	const schemaMap = new Map<string, ExtensionSchema>();
	const extMap = new Map<string, InstalledExtension>();
	const entries: SchemaEntry[] = [];

	for (const ext of extensions) {
		const schema = schemaCache.get(ext.directory);
		if (!schema) {
			continue;
		}

		entries.push({ extension: ext, schema });
		const id = formatExtensionId(ext.id);
		const shortName = ext.id.name;
		schemaMap.set(id, schema);
		extMap.set(id, ext);
		// The short name of an ownerless extension is its full id, so it wins
		// over an owned extension of the same name, which only borrows the key.
		if (id !== shortName && !schemaMap.has(shortName)) {
			schemaMap.set(shortName, schema);
			extMap.set(shortName, ext);
		}
	}

	return { schemaMap, extMap, entries };
}

export async function getWorkspaceSchemaIndex(
	workspacePath: string,
	schemaCache: SchemaCache,
): Promise<WorkspaceSchemaIndex> {
	return ensureCache(schemaCache).get(workspacePath);
}

/**
 * The schemas of the extensions installed in the project that owns a document,
 * or in every known project when none owns it, in discovery order.
 *
 * @returns The entries, without those of a project whose extensions cannot be
 *   discovered.
 */
export async function getDocumentSchemas(
	documentUri: vscode.Uri,
	schemaCache: SchemaCache,
): Promise<readonly SchemaEntry[]> {
	const roots = await findDocumentProjectRoots(documentUri);
	const perRoot = await Promise.all(
		roots.map(async (root) => {
			try {
				return (await getWorkspaceSchemaIndex(root, schemaCache)).entries;
			} catch (error) {
				logMessage(`Failed to read the extension schemas in ${root}: ${getErrorMessage(error)}.`, "warn");
				return [];
			}
		}),
	);
	return perRoot.flat();
}

/**
 * Forget the schema index of one project, or of every project, and tell the
 * diagnostics to check their documents again.
 *
 * Invalidate the schema cache first, so the diagnostics read the new schemas.
 */
export function invalidateWorkspaceSchemaIndex(workspacePath?: string): void {
	for (const cache of caches.values()) {
		cache.invalidate(workspacePath);
	}
	invalidated.fire();
}
