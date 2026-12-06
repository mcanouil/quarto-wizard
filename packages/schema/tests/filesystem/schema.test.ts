import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
	normaliseFieldDescriptor,
	normaliseFieldDescriptorMap,
	normaliseShortcodeSchema,
	normaliseSchema,
	typeIncludes,
	formatType,
	SCHEMA_VERSION_URI,
} from "../../src/types/schema.js";
import { findSchemaFile, parseSchemaContent, parseSchemaFile, readSchema } from "../../src/filesystem/schema.js";
import { SchemaCache } from "../../src/filesystem/schema-cache.js";
import { SchemaError } from "../../src/errors.js";
import { validateFieldValue } from "../../src/validation/field-value.js";

describe("normaliseFieldDescriptor", () => {
	it("reads a boolean keyword only from a boolean or the string true or false", () => {
		const result = normaliseFieldDescriptor({
			required: "yes",
			"enum-case-insensitive": "True",
			additionalProperties: "FALSE",
		});

		expect(result.required).toBeUndefined();
		expect(result.enumCaseInsensitive).toBe(true);
		expect(result.additionalProperties).toBe(false);
	});

	it("passes through camelCase keys unchanged", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			required: true,
			description: "A test field",
		});

		expect(result.type).toBe("string");
		expect(result.required).toBe(true);
		expect(result.description).toBe("A test field");
	});

	it("converts kebab-case keys to camelCase", () => {
		const result = normaliseFieldDescriptor({
			"enum-case-insensitive": true,
			"pattern-exact": true,
			"min-length": 3,
			"max-length": 50,
		});

		expect(result.enumCaseInsensitive).toBe(true);
		expect(result.patternExact).toBe(true);
		expect(result.minLength).toBe(3);
		expect(result.maxLength).toBe(50);
	});

	it("normalises nested items descriptor", () => {
		const result = normaliseFieldDescriptor({
			type: "array",
			items: {
				type: "string",
				"min-length": 1,
			},
		});

		expect(result.items).toBeDefined();
		expect(result.items!.type).toBe("string");
		expect(result.items!.minLength).toBe(1);
	});

	it("normalises nested properties descriptors", () => {
		const result = normaliseFieldDescriptor({
			type: "object",
			properties: {
				name: { type: "string", "max-length": 100 },
				count: { type: "number", min: 0 },
			},
		});

		expect(result.properties).toBeDefined();
		expect(result.properties!["name"].type).toBe("string");
		expect(result.properties!["name"].maxLength).toBe(100);
		expect(result.properties!["count"].type).toBe("number");
		expect(result.properties!["count"].min).toBe(0);
	});

	it("handles enum and default values", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			enum: ["left", "right", "center"],
			default: "left",
		});

		expect(result.enum).toEqual(["left", "right", "center"]);
		expect(result.default).toBe("left");
	});

	it("handles aliases and deprecated string", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			aliases: ["old-name"],
			deprecated: "Use new-field instead",
		});

		expect(result.aliases).toEqual(["old-name"]);
		expect(result.deprecated).toBe("Use new-field instead");
	});

	it("handles deprecated boolean", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			deprecated: true,
		});

		expect(result.deprecated).toBe(true);
	});

	it("normalises deprecated object with replace-with", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			deprecated: {
				since: "1.2",
				message: "Use colour instead.",
				"replace-with": "colour",
			},
		});

		expect(typeof result.deprecated).toBe("object");
		const spec = result.deprecated as { since: string; message: string; replaceWith: string };
		expect(spec.since).toBe("1.2");
		expect(spec.message).toBe("Use colour instead.");
		expect(spec.replaceWith).toBe("colour");
	});

	it("handles completion spec", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			completion: {
				type: "file",
				extensions: [".lua"],
			},
		});

		expect(result.completion).toBeDefined();
		expect(result.completion!.type).toBe("file");
		expect(result.completion!.extensions).toEqual([".lua"]);
	});

	it("preserves type when it is an array of strings", () => {
		const result = normaliseFieldDescriptor({
			type: ["number", "boolean"],
			default: 100,
		});

		expect(result.type).toEqual(["number", "boolean"]);
		expect(result.default).toBe(100);
	});
});

