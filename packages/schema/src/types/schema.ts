/**
 * @title Schema Types Module
 * @description Extension schema types for parsing _schema.yml, _schema.yaml, and _schema.json files.
 *
 * Defines types for field descriptors, completion specs, shortcode schemas,
 * and the overall extension schema structure.
 *
 * @module types
 */

import { luaToNumber } from "../validation/field-value.js";
import {
	ALLOWED_FIELD_PROPERTIES,
	ALLOWED_FIELD_PROPERTIES_V2,
	isValidOptionsKey,
} from "../validation/schema-derived.js";

/**
 * Completion specification for a field.
 * Describes how a field's value should be completed in an editor.
 */
export interface CompletionSpec {
	/** Type of completion (e.g., "file", "value"). */
	type?: string;
	/** File extensions to filter (for file completions). */
	extensions?: string[];
	/** Placeholder text shown in the editor. */
	placeholder?: string;
	/** Static list of allowed values. */
	values?: string[];
	/** Whether completion values are dynamically resolved. */
	dynamic?: boolean;
	/** Source for dynamic completion values. */
	source?: string;
}

/**
 * Structured deprecation specification for a field.
 * Provides version, message, and optional auto-forwarding to a replacement key.
 */
export interface DeprecatedSpec {
	/** Version since which the field is deprecated. */
	since?: string;
	/** Human-readable deprecation message. */
	message?: string;
	/** Replacement key name to auto-forward the value to. */
	replaceWith?: string;
}

/**
 * Descriptor for a single field in an extension schema.
 * Describes the type, constraints, and metadata for a configuration option.
 */
export interface FieldDescriptor {
	/** Data type of the field. A single type name or an array of type names for union types. */
	type?: string | string[];
	/** Whether the field is required. */
	required?: boolean;
	/** Default value for the field. */
	default?: unknown;
	/** Human-readable description of the field. */
	description?: string;
	/** Short human-readable label. */
	title?: string;
	/** Example values for documentation and tooling. */
	examples?: unknown[];
	/** JSON Schema format hint (e.g., uri, email, date-time). Annotation only. */
	format?: string;
	/** Value must be a multiple of this number. */
	multipleOf?: number;
	/** Allowed values for the field. */
	enum?: unknown[];
	/** Whether enum matching is case-insensitive. */
	enumCaseInsensitive?: boolean;
	/** Regular expression pattern the value must match. */
	pattern?: string;
	/** Whether the pattern must match the entire value. */
	patternExact?: boolean;
	/** Minimum numeric value. */
	min?: number;
	/** Maximum numeric value. */
	max?: number;
	/** Exclusive minimum numeric value (value must be strictly greater). */
	exclusiveMinimum?: number;
	/** Exclusive maximum numeric value (value must be strictly less). */
	exclusiveMaximum?: number;
	/** Minimum string length. */
	minLength?: number;
	/** Maximum string length. */
	maxLength?: number;
	/** Minimum number of items (for arrays). */
	minItems?: number;
	/** Maximum number of items (for arrays). */
	maxItems?: number;
	/** Whether the items of an array must all differ. */
	uniqueItems?: boolean;
	/** Fixed value the field must equal. */
	const?: unknown;
	/** Alternative names for the field. */
	aliases?: string[];
	/** Whether the field is deprecated. Accepts boolean, message string, or structured spec. */
	deprecated?: boolean | string | DeprecatedSpec;
	/** Completion specification for the field. */
	completion?: CompletionSpec;
	/** Schema for array items when type is "array". */
	items?: FieldDescriptor;
	/** Schema for object properties when type is "object". */
	properties?: Record<string, FieldDescriptor>;
	/** Whether/how additional object keys are allowed (for type: object). */
	additionalProperties?: boolean | FieldDescriptor;
	/** Regular expression that all object keys must match (for type: object). */
	propertyNames?: string;
	/** Map of key -> required-when-present keys (for type: object). */
	dependentRequired?: Record<string, string[]>;
	/** Content encoding for the string value (e.g., base64). */
	contentEncoding?: string;
	/** Media type of the string content (e.g., application/json). */
	contentMediaType?: string;
}

/**
 * Schema for a shortcode, including its arguments and attributes.
 */
