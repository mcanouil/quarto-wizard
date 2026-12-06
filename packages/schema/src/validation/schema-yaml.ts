/**
 * @title Schema YAML Loading
 * @description Loads the YAML documents of a schema file.
 *
 * @module validation
 */

import * as yaml from "js-yaml";

const ALIAS_REASON = "aliases are not supported in a schema file";

/**
 * Load every YAML document of a schema file.
 *
 * An alias is refused, as the Lua validator refuses it. A chain of aliases
 * expands to a tree that grows exponentially with the size of the file, and an
 * alias can refer to itself.
 *
 * @param content - The YAML content of the schema file.
 * @returns The documents, none for content with comments only.
 * @throws YAMLException when the content is not valid YAML or holds an alias.
 */
export function loadSchemaYaml(content: string): unknown[] {
	try {
		return yaml.loadAll(content, { maxAliases: 0 });
	} catch (error) {
		if (error instanceof yaml.YAMLException && error.reason.includes("maxAliases")) {
			throw new yaml.YAMLException(ALIAS_REASON, error.mark);
		}
		throw error;
	}
}