describe("normaliseFieldDescriptorMap", () => {
	it("normalises a map of field descriptors", () => {
		const result = normaliseFieldDescriptorMap({
			theme: { type: "string", "enum-case-insensitive": true },
			count: { type: "number", min: 1, max: 100 },
		});

		expect(result["theme"].type).toBe("string");
		expect(result["theme"].enumCaseInsensitive).toBe(true);
		expect(result["count"].min).toBe(1);
		expect(result["count"].max).toBe(100);
	});

	it("skips non-object entries", () => {
		const result = normaliseFieldDescriptorMap({
			valid: { type: "string" },
			invalid: "not an object" as unknown as Record<string, unknown>,
		});

		expect(result["valid"]).toBeDefined();
		expect(result["invalid"]).toBeUndefined();
	});
});

describe("normaliseShortcodeSchema", () => {
	it("normalises a shortcode with arguments and attributes", () => {
		const result = normaliseShortcodeSchema({
			description: "A test shortcode",
			arguments: [
				{ name: "src", type: "string", required: true },
				{ name: "alt", type: "string" },
			],
			attributes: {
				width: { type: "number", min: 0 },
				caption: { type: "string", "max-length": 200 },
			},
		});

		expect(result.description).toBe("A test shortcode");
		expect(result.arguments).toHaveLength(2);
		expect(result.arguments![0].name).toBe("src");
		expect(result.arguments![0].required).toBe(true);
		expect(result.attributes!["width"].min).toBe(0);
		expect(result.attributes!["caption"].maxLength).toBe(200);
	});

	it("handles missing optional fields", () => {
		const result = normaliseShortcodeSchema({});

		expect(result.description).toBeUndefined();
		expect(result.arguments).toBeUndefined();
		expect(result.attributes).toBeUndefined();
	});

	it("folds the shortcode-level required list into the attributes", () => {
		const result = normaliseShortcodeSchema({
			required: ["size", "font_family", "label", "undeclared", 3],
			attributes: {
				size: { type: "number" },
				"font-family": { type: "string" },
				caption: { type: "string", aliases: ["label"] },
				colour: { type: "string" },
			},
		});

		expect(result.attributes!["size"].required).toBe(true);
		expect(result.attributes!["font-family"].required).toBe(true);
		expect(result.attributes!["caption"].required).toBe(true);
		expect(result.attributes!["colour"].required).toBeUndefined();
		expect(result.attributes!["undeclared"]).toEqual({ required: true });
		expect(Object.keys(result.attributes!)).toHaveLength(5);
	});

	it("reads a required list on a shortcode that declares no attributes", () => {
		const result = normaliseShortcodeSchema({ required: ["src"] });

		expect(result.attributes).toEqual({ src: { required: true } });
	});

	it("preserves file-path completion spec on arguments", () => {
		const result = normaliseShortcodeSchema({
			description: "Include external content",
			arguments: [
				{
					name: "file",
					type: "string",
					required: true,
					completion: { type: "file", extensions: [".md", ".qmd"] },
				},
			],
		});

		expect(result.arguments).toHaveLength(1);
		expect(result.arguments![0].completion).toBeDefined();
		expect(result.arguments![0].completion!.type).toBe("file");
		expect(result.arguments![0].completion!.extensions).toEqual([".md", ".qmd"]);
	});
});

const V2_URI = "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json";

describe("normaliseSchema", () => {
	it("drops optionsKey in a v1 schema", () => {
		expect(
			normaliseSchema({
				$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json",
				optionsKey: "revealjs-demo",
			}).optionsKey,
		).toBeUndefined();
		expect(normaliseSchema({ optionsKey: "revealjs-demo" }).optionsKey).toBeUndefined();
	});

	it("copies optionsKey when it is a string", () => {
		expect(normaliseSchema({ $schema: V2_URI, optionsKey: "revealjs-demo" }).optionsKey).toBe("revealjs-demo");
	});

	it("drops optionsKey when it is reserved or malformed", () => {
		expect(normaliseSchema({ $schema: V2_URI, optionsKey: "extensions" }).optionsKey).toBeUndefined();
		expect(normaliseSchema({ $schema: V2_URI, optionsKey: "format" }).optionsKey).toBeUndefined();
		expect(normaliseSchema({ $schema: V2_URI, optionsKey: "1bad" }).optionsKey).toBeUndefined();
	});

	it("drops optionsKey when it is not a string", () => {
		expect(normaliseSchema({ $schema: V2_URI, optionsKey: 3 }).optionsKey).toBeUndefined();
	});

	it("normalises all five sections", () => {
		const result = normaliseSchema({
			options: {
				theme: { type: "string" },
			},
			shortcodes: {
				img: { description: "Image shortcode" },
			},
			formats: {
				html: {
					toc: { type: "boolean", default: true },
				},
			},
			projects: ["my-website"],
			attributes: {
				_any: {
					width: { type: "number" },
				},
			},
		});

		expect(result.options).toBeDefined();
		expect(result.options!["theme"].type).toBe("string");
		expect(result.shortcodes).toBeDefined();
		expect(result.shortcodes!["img"].description).toBe("Image shortcode");
		expect(result.formats).toBeDefined();
		expect(result.formats!["html"]["toc"].type).toBe("boolean");
		expect(result.projects).toBeDefined();
		expect(result.projects).toEqual(["my-website"]);
		expect(result.attributes).toBeDefined();
		expect(result.attributes!["_any"]["width"].type).toBe("number");
	});

	it("returns empty object for empty schema", () => {
		const result = normaliseSchema({});

		expect(result.options).toBeUndefined();
		expect(result.shortcodes).toBeUndefined();
		expect(result.formats).toBeUndefined();
		expect(result.projects).toBeUndefined();
		expect(result.attributes).toBeUndefined();
	});
});