export interface ShortcodeSchema {
	/** Human-readable description of the shortcode. */
	description?: string;
	/** Positional arguments accepted by the shortcode. */
	arguments?: (FieldDescriptor & { name: string })[];
	/**
	 * Named attributes accepted by the shortcode. A name in the shortcode-level
	 * `required` list marks its attribute as required, and a name that no
	 * attribute declares gets a descriptor with `required` only.
	 */
	attributes?: Record<string, FieldDescriptor>;
}

/**
 * Definition for a CSS class contributed by an extension.
 */
export interface ClassDefinition {
	/** Human-readable description of the class. */
	description?: string;
}

/**
 * Definition for a cell language contributed by an extension.
 * Its options are the comment-pipe options (e.g. `#| dpi: 300`) of cells in that language.
 */
export interface CellSchema {
	/** Human-readable description of the cell language. */
	description?: string;
	/** Comment-pipe options accepted by cells in this language. */
	options?: Record<string, FieldDescriptor>;
}

/**
 * Complete extension schema parsed from a _schema.yml or _schema.json file.
 * All sections are optional and default to empty objects or arrays.
 */
export interface ExtensionSchema {
	/** Schema version URI (e.g., "https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json"). */
	$schema?: string;
	/** Top-level metadata key that holds the extension options (v2). When absent, options are read from `extensions.<name>`. */
	optionsKey?: string;
	/** Options (top-level YAML keys) the extension accepts. */
	options?: Record<string, FieldDescriptor>;
	/** Shortcodes the extension provides. */
	shortcodes?: Record<string, ShortcodeSchema>;
	/** Format-specific options the extension supports. */
	formats?: Record<string, Record<string, FieldDescriptor>>;
	/** Project types contributed by the extension (suggested for project.type). */
	projects?: string[];
	/** Element-level attributes grouped by CSS class or element type (e.g., "_any", "panel", "card"). */
	attributes?: Record<string, Record<string, FieldDescriptor>>;
	/** CSS classes contributed by the extension. */
	classes?: Record<string, ClassDefinition>;
	/** Comment-pipe cell options grouped by cell language (e.g., "r", "python", "typst"). */
	cells?: Record<string, CellSchema>;
}

/**
 * Raw schema data as parsed from YAML or JSON.
 */
export interface RawSchema {
	$schema?: string;
	optionsKey?: unknown;
	options?: Record<string, unknown>;
	shortcodes?: Record<string, unknown>;
	formats?: Record<string, unknown>;
	projects?: unknown[];
	attributes?: Record<string, unknown>;
	classes?: Record<string, unknown>;
	cells?: Record<string, unknown>;
}

/**
 * Canonical schema version URIs.
 *
 * v1: original format, kebab-case canonical, dual-keyed.
 * v2: JSON Schema canonical names (camelCase, minimum/maximum, ...).
 */
export const SCHEMA_V1_VERSION_URI = "https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json";
export const SCHEMA_V2_VERSION_URI = "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json";

/** Convenience alias for the default schema version URI ({@link SCHEMA_V1_VERSION_URI}). */
export const SCHEMA_VERSION_URI = SCHEMA_V1_VERSION_URI;

/**
 * Set of recognised schema version URIs.
 * Unknown versions produce a warning but are not rejected (forward-compatible).
 */
export const SUPPORTED_SCHEMA_VERSIONS = new Set([SCHEMA_V1_VERSION_URI, SCHEMA_V2_VERSION_URI]);

/**
 * Identifier for which schema version an instance file declares.
 * `"v1"` corresponds to {@link SCHEMA_V1_VERSION_URI},
 * `"v2"` to {@link SCHEMA_V2_VERSION_URI}.
 */
export type SchemaVersion = "v1" | "v2";

/**
 * Normalise a `$schema` URI for comparison: strip a single trailing slash.
 */
export function normaliseSchemaUri(uri: string): string {
	return uri.endsWith("/") ? uri.slice(0, -1) : uri;
}

/**
 * Resolve a schema version from an instance file's `$schema` URI.
 * Returns `"v1"` when no URI is present or the URI is unrecognised.
 */
