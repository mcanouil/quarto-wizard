/**
 * @title Schema-Derived Constants
 * @description Derives validation constants and completion metadata from the
 * JSON Schema meta-schema (extension-schema.json).
 *
 * All derivation runs once at module load time.
 *
 * @module validation
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const metaSchema = require("./extension-schema.json") as MetaSchemaShape;
const metaSchemaV2 = require("./extension-schema-v2.json") as MetaSchemaShape;

interface MetaSchemaShape {
	$schema: string;
	$id: string;
	title: string;
	description: string;
	type: string;
	additionalProperties: boolean;
	properties: Record<string, Record<string, unknown>>;
	$defs: {
		typeEnum: { type: string; enum: string[] };
		fieldDescriptor: {
			type: string;
			additionalProperties: boolean;
			properties: Record<string, Record<string, unknown>>;
		};
		shortcodeEntry: {
			type: string;
			additionalProperties: boolean;
			properties: Record<string, Record<string, unknown>>;
		};
		[key: string]: Record<string, unknown>;
	};
	[key: string]: unknown;
}

// Re-export the raw meta-schemas for consumers that need the full object.
export const SCHEMA_META_SCHEMA: Record<string, unknown> = metaSchema;
export const SCHEMA_META_SCHEMA_V2: Record<string, unknown> = metaSchemaV2;

// ---------------------------------------------------------------------------
// Core validation constants — v1 (default).
// ---------------------------------------------------------------------------

/** Allowed top-level keys in a v1 schema definition file. */
export const ALLOWED_TOP_LEVEL_KEYS = new Set<string>(Object.keys(metaSchema.properties));

/** Allowed properties on a v1 field descriptor (both camelCase and kebab-case). */
export const ALLOWED_FIELD_PROPERTIES = new Set<string>(Object.keys(metaSchema.$defs.fieldDescriptor.properties));

/** Allowed type values for a field descriptor (same in v1 and v2). */
export const ALLOWED_TYPES = new Set<string>(metaSchema.$defs.typeEnum.enum);

/** Allowed top-level keys inside a v1 shortcode entry. */
export const ALLOWED_SHORTCODE_KEYS = new Set<string>(Object.keys(metaSchema.$defs.shortcodeEntry.properties));

// ---------------------------------------------------------------------------
// Core validation constants — v2.
// ---------------------------------------------------------------------------

/** Allowed top-level keys in a v2 schema definition file. */
export const ALLOWED_TOP_LEVEL_KEYS_V2 = new Set<string>(Object.keys(metaSchemaV2.properties));

/** Allowed properties on a v2 field descriptor (camelCase only). */
export const ALLOWED_FIELD_PROPERTIES_V2 = new Set<string>(Object.keys(metaSchemaV2.$defs.fieldDescriptor.properties));

/** Allowed top-level keys inside a v2 shortcode entry. */
export const ALLOWED_SHORTCODE_KEYS_V2 = new Set<string>(Object.keys(metaSchemaV2.$defs.shortcodeEntry.properties));

const optionsKeyShape = metaSchemaV2.properties["optionsKey"] as {
	pattern: string;
	not: { enum: string[] };
};

/** Description of the `optionsKey` keyword, from the v2 meta-schema. */
export const OPTIONS_KEY_DESCRIPTION: string = (optionsKeyShape as { description?: string }).description ?? "";

/** Pattern that a schema `optionsKey` must match. */
export const OPTIONS_KEY_PATTERN = new RegExp(optionsKeyShape.pattern);

/** Top-level metadata keys that Quarto reserves, so an `optionsKey` cannot use them. */
export const OPTIONS_KEY_RESERVED: ReadonlySet<string> = new Set(optionsKeyShape.not.enum);

/** Report whether a value can name the metadata key of an extension's options. */
export function isValidOptionsKey(value: unknown): value is string {
	return typeof value === "string" && OPTIONS_KEY_PATTERN.test(value) && !OPTIONS_KEY_RESERVED.has(value);
}