describe("parseSchemaContent", () => {
	it("parses valid YAML with options", () => {
		const yamlContent = `
options:
  theme:
    type: string
    enum:
      - light
      - dark
    default: light
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options).toBeDefined();
		expect(schema.options!["theme"].type).toBe("string");
		expect(schema.options!["theme"].enum).toEqual(["light", "dark"]);
		expect(schema.options!["theme"].default).toBe("light");
	});

	it("parses valid YAML with shortcodes", () => {
		const yamlContent = `
shortcodes:
  placeholder:
    description: Generates placeholder images
    arguments:
      - name: width
        type: number
        required: true
    attributes:
      format:
        type: string
        enum:
          - png
          - jpg
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.shortcodes).toBeDefined();
		expect(schema.shortcodes!["placeholder"].description).toBe("Generates placeholder images");
		expect(schema.shortcodes!["placeholder"].arguments).toHaveLength(1);
		expect(schema.shortcodes!["placeholder"].arguments![0].name).toBe("width");
		expect(schema.shortcodes!["placeholder"].attributes!["format"].enum).toEqual(["png", "jpg"]);
	});

	it("parses kebab-case keys and normalises to camelCase", () => {
		const yamlContent = `
options:
  name:
    type: string
    min-length: 1
    max-length: 100
    enum-case-insensitive: true
    pattern-exact: false
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options!["name"].minLength).toBe(1);
		expect(schema.options!["name"].maxLength).toBe(100);
		expect(schema.options!["name"].enumCaseInsensitive).toBe(true);
		expect(schema.options!["name"].patternExact).toBe(false);
	});

	it("parses attributes section with class grouping", () => {
		const yamlContent = `
attributes:
  _any:
    width:
      type: number
      min: 0
    height:
      type: number
      min: 0
  panel:
    title:
      type: string
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.attributes).toBeDefined();
		expect(schema.attributes!["_any"]["width"].type).toBe("number");
		expect(schema.attributes!["_any"]["height"].min).toBe(0);
		expect(schema.attributes!["panel"]["title"].type).toBe("string");
	});

	it("parses formats section with nested format options", () => {
		const yamlContent = `
formats:
  html:
    toc:
      type: boolean
      default: true
  pdf:
    margin:
      type: string
      default: 1in
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.formats).toBeDefined();
		expect(schema.formats!["html"]["toc"].type).toBe("boolean");
		expect(schema.formats!["pdf"]["margin"].default).toBe("1in");
	});

	it("parses shortcode argument with file-path completion spec", () => {
		const yamlContent = `
shortcodes:
  external:
    description: Include external content
    arguments:
      - name: file
        type: string
        required: true
        completion:
          type: file
          extensions:
            - .md
            - .qmd
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.shortcodes).toBeDefined();
		expect(schema.shortcodes!["external"].arguments).toHaveLength(1);
		const arg = schema.shortcodes!["external"].arguments![0];
		expect(arg.name).toBe("file");
		expect(arg.completion).toBeDefined();
		expect(arg.completion!.type).toBe("file");
		expect(arg.completion!.extensions).toEqual([".md", ".qmd"]);
	});

	it("throws SchemaError on empty content", () => {
		expect(() => parseSchemaContent("")).toThrow(SchemaError);
	});

	it("reads content with comments only as empty content", () => {
		expect(() => parseSchemaContent("# no options yet\n")).toThrow("Schema file is empty or invalid");
	});

	it("throws SchemaError on invalid YAML", () => {
		expect(() => parseSchemaContent("title: [invalid")).toThrow(SchemaError);
	});

	it("throws SchemaError on YAML array at root level", () => {
		expect(() => parseSchemaContent("- item1\n- item2")).toThrow(SchemaError);
	});

	it("throws SchemaError on YAML scalar at root level", () => {
		expect(() => parseSchemaContent("just a string")).toThrow(SchemaError);
	});

	it("includes source path in error for empty content", () => {
		expect(() => parseSchemaContent("", "/path/to/schema.yml")).toThrow(/schema/i);
	});

	it("parses deprecated object form with replace-with", () => {
		const yamlContent = `
options:
  old_colour:
    type: string
    deprecated:
      since: "1.2"
      message: "Use colour instead."
      replace-with: colour
  colour:
    type: string
`;

		const schema = parseSchemaContent(yamlContent);

		const deprecated = schema.options!["old_colour"].deprecated;
		expect(typeof deprecated).toBe("object");
		const spec = deprecated as { since: string; message: string; replaceWith: string };
		expect(spec.since).toBe("1.2");
		expect(spec.message).toBe("Use colour instead.");
		expect(spec.replaceWith).toBe("colour");
	});

	it("handles minimal schema with only one section", () => {
		const yamlContent = `
options:
  enabled:
    type: boolean
    default: true
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options).toBeDefined();
		expect(schema.shortcodes).toBeUndefined();
		expect(schema.formats).toBeUndefined();
		expect(schema.projects).toBeUndefined();
		expect(schema.attributes).toBeUndefined();
	});

	it("parses nested field descriptors with items and properties", () => {
		const yamlContent = `
options:
  tags:
    type: array
    items:
      type: string
      min-length: 1
  config:
    type: object
    properties:
      name:
        type: string
        required: true
      nested:
        type: object
        properties:
          level:
            type: number
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options!["tags"].items).toBeDefined();
		expect(schema.options!["tags"].items!.type).toBe("string");
		expect(schema.options!["tags"].items!.minLength).toBe(1);
		expect(schema.options!["config"].properties).toBeDefined();
		expect(schema.options!["config"].properties!["name"].required).toBe(true);
		expect(schema.options!["config"].properties!["nested"].properties!["level"].type).toBe("number");
	});

	it("round-trips union type from YAML", () => {
		const yamlContent = `
options:
  fadeInAndOut:
    type: [number, boolean]
    default: 100
    description: "Duration in ms. Set to false to disable."
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options!["fadeInAndOut"].type).toEqual(["number", "boolean"]);
		expect(schema.options!["fadeInAndOut"].default).toBe(100);
	});

	it("parses a cells section and normalises its option descriptors", () => {
		const yamlContent = `
cells:
  typst:
    description: "d"
    options:
      dpi:
        type: integer
        min: 1
`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.cells!["typst"].description).toBe("d");
		expect(schema.cells!["typst"].options!["dpi"].min).toBe(1);
	});
});

describe("typeIncludes", () => {
	it("returns true for matching single string", () => {
		expect(typeIncludes("boolean", "boolean")).toBe(true);
	});

	it("returns false for non-matching single string", () => {
		expect(typeIncludes("string", "boolean")).toBe(false);
	});

	it("returns true when array contains the type", () => {
		expect(typeIncludes(["number", "boolean"], "boolean")).toBe(true);
	});

	it("returns false when array does not contain the type", () => {
		expect(typeIncludes(["number", "boolean"], "string")).toBe(false);
	});

	it("returns false for undefined", () => {
		expect(typeIncludes(undefined, "boolean")).toBe(false);
	});
});

describe("formatType", () => {
	it("returns single type name unchanged", () => {
		expect(formatType("number")).toBe("number");
	});

	it("joins array types with pipe separator", () => {
		expect(formatType(["number", "boolean"])).toBe("number | boolean");
	});

	it("returns empty string for undefined", () => {
		expect(formatType(undefined)).toBe("");
	});
});

describe("filesystem schema functions", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	describe("findSchemaFile", () => {
		it("finds _schema.yml", () => {
			const schemaPath = path.join(tempDir, "_schema.yml");
			fs.writeFileSync(schemaPath, "options:\n  test:\n    type: string\n");

			const result = findSchemaFile(tempDir);

			expect(result).toBe(schemaPath);
		});

		it("finds _schema.yaml", () => {
			const schemaPath = path.join(tempDir, "_schema.yaml");
			fs.writeFileSync(schemaPath, "options:\n  test:\n    type: string\n");

			const result = findSchemaFile(tempDir);

			expect(result).toBe(schemaPath);
		});

		it("prefers .yml over .yaml", () => {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  a:\n    type: string\n");
			fs.writeFileSync(path.join(tempDir, "_schema.yaml"), "options:\n  b:\n    type: string\n");

			const result = findSchemaFile(tempDir);

			expect(result).toBe(path.join(tempDir, "_schema.yml"));
		});

		it("returns null when no schema exists", () => {
			const result = findSchemaFile(tempDir);

			expect(result).toBeNull();
		});
	});

	describe("parseSchemaFile", () => {
		it("parses a schema file", () => {
			const schemaPath = path.join(tempDir, "_schema.yml");
			fs.writeFileSync(schemaPath, "options:\n  enabled:\n    type: boolean\n    default: true\n");

			const schema = parseSchemaFile(schemaPath);

			expect(schema.options).toBeDefined();
			expect(schema.options!["enabled"].type).toBe("boolean");
			expect(schema.options!["enabled"].default).toBe(true);
		});

		it("throws SchemaError for non-existent file", () => {
			const schemaPath = path.join(tempDir, "nonexistent.yml");

			expect(() => parseSchemaFile(schemaPath)).toThrow(SchemaError);
		});

		it("re-throws SchemaError from parsing", () => {
			const schemaPath = path.join(tempDir, "_schema.yml");
			fs.writeFileSync(schemaPath, "");

			expect(() => parseSchemaFile(schemaPath)).toThrow(SchemaError);
		});
	});

	describe("readSchema", () => {
		it("reads schema from directory", () => {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  theme:\n    type: string\n");

			const result = readSchema(tempDir);

			expect(result).not.toBeNull();
			expect(result!.schema.options!["theme"].type).toBe("string");
			expect(result!.filename).toBe("_schema.yml");
		});

		it("returns null when no schema in directory", () => {
			const result = readSchema(tempDir);

			expect(result).toBeNull();
		});
	});
});

describe("SchemaError", () => {
	it("has the correct error code", () => {
		const error = new SchemaError("test error");

		expect(error.code).toBe("SCHEMA_ERROR");
		expect(error.name).toBe("SchemaError");
	});

	it("includes schema path", () => {
		const error = new SchemaError("test error", { schemaPath: "/path/to/schema.yml" });

		expect(error.schemaPath).toBe("/path/to/schema.yml");
		expect(error.suggestion).toContain("/path/to/schema.yml");
	});

	it("preserves the cause chain", () => {
		const cause = new Error("original error");
		const error = new SchemaError("wrapped", { cause });

		expect(error.cause).toBe(cause);
	});
});

describe("SchemaCache", () => {
	let tempDir: string;
	let cache: SchemaCache;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-cache-test-"));
		cache = new SchemaCache();
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("returns null for directory without schema", () => {
		const result = cache.get(tempDir);

		expect(result).toBeNull();
	});

	it("loads and caches schema on first access", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  theme:\n    type: string\n");

		const result = cache.get(tempDir);

		expect(result).not.toBeNull();
		expect(result!.options!["theme"].type).toBe("string");
		expect(cache.has(tempDir)).toBe(true);
	});

	it("returns cached schema on subsequent access", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  theme:\n    type: string\n");

		const first = cache.get(tempDir);
		const second = cache.get(tempDir);

		expect(first).toBe(second);
	});

	it("invalidates a specific entry", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  theme:\n    type: string\n");

		cache.get(tempDir);
		expect(cache.has(tempDir)).toBe(true);

		cache.invalidate(tempDir);
		expect(cache.has(tempDir)).toBe(false);
	});

	it("invalidates all entries", () => {
		const tempDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "schema-cache-test2-"));
		try {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  a:\n    type: string\n");
			fs.writeFileSync(path.join(tempDir2, "_schema.yml"), "options:\n  b:\n    type: string\n");

			cache.get(tempDir);
			cache.get(tempDir2);
			expect(cache.has(tempDir)).toBe(true);
			expect(cache.has(tempDir2)).toBe(true);

			cache.invalidateAll();
			expect(cache.has(tempDir)).toBe(false);
			expect(cache.has(tempDir2)).toBe(false);
		} finally {
			fs.rmSync(tempDir2, { recursive: true, force: true });
		}
	});

	it("reloads schema after invalidation", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  theme:\n    type: string\n");

		const first = cache.get(tempDir);
		cache.invalidate(tempDir);

		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  colour:\n    type: string\n");

		const second = cache.get(tempDir);

		expect(first!.options!["theme"]).toBeDefined();
		expect(second!.options!["colour"]).toBeDefined();
		expect(second!.options!["theme"]).toBeUndefined();
	});

	it("reports has as false before first access", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  test:\n    type: string\n");

		expect(cache.has(tempDir)).toBe(false);

		cache.get(tempDir);
		expect(cache.has(tempDir)).toBe(true);
	});

	it("returns null for malformed schema file without throwing", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "- item1\n- item2\n");

		const result = cache.get(tempDir);

		expect(result).toBeNull();
	});

	it("returns null for schema with invalid YAML syntax without throwing", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "title: [invalid\n");

		const result = cache.get(tempDir);

		expect(result).toBeNull();
	});

	describe("error caching", () => {
		it("returns error message for invalid schemas", () => {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "");

			cache.get(tempDir);
			const error = cache.getError(tempDir);

			expect(error).not.toBeNull();
			expect(typeof error).toBe("string");
		});

		it("returns null for valid schemas", () => {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  test:\n    type: string\n");

			cache.get(tempDir);
			const error = cache.getError(tempDir);

			expect(error).toBeNull();
		});

		it("returns null for non-existent schemas", () => {
			cache.get(tempDir);
			const error = cache.getError(tempDir);

			expect(error).toBeNull();
		});

		it("clears error on invalidation", () => {
			fs.writeFileSync(path.join(tempDir, "_schema.yml"), "");

			cache.get(tempDir);
			expect(cache.getError(tempDir)).not.toBeNull();

			cache.invalidate(tempDir);
			expect(cache.getError(tempDir)).toBeNull();
		});
	});
});

describe("$schema key", () => {
	it("stores valid schema version URI on result", () => {
		const yamlContent = `$schema: ${SCHEMA_VERSION_URI}\noptions:\n  test:\n    type: string\n`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.$schema).toBe(SCHEMA_VERSION_URI);
	});

	it("warns on unknown schema version URI but still parses", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		try {
			const yamlContent = `$schema: https://example.com/unknown/v99\noptions:\n  test:\n    type: string\n`;

			const schema = parseSchemaContent(yamlContent);

			expect(warnSpy).toHaveBeenCalledOnce();
			expect(warnSpy.mock.calls[0][0]).toContain("Unknown schema version");
			expect(schema.options).toBeDefined();
			expect(schema.options!["test"].type).toBe("string");
		} finally {
			warnSpy.mockRestore();
		}
	});

	it("defaults to undefined when absent", () => {
		const yamlContent = `options:\n  test:\n    type: string\n`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.$schema).toBeUndefined();
	});

	it("is not treated as a section key", () => {
		const yamlContent = `$schema: ${SCHEMA_VERSION_URI}\noptions:\n  test:\n    type: string\n`;

		const schema = parseSchemaContent(yamlContent);

		expect(schema.options).toBeDefined();
		expect(schema.shortcodes).toBeUndefined();
		expect(schema.formats).toBeUndefined();
		expect(schema.projects).toBeUndefined();
		expect(schema.attributes).toBeUndefined();
	});
});