export function resolveSchemaVersion(schemaUri: string | undefined): SchemaVersion {
	if (schemaUri && normaliseSchemaUri(schemaUri) === SCHEMA_V2_VERSION_URI) {
		return "v2";
	}
	return "v1";
}

/**
 * Whether a `$schema` URI matches one of the supported schema versions (after
 * trailing-slash normalisation).
 */
export function isSupportedSchemaUri(schemaUri: string): boolean {
	const normalised = normaliseSchemaUri(schemaUri);
	return normalised === SCHEMA_V1_VERSION_URI || normalised === SCHEMA_V2_VERSION_URI;
}

/**
 * Mapping of alternate key names to canonical TypeScript property names.
 * Handles kebab-case YAML keys and JSON Schema-style aliases.
 */
export const KEY_ALIASES: Record<string, string> = {
	"enum-case-insensitive": "enumCaseInsensitive",
	"pattern-exact": "patternExact",
	"min-length": "minLength",
	"max-length": "maxLength",
	"min-items": "minItems",
	"max-items": "maxItems",
	"exclusive-minimum": "exclusiveMinimum",
	"exclusive-maximum": "exclusiveMaximum",
	"replace-with": "replaceWith",
	"multiple-of": "multipleOf",
	"additional-properties": "additionalProperties",
	"property-names": "propertyNames",
	"dependent-required": "dependentRequired",
	"content-encoding": "contentEncoding",
	"content-media-type": "contentMediaType",
	minimum: "min",
	maximum: "max",
};

/**
 * Pairs of canonical / alias keys for field descriptors. Derived once from
 * {@link KEY_ALIASES}, minus `replace-with` (deprecation-spec scope only).
 * Iterated when checking for camelCase/kebab-case collisions on one descriptor.
 */
export const FIELD_ALIAS_PAIRS: readonly (readonly [string, string])[] = Object.entries(KEY_ALIASES)
	.filter(([from]) => from !== "replace-with")
	.map(([from, to]) => [to, from] as const);

/**
 * Normalise a raw deprecated spec object from YAML, converting kebab-case keys to camelCase.
 *
 * @param raw - Raw deprecated spec object from YAML
 * @returns Normalised DeprecatedSpec
 */
function normaliseDeprecatedSpec(raw: Record<string, unknown>, version: SchemaVersion): DeprecatedSpec {
	const result: Record<string, unknown> = Object.create(null);
	for (const [key, value] of Object.entries(raw)) {
		const camelKey = version === "v1" ? (KEY_ALIASES[key] ?? key) : key;
		result[camelKey] = value;
	}
	return result as DeprecatedSpec;
}

/**
 * Read a boolean keyword the way the Lua reference validator does.
 * A schema file is YAML 1.2, so `yes` and `no` are strings, and only `true` and `false` name a boolean, in any case.
 *
 * @param value - Raw keyword value.
 * @returns The boolean, or undefined for any other value.
 */
export function readBooleanKeyword(value: unknown): boolean | undefined {
	if (typeof value === "boolean") {
		return value;
	}
	const word = typeof value === "string" ? value.toLowerCase() : undefined;
	if (word === "true") {
		return true;
	}
	if (word === "false") {
		return false;
	}
	return undefined;
}

/**
 * Descriptor keywords that take a boolean.
 * `additionalProperties` can also hold a descriptor, and `deprecated` is not listed, because a string there is a message.
 */
export const BOOLEAN_KEYWORDS: ReadonlySet<string> = new Set([
	"required",
	"uniqueItems",
	"enumCaseInsensitive",
	"additionalProperties",
]);

/**
 * A type that the meta-schema gives the value of a descriptor keyword.
 */
export interface KeywordValueType {
	/** Whether a value has the type. */
	test(value: unknown): boolean;
	/** How to write a value of the type, for a message: "write <hint>". */
	readonly hint: string;
	/**
	 * Read a value as the Lua validator reads it: a numeric bound written as
	 * text becomes a number, an alias that is not a string is skipped, and any
	 * other value of the wrong type gives undefined.
	 */
	read(value: unknown): unknown;
}

function readNumber(value: unknown): unknown {
	return typeof value === "number" ? value : typeof value === "string" ? luaToNumber(value) : undefined;
}