/** Look up the allowed-property sets for a given schema version. */
export function allowedSetsFor(version: "v1" | "v2"): {
	topLevel: ReadonlySet<string>;
	fieldDescriptor: ReadonlySet<string>;
	shortcodeEntry: ReadonlySet<string>;
} {
	if (version === "v2") {
		return {
			topLevel: ALLOWED_TOP_LEVEL_KEYS_V2,
			fieldDescriptor: ALLOWED_FIELD_PROPERTIES_V2,
			shortcodeEntry: ALLOWED_SHORTCODE_KEYS_V2,
		};
	}
	return {
		topLevel: ALLOWED_TOP_LEVEL_KEYS,
		fieldDescriptor: ALLOWED_FIELD_PROPERTIES,
		shortcodeEntry: ALLOWED_SHORTCODE_KEYS,
	};
}

// ---------------------------------------------------------------------------
// Metadata for the completion provider (field descriptors).
// ---------------------------------------------------------------------------

interface PropertyMeta {
	description?: string;
	type?: string;
	"x-yaml-hidden"?: boolean;
	"x-boolean-property"?: boolean;
	"x-nested-property"?: boolean;
	"x-snippet"?: string;
	"x-shortcode-argument-only"?: boolean;
}

function deriveFieldDescriptorMetadata() {
	const props = metaSchema.$defs.fieldDescriptor.properties as Record<string, PropertyMeta>;

	const booleanProperties = new Set<string>();
	const nestedProperties = new Set<string>();
	const yamlHidden = new Set<string>();
	const valueTriggerProperties = new Set<string>();
	const propertyDocs: Record<string, string> = {};
	const snippetOverrides: Record<string, string> = {};
	const shortcodeArgumentOnly = new Set<string>();

	for (const [key, meta] of Object.entries(props)) {
		if (meta["x-yaml-hidden"]) {
			yamlHidden.add(key);
		}
		if (meta["x-boolean-property"] || meta.type === "boolean") {
			booleanProperties.add(key);
		}
		if (meta["x-nested-property"]) {
			nestedProperties.add(key);
		}
		if (meta["x-snippet"]) {
			snippetOverrides[key] = meta["x-snippet"];
		}
		if (meta["x-shortcode-argument-only"]) {
			shortcodeArgumentOnly.add(key);
		}
		if (meta.description) {
			propertyDocs[key] = meta.description;
		}
	}

	// "type" is always a value-trigger property, plus all booleans.
	valueTriggerProperties.add("type");
	for (const key of booleanProperties) {
		valueTriggerProperties.add(key);
	}

	return {
		booleanProperties,
		nestedProperties,
		yamlHidden,
		valueTriggerProperties,
		propertyDocs,
		snippetOverrides,
		shortcodeArgumentOnly,
	};
}

export const fieldDescriptorMetadata = deriveFieldDescriptorMetadata();

// ---------------------------------------------------------------------------
// Metadata for the completion provider (shortcode entries).
// ---------------------------------------------------------------------------

function deriveShortcodeEntryMetadata() {
	const props = metaSchema.$defs.shortcodeEntry.properties as Record<string, PropertyMeta>;

	const propertyDocs: Record<string, string> = {};
	const snippetOverrides: Record<string, string> = {};
	const nestedProperties = new Set<string>();

	for (const [key, meta] of Object.entries(props)) {
		if (meta.description) {
			propertyDocs[key] = meta.description;
		}
		if (meta["x-snippet"]) {
			snippetOverrides[key] = meta["x-snippet"];
		}
		if (meta["x-nested-property"]) {
			nestedProperties.add(key);
		}
	}

	return { propertyDocs, snippetOverrides, nestedProperties };
}

export const shortcodeEntryMetadata = deriveShortcodeEntryMetadata();

// ---------------------------------------------------------------------------
// Metadata for the completion provider (root keys).
// ---------------------------------------------------------------------------

function deriveRootKeyMetadata() {
	const props = metaSchema.properties as Record<string, PropertyMeta>;

	const yamlHidden = new Set<string>();
	const propertyDocs: Record<string, string> = {};

	for (const [key, meta] of Object.entries(props)) {
		if (meta["x-yaml-hidden"]) {
			yamlHidden.add(key);
		}
		if (meta.description) {
			propertyDocs[key] = meta.description;
		}
	}

	return { yamlHidden, propertyDocs };
}

export const rootKeyMetadata = deriveRootKeyMetadata();