describe("JSON parsing", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-json-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("findSchemaFile finds _schema.json with precedence over .yml", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.json"), JSON.stringify({ options: { test: { type: "string" } } }));
		fs.writeFileSync(path.join(tempDir, "_schema.yml"), "options:\n  test:\n    type: number\n");

		const result = findSchemaFile(tempDir);

		expect(result).toBe(path.join(tempDir, "_schema.json"));
	});

	it("parseSchemaContent parses JSON content when format is json", () => {
		const jsonContent = JSON.stringify({
			options: {
				theme: { type: "string", enum: ["light", "dark"] },
			},
		});

		const schema = parseSchemaContent(jsonContent, undefined, "json");

		expect(schema.options).toBeDefined();
		expect(schema.options!["theme"].type).toBe("string");
		expect(schema.options!["theme"].enum).toEqual(["light", "dark"]);
	});

	it("preserves camelCase keys without conversion in JSON", () => {
		const jsonContent = JSON.stringify({
			options: {
				name: { type: "string", minLength: 1, maxLength: 100 },
				count: { type: "number", minItems: 2, maxItems: 10 },
			},
		});

		const schema = parseSchemaContent(jsonContent, undefined, "json");

		expect(schema.options!["name"].minLength).toBe(1);
		expect(schema.options!["name"].maxLength).toBe(100);
		expect(schema.options!["count"].minItems).toBe(2);
		expect(schema.options!["count"].maxItems).toBe(10);
	});

	it("throws SchemaError on invalid JSON", () => {
		expect(() => parseSchemaContent("{invalid json", undefined, "json")).toThrow(SchemaError);
	});
});