function exact(test: (value: unknown) => boolean, hint: string): KeywordValueType {
	return { test, hint, read: (value) => (test(value) ? value : undefined) };
}

const NUMBER: KeywordValueType = { test: (value) => typeof value === "number", hint: "a number", read: readNumber };
const INTEGER: KeywordValueType = { test: Number.isInteger, hint: "a whole number", read: readNumber };
const STRING = exact((value) => typeof value === "string", "a string");
const ARRAY = exact(Array.isArray, "an array");
const MAPPING = exact((value) => !!value && typeof value === "object" && !Array.isArray(value), "a mapping");
const STRINGS: KeywordValueType = {
	test: (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string"),
	hint: "an array of strings",
	read: (value) => (Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : undefined),
};

const KEYWORD_VALUE_TYPES: Readonly<Record<string, KeywordValueType>> = {
	min: NUMBER,
	max: NUMBER,
	exclusiveMinimum: NUMBER,
	exclusiveMaximum: NUMBER,
	multipleOf: NUMBER,
	minLength: INTEGER,
	maxLength: INTEGER,
	minItems: INTEGER,
	maxItems: INTEGER,
	description: STRING,
	title: STRING,
	format: STRING,
	pattern: STRING,
	propertyNames: STRING,
	contentEncoding: STRING,
	contentMediaType: STRING,
	enum: ARRAY,
	examples: ARRAY,
	aliases: STRINGS,
	dependentRequired: MAPPING,
	completion: MAPPING,
};

/**
 * The type that the meta-schema gives the value of a descriptor keyword.
 *
 * @param keyword - The normalised name of the keyword.
 * @returns The type, or undefined for a keyword with no single type.
 */
export function keywordValueType(keyword: string): KeywordValueType | undefined {
	return Object.hasOwn(KEYWORD_VALUE_TYPES, keyword) ? KEYWORD_VALUE_TYPES[keyword] : undefined;
}

/**
 * Descriptor keys of the v1 vocabulary that v2 does not have, such as `min`
 * and `pattern-exact`. A v2 reader ignores them, as the Lua validator does.
 */
const V1_ONLY_FIELD_PROPERTIES: ReadonlySet<string> = new Set(
	[...ALLOWED_FIELD_PROPERTIES].filter((key) => !ALLOWED_FIELD_PROPERTIES_V2.has(key)),
);

/**
 * Normalise a raw field descriptor from YAML, converting kebab-case keys to camelCase.
 * A v2 descriptor keeps its v2 keys only, and reads `minimum` and `maximum` as `min` and `max`.
 *
 * @param raw - Raw field descriptor object from YAML
 * @param version - Schema version that the descriptor belongs to
 * @returns Normalised FieldDescriptor
 */
export function normaliseFieldDescriptor(raw: Record<string, unknown>, version: SchemaVersion = "v1"): FieldDescriptor {
	const result: Record<string, unknown> = Object.create(null);

	for (const [key, value] of Object.entries(raw)) {
		if (version === "v2" && V1_ONLY_FIELD_PROPERTIES.has(key)) {
			continue;
		}
		const camelKey = KEY_ALIASES[key] ?? key;

		if (camelKey === "items" && value && typeof value === "object" && !Array.isArray(value)) {
			result[camelKey] = normaliseFieldDescriptor(value as Record<string, unknown>, version);
		} else if (camelKey === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
			result[camelKey] = normaliseFieldDescriptorMap(value as Record<string, unknown>, version);
		} else if (camelKey === "deprecated" && value && typeof value === "object" && !Array.isArray(value)) {
			result[camelKey] = normaliseDeprecatedSpec(value as Record<string, unknown>, version);
		} else if (camelKey === "additionalProperties" && value && typeof value === "object" && !Array.isArray(value)) {
			result[camelKey] = normaliseFieldDescriptor(value as Record<string, unknown>, version);
		} else if (BOOLEAN_KEYWORDS.has(camelKey)) {
			const flag = readBooleanKeyword(value);
			if (flag !== undefined) {
				result[camelKey] = flag;
			}
		} else {
			const valueType = keywordValueType(camelKey);
			const kept = valueType ? valueType.read(value) : value;
			if (kept !== undefined) {
				result[camelKey] = kept;
			}
		}
	}

	return result as FieldDescriptor;
}

/**
 * Normalise a map of field descriptors from YAML.
 *
 * @param raw - Raw object mapping field names to descriptors
 * @returns Normalised map of FieldDescriptor objects
 */
export function normaliseFieldDescriptorMap(
	raw: Record<string, unknown>,
	version: SchemaVersion = "v1",
): Record<string, FieldDescriptor> {
	const result: Record<string, FieldDescriptor> = Object.create(null);

	for (const [key, value] of Object.entries(raw)) {
		if (value && typeof value === "object" && !Array.isArray(value)) {
			result[key] = normaliseFieldDescriptor(value as Record<string, unknown>, version);
		}
	}

	return result;
}

/**
 * Normalise a raw shortcode schema from YAML.
 *
 * @param raw - Raw shortcode schema object from YAML
 * @returns Normalised ShortcodeSchema
 */
export function normaliseShortcodeSchema(raw: Record<string, unknown>, version: SchemaVersion = "v1"): ShortcodeSchema {
	const result: ShortcodeSchema = {};

	if (typeof raw["description"] === "string") {
		result.description = raw["description"];
	}

	if (Array.isArray(raw["arguments"])) {
		result.arguments = raw["arguments"].map((arg: unknown) => {
			if (arg && typeof arg === "object" && !Array.isArray(arg)) {
				const rawArg = arg as Record<string, unknown>;
				const normalised = normaliseFieldDescriptor(rawArg, version);
				return { ...normalised, name: String(rawArg["name"] ?? "") };
			}
			return { name: "" };
		});
	}

	if (raw["attributes"] && typeof raw["attributes"] === "object" && !Array.isArray(raw["attributes"])) {
		result.attributes = normaliseFieldDescriptorMap(raw["attributes"] as Record<string, unknown>, version);
	}

	if (Array.isArray(raw["required"])) {
		const attributes: Record<string, FieldDescriptor> = result.attributes ?? Object.create(null);
		for (const name of raw["required"]) {
			if (typeof name !== "string") {
				continue;
			}
			const declared = findDeclaredField(attributes, name);
			if (declared === undefined) {
				attributes[name] = { required: true };
			} else {
				attributes[declared].required = true;
			}
		}
		result.attributes = attributes;
	}

	return result;
}

/**
 * The spellings under which the Lua validator reads a name: as written, then
 * underscored, then hyphenated.
 */
export function nameSpellings(name: string): string[] {
	return [name, name.replace(/-/g, "_"), name.replace(/_/g, "-")];
}

/**
 * Tell whether a name is written, under any of its spellings.
 *
 * @param written - The names written in the document, as keys.
 * @param name - The name to look for.
 */
export function isWrittenAs(written: Record<string, unknown>, name: string): boolean {
	return nameSpellings(name).some((spelling) => Object.hasOwn(written, spelling));
}

/**
 * Find the field that a name refers to, as the Lua validator resolves it: a
 * declared name first, then an alias, each in its written, underscored and
 * hyphenated spelling.
 *
 * @param fields - Descriptors by declared name.
 * @param name - The name to resolve.
 * @returns The declared name, or undefined when no field declares the name.
 */
export function findDeclaredField(fields: Record<string, FieldDescriptor>, name: string): string | undefined {
	const spellings = nameSpellings(name);
	const declared = spellings.find((spelling) => Object.hasOwn(fields, spelling));
	if (declared !== undefined) {
		return declared;
	}
	return Object.keys(fields).find((key) => {
		const aliases = fields[key].aliases;
		return Array.isArray(aliases) && aliases.some((alias) => spellings.includes(alias));
	});
}

/**
 * Normalise a raw schema from YAML to an ExtensionSchema.
 *
 * @param raw - Raw schema data from YAML parsing
 * @returns Normalised ExtensionSchema
 */
export function normaliseSchema(raw: RawSchema): ExtensionSchema {
	const result: ExtensionSchema = {};

	// Preserve the $schema version URI when present.
	if (typeof raw["$schema"] === "string") {
		result.$schema = raw["$schema"];
	}

	const version = resolveSchemaVersion(result.$schema);

	// `optionsKey` is v2-only, so a v1 schema keeps reading `extensions.<name>`.
	// A key that the validator would refuse is dropped, as the Lua reader does.
	if (version === "v2" && isValidOptionsKey(raw.optionsKey)) {
		result.optionsKey = raw.optionsKey;
	}

	if (raw.options && typeof raw.options === "object" && !Array.isArray(raw.options)) {
		result.options = normaliseFieldDescriptorMap(raw.options, version);
	}

	if (raw.shortcodes && typeof raw.shortcodes === "object") {
		const shortcodes: Record<string, ShortcodeSchema> = Object.create(null);
		for (const [key, value] of Object.entries(raw.shortcodes)) {
			if (value && typeof value === "object" && !Array.isArray(value)) {
				shortcodes[key] = normaliseShortcodeSchema(value as Record<string, unknown>, version);
			}
		}
		result.shortcodes = shortcodes;
	}

	if (raw.formats && typeof raw.formats === "object") {
		const formats: Record<string, Record<string, FieldDescriptor>> = Object.create(null);
		for (const [formatName, formatValue] of Object.entries(raw.formats)) {
			if (formatValue && typeof formatValue === "object" && !Array.isArray(formatValue)) {
				formats[formatName] = normaliseFieldDescriptorMap(formatValue as Record<string, unknown>, version);
			}
		}
		result.formats = formats;
	}

	if (Array.isArray(raw.projects)) {
		result.projects = raw.projects.filter((v): v is string => typeof v === "string");
	}

	if (raw.attributes && typeof raw.attributes === "object" && !Array.isArray(raw.attributes)) {
		const groups: Record<string, Record<string, FieldDescriptor>> = Object.create(null);
		for (const [groupKey, groupValue] of Object.entries(raw.attributes as Record<string, unknown>)) {
			if (groupValue && typeof groupValue === "object" && !Array.isArray(groupValue)) {
				groups[groupKey] = normaliseFieldDescriptorMap(groupValue as Record<string, unknown>, version);
			}
		}
		result.attributes = groups;
	}

	if (raw.classes && typeof raw.classes === "object" && !Array.isArray(raw.classes)) {
		const classes: Record<string, ClassDefinition> = Object.create(null);
		for (const [className, classDef] of Object.entries(raw.classes as Record<string, unknown>)) {
			if (classDef && typeof classDef === "object" && !Array.isArray(classDef)) {
				const rawDef = classDef as Record<string, unknown>;
				const definition: ClassDefinition = {};
				if (typeof rawDef["description"] === "string") {
					definition.description = rawDef["description"];
				}
				classes[className] = definition;
			}
		}
		result.classes = classes;
	}

	if (raw.cells && typeof raw.cells === "object" && !Array.isArray(raw.cells)) {
		const cells: Record<string, CellSchema> = Object.create(null);
		for (const [language, cellDef] of Object.entries(raw.cells)) {
			if (cellDef && typeof cellDef === "object" && !Array.isArray(cellDef)) {
				const rawCell = cellDef as Record<string, unknown>;
				const cell: CellSchema = {};
				if (typeof rawCell["description"] === "string") {
					cell.description = rawCell["description"];
				}
				const rawOptions = rawCell["options"];
				if (rawOptions && typeof rawOptions === "object" && !Array.isArray(rawOptions)) {
					cell.options = normaliseFieldDescriptorMap(rawOptions as Record<string, unknown>, version);
				}
				cells[language] = cell;
			}
		}
		result.cells = cells;
	}

	return result;
}

/**
 * Check whether a type spec includes a given type name.
 *
 * @param typeSpec - Type spec (string, string array, or undefined).
 * @param name - Type name to look for.
 * @returns True if the type spec includes the given name.
 */
export function typeIncludes(typeSpec: string | string[] | undefined, name: string): boolean {
	if (Array.isArray(typeSpec)) {
		return typeSpec.includes(name);
	}
	return typeSpec === name;
}

/**
 * Format a type spec for display (e.g., "number | boolean").
 *
 * @param typeSpec - Type spec (string, string array, or undefined).
 * @returns Human-readable type string.
 */
export function formatType(typeSpec: string | string[] | undefined): string {
	if (Array.isArray(typeSpec)) {
		return typeSpec.join(" | ");
	}
	return typeSpec ?? "";
}
