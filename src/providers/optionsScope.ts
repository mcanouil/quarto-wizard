import type { ExtensionSchema } from "@quarto-wizard/schema";

/**
 * Where a key path sits in the options of an installed extension.
 */
export interface OptionsScope {
	/** The key of the schema in the map, that is the extension name. */
	extensionName: string;
	schema: ExtensionSchema;
	/** The path below the options block, which is empty on the block itself. */
	rest: string[];
}

/**
 * Report whether the options of a schema sit under `extensions.<name>`, that
 * is, whether the schema names no `optionsKey`.
 */
export function usesExtensionsKey(schema: ExtensionSchema): boolean {
	return schema.optionsKey === undefined;
}

/**
 * The top-level key of each schema that names an `optionsKey`, with the
 * extension name and the schema behind it. When two schemas name the same key,
 * the first one in the map order wins.
 *
 * @param schemaMap - The installed schemas, by extension name.
 */
export function optionsKeysOf(
	schemaMap: Map<string, ExtensionSchema>,
): Map<string, { extensionName: string; schema: ExtensionSchema }> {
	const keys = new Map<string, { extensionName: string; schema: ExtensionSchema }>();
	for (const [name, schema] of schemaMap) {
		if (schema.optionsKey !== undefined && !keys.has(schema.optionsKey)) {
			keys.set(schema.optionsKey, { extensionName: name, schema });
		}
	}
	return keys;
}

/**
 * Find the options block that a key path belongs to.
 *
 * The block of an extension sits under `extensions.<name>` when its schema has
 * no `optionsKey`. Otherwise it sits under the top-level `<optionsKey>`, or
 * under `format.<format-name>.<optionsKey>`.
 *
 * @param keyPath - The path of keys to the cursor.
 * @param schemaMap - The installed schemas, by extension name.
 */
export function findOptionsScope(keyPath: string[], schemaMap: Map<string, ExtensionSchema>): OptionsScope | undefined {
	if (keyPath.length === 0) {
		return undefined;
	}

	if (keyPath[0] === "extensions") {
		if (keyPath.length < 2) {
			return undefined;
		}
		const schema = schemaMap.get(keyPath[1]);
		if (!schema || !usesExtensionsKey(schema)) {
			return undefined;
		}
		return { extensionName: keyPath[1], schema, rest: keyPath.slice(2) };
	}

	const path = keyPath[0] === "format" ? keyPath.slice(2) : keyPath;
	const [key, ...rest] = path;
	const entry = key === undefined ? undefined : optionsKeysOf(schemaMap).get(key);
	return entry && { ...entry, rest };
}