describe("KEY_ALIASES entries", () => {
	it("maps minimum to min", () => {
		const result = normaliseFieldDescriptor({ type: "number", minimum: 0 });

		expect(result.min).toBe(0);
	});

	it("maps maximum to max", () => {
		const result = normaliseFieldDescriptor({ type: "number", maximum: 100 });

		expect(result.max).toBe(100);
	});

	it("maps min-items to minItems", () => {
		const result = normaliseFieldDescriptor({ type: "array", "min-items": 1 });

		expect(result.minItems).toBe(1);
	});

	it("maps max-items to maxItems", () => {
		const result = normaliseFieldDescriptor({ type: "array", "max-items": 5 });

		expect(result.maxItems).toBe(5);
	});

	it("maps exclusive-minimum to exclusiveMinimum", () => {
		const result = normaliseFieldDescriptor({ type: "number", "exclusive-minimum": 0 });

		expect(result.exclusiveMinimum).toBe(0);
	});

	it("maps exclusive-maximum to exclusiveMaximum", () => {
		const result = normaliseFieldDescriptor({ type: "number", "exclusive-maximum": 100 });

		expect(result.exclusiveMaximum).toBe(100);
	});
});

describe("FieldDescriptor properties preserved through normalisation", () => {
	it("preserves const value", () => {
		const result = normaliseFieldDescriptor({ type: "string", const: "fixed-value" });

		expect(result.const).toBe("fixed-value");
	});

	it("preserves minItems and maxItems", () => {
		const result = normaliseFieldDescriptor({ type: "array", minItems: 1, maxItems: 10 });

		expect(result.minItems).toBe(1);
		expect(result.maxItems).toBe(10);
	});

	it("preserves exclusiveMinimum and exclusiveMaximum", () => {
		const result = normaliseFieldDescriptor({
			type: "number",
			exclusiveMinimum: 0,
			exclusiveMaximum: 100,
		});

		expect(result.exclusiveMinimum).toBe(0);
		expect(result.exclusiveMaximum).toBe(100);
	});

	it("preserves items sub-schema", () => {
		const result = normaliseFieldDescriptor({
			type: "array",
			items: { type: "string", minLength: 1 },
		});

		expect(result.items).toBeDefined();
		expect(result.items!.type).toBe("string");
		expect(result.items!.minLength).toBe(1);
	});
});

