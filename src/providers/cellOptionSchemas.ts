import type { ExtensionSchema, SchemaCache } from "@quarto-wizard/schema";
import type * as vscode from "vscode";
import { formatExtensionId } from "@quarto-wizard/core";
import { getDocumentExtensions } from "../utils/installedExtensionsCache";
import { cellLanguageKey } from "../utils/cellOptions";
import { type ApplicableDeclarations, type ExtensionDeclarations, combineDeclarations } from "./attributeDeclarations";

/**
 * Merged cell option schemas: language key (see `cellLanguageKey`) to the declarations of every extension.
 */
export type CellOptionSchemas = Record<string, ApplicableDeclarations>;

/**
 * The `cells` source of one installed extension.
 * `id` identifies the extension, so one installed in several project roots counts once.
 */
export interface CellSchemaEntry {
	source: string;
	schema: ExtensionSchema;
	id?: string;
}

/**
 * Merge the `cells` sections of several extension schemas, in load order.
 *
 * Every extension that declares an option for a language keeps its declaration.
 * A language listed without options is skipped.
 * Entries whose `id` repeats are copies of one extension: they merge into one source.
 * The first copy wins for an option it declares, and a later copy adds only the options the earlier ones lack.
 * Maps have no prototype, so a language or option named `constructor` is an ordinary key.
 */
export function mergeCellSchemas(entries: readonly CellSchemaEntry[]): CellOptionSchemas {
	const perLanguage = new Map<string, Map<string, ExtensionDeclarations>>();

	entries.forEach(({ source, schema, id }, index) => {
		// An entry without an id has no identity to share, so its position keeps it apart from the others.
		const sourceId = id ?? `#${index}`;
		for (const [rawLanguage, cell] of Object.entries(schema.cells ?? {})) {
			if (Object.keys(cell.options ?? {}).length === 0) {
				continue;
			}
			const language = cellLanguageKey(rawLanguage);
			const extensions = perLanguage.get(language) ?? new Map<string, ExtensionDeclarations>();
			perLanguage.set(language, extensions);
			const declarations = extensions.get(sourceId) ?? {
				source,
				sourceId,
				descriptors: Object.create(null),
				origins: Object.create(null),
			};
			extensions.set(sourceId, declarations);
			for (const [name, descriptor] of Object.entries(cell.options ?? {})) {
				if (name in declarations.descriptors) {
					continue;
				}
				declarations.descriptors[name] = descriptor;
				declarations.origins[name] = "any";
			}
		}
	});

	const result: CellOptionSchemas = Object.create(null);
	for (const [language, extensions] of perLanguage) {
		result[language] = combineDeclarations([...extensions.values()]);
	}
	return result;
}

/**
 * Collect the cell option schemas of the extensions installed in the project that owns a document.
 */
export async function collectCellOptionSchemas(
	schemaCache: SchemaCache,
	documentUri: vscode.Uri,
): Promise<CellOptionSchemas> {
	const entries: CellSchemaEntry[] = [];
	for (const ext of await getDocumentExtensions(documentUri, "cell option schemas")) {
		const schema: ExtensionSchema | null = schemaCache.get(ext.directory);
		if (schema?.cells) {
			entries.push({ source: ext.manifest.title || ext.id.name, schema, id: formatExtensionId(ext.id) });
		}
	}

	return mergeCellSchemas(entries);
}