describe("integer type", () => {
	it("preserves integer as a valid type", () => {
		const result = normaliseFieldDescriptor({ type: "integer", min: 0 });

		expect(result.type).toBe("integer");
		expect(result.min).toBe(0);
	});
});

describe("attributes key handling", () => {
	it("handles attributes at top level", () => {
		const result = normaliseSchema({
			attributes: {
				_any: {
					width: { type: "number" },
				},
			},
		});

		expect(result.attributes).toBeDefined();
		expect(result.attributes!["_any"]["width"].type).toBe("number");
	});
});

describe("$schema key in JSON format", () => {
	it("preserves $schema when parsing JSON content", () => {
		const jsonContent = JSON.stringify({
			$schema: SCHEMA_VERSION_URI,
			options: { test: { type: "string" } },
		});
		const schema = parseSchemaContent(jsonContent, undefined, "json");
		expect(schema.$schema).toBe(SCHEMA_VERSION_URI);
	});

	it("warns on unknown $schema in JSON format", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const jsonContent = JSON.stringify({
				$schema: "https://example.com/unknown/v99",
				options: { test: { type: "boolean" } },
			});
			const schema = parseSchemaContent(jsonContent, undefined, "json");
			expect(warnSpy).toHaveBeenCalledOnce();
			expect(warnSpy.mock.calls[0][0]).toContain("Unknown schema version");
			expect(schema.options!["test"].type).toBe("boolean");
		} finally {
			warnSpy.mockRestore();
		}
	});
});

describe("JSON file integration through readSchema", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-json-integration-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("reads _schema.json with attributes through readSchema", () => {
		const jsonContent = JSON.stringify({
			$schema: SCHEMA_VERSION_URI,
			attributes: {
				panel: {
					title: { type: "string", required: true },
				},
			},
		});
		fs.writeFileSync(path.join(tempDir, "_schema.json"), jsonContent);
		const result = readSchema(tempDir);
		expect(result).not.toBeNull();
		expect(result!.schema.attributes).toBeDefined();
		expect(result!.schema.attributes!["panel"]["title"].type).toBe("string");
		expect(result!.schema.attributes!["panel"]["title"].required).toBe(true);
		expect(result!.filename).toBe("_schema.json");
	});
});

describe("SchemaCache error caching for JSON", () => {
	let tempDir: string;
	let cache: SchemaCache;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-cache-json-error-"));
		cache = new SchemaCache();
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("caches error for invalid JSON schema file", () => {
		fs.writeFileSync(path.join(tempDir, "_schema.json"), "{ not valid json");
		const result = cache.get(tempDir);
		expect(result).toBeNull();
		const error = cache.getError(tempDir);
		expect(error).not.toBeNull();
		expect(error).toContain("Failed to parse schema");
	});
});

describe("a key named __proto__", () => {
	it("is kept as an own option in a map with no prototype", () => {
		const schema = parseSchemaContent("options:\n  __proto__:\n    type: string\n  size:\n    type: number\n");
		const options = schema.options!;
		expect(Object.getPrototypeOf(options)).toBeNull();
		expect(Object.keys(options)).toEqual(["__proto__", "size"]);
		expect(Object.getOwnPropertyDescriptor(options, "__proto__")?.value).toEqual({ type: "string" });
	});

	it("is kept as an own key of a descriptor and of every section map", () => {
		const schema = parseSchemaContent(
			[
				"options:",
				"  size:",
				"    __proto__: { type: string }",
				"    type: number",
				"formats:",
				"  __proto__: { opt: { type: string } }",
				"attributes:",
				"  __proto__: { opt: { type: string } }",
				"classes:",
				"  __proto__: { description: x }",
				"cells:",
				"  __proto__: { description: x }",
				"shortcodes:",
				"  __proto__: { description: x }",
				"",
			].join("\n"),
		);
		expect(schema.options!["size"].type).toBe("number");
		expect(Object.getPrototypeOf(schema.options!["size"])).toBeNull();
		for (const map of [schema.formats, schema.attributes, schema.classes, schema.cells, schema.shortcodes]) {
			expect(Object.getPrototypeOf(map)).toBeNull();
			expect(Object.keys(map!)).toEqual(["__proto__"]);
		}
	});
});

describe("a keyword with the wrong type", () => {
	it("is dropped, and a numeric bound written as text is read as a number, as the Lua validator does", () => {
		const result = normaliseFieldDescriptor({
			type: "string",
			enum: "light",
			aliases: ["sz", 3],
			minimum: "5",
			maximum: "five",
			pattern: 3,
			dependentRequired: ["a"],
		});
		expect(result).toEqual({ type: "string", aliases: ["sz"], min: 5 });
	});

	it("does not break value validation", () => {
		const schema = parseSchemaContent("options:\n  theme:\n    type: string\n    enum: light\n    aliases: sz\n");
		expect(validateFieldValue("theme", "dark", schema.options!["theme"])).toEqual([]);
	});
});

describe("v1 spellings in a v2 schema", () => {
	const V2 = "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json";

	it("are not read, as the Lua validator ignores them", () => {
		const descriptor = {
			type: "string",
			min: 3,
			max: 9,
			"pattern-exact": true,
			patternExact: true,
			"max-length": 2,
			pattern: "a",
			items: { type: "number", max: 2, "min-items": 1 },
			deprecated: { "replace-with": "y" },
		};
		const result = normaliseSchema({
			$schema: V2,
			options: { x: descriptor, y: { type: "number", minimum: 1, maximum: 5 } },
			shortcodes: { sc: { attributes: { a: { type: "number", min: 2 } } } },
		});
		expect(result.options!["x"]).toEqual({
			type: "string",
			pattern: "a",
			items: { type: "number" },
			deprecated: { "replace-with": "y" },
		});
		expect(result.options!["y"]).toEqual({ type: "number", min: 1, max: 5 });
		expect(result.shortcodes!["sc"].attributes!["a"]).toEqual({ type: "number" });
	});

	it("are still read in a v1 schema", () => {
		const result = normaliseSchema({
			options: { x: { type: "string", min: 3, "pattern-exact": true, "max-length": 2 } },
		});
		expect(result.options!["x"]).toEqual({ type: "string", min: 3, patternExact: true, maxLength: 2 });
	});
});

describe("YAML aliases in a schema file", () => {
	it("are refused before the schema is read", () => {
		const selfReference = "options:\n  x: &x\n    type: object\n    properties:\n      y: *x\n";
		expect(() => parseSchemaContent(selfReference)).toThrow(SchemaError);
		expect(() => parseSchemaContent(selfReference)).toThrow(/aliases are not supported in a schema file/);
	});
});

describe("the $schema URI", () => {
	it("is accepted with a trailing slash, with no warning", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			parseSchemaContent(
				"$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json/\noptions: {}\n",
			);
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});
