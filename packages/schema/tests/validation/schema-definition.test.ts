import { describe, it, expect } from "vitest";
import {
	validateSchemaDefinition,
	validateSchemaDefinitionSyntax,
	validateSchemaDefinitionStructure,
} from "../../src/validation/schema-definition.js";

describe("validateSchemaDefinitionSyntax", () => {
	it("parses valid YAML without errors", () => {
		const result = validateSchemaDefinitionSyntax("options:\n  foo:\n    type: string\n", "yaml");
		expect(result.error).toBeNull();
	});

	it("parses valid JSON without errors", () => {
		const result = validateSchemaDefinitionSyntax('{"options": {"foo": {"type": "string"}}}', "json");
		expect(result.error).toBeNull();
	});

	it("returns empty findings for empty content", () => {
		const result = validateSchemaDefinitionSyntax("", "yaml");
		expect(result.error).toBeNull();
	});

	it("returns empty findings for whitespace-only content", () => {
		const result = validateSchemaDefinitionSyntax("   \n  \n", "yaml");
		expect(result.error).toBeNull();
	});

	it("returns empty findings for comment-only content", () => {
		const result = validateSchemaDefinitionSyntax("# just a comment\n# another\n", "yaml");
		expect(result.error).toBeNull();
	});

	it("reports an error for multi-document YAML", () => {
		const result = validateSchemaDefinitionSyntax("options:\n  foo:\n    type: string\n---\nother: doc\n", "yaml");
		expect(result.error).not.toBeNull();
		expect(result.error![0].code).toBe("syntax-error");
	});

	it("reports YAML syntax errors with line and column", () => {
		const result = validateSchemaDefinitionSyntax("foo:\n  bar: [\n", "yaml");
		expect(result.error).not.toBeNull();
		expect(result.error).toHaveLength(1);
		expect(result.error![0].code).toBe("syntax-error");
		expect(result.error![0].severity).toBe("error");
		expect(result.error![0].line).toBeTypeOf("number");
	});

	it("reports JSON syntax errors", () => {
		const result = validateSchemaDefinitionSyntax('{"foo": }', "json");
		expect(result.error).not.toBeNull();
		expect(result.error).toHaveLength(1);
		expect(result.error![0].code).toBe("syntax-error");
		expect(result.error![0].severity).toBe("error");
	});
});

describe("validateSchemaDefinitionStructure", () => {
	it("returns no findings for null input", () => {
		expect(validateSchemaDefinitionStructure(null)).toEqual([]);
	});

	it("returns no findings for undefined input", () => {
		expect(validateSchemaDefinitionStructure(undefined)).toEqual([]);
	});

	it("returns error for non-object root", () => {
		const findings = validateSchemaDefinitionStructure("just a string");
		expect(findings).toHaveLength(1);
		expect(findings[0].code).toBe("invalid-root-type");
	});

	it("returns error for array root", () => {
		const findings = validateSchemaDefinitionStructure([1, 2, 3]);
		expect(findings).toHaveLength(1);
		expect(findings[0].code).toBe("invalid-root-type");
	});

	it("warns about unknown top-level keys", () => {
		const findings = validateSchemaDefinitionStructure({ unknownKey: true });
		expect(findings.some((f) => f.code === "unknown-top-level-key")).toBe(true);
	});

	it("accepts $schema as a top-level key", () => {
		const findings = validateSchemaDefinitionStructure({
			$schema: "https://example.com/schema.json",
		});
		expect(findings.filter((f) => f.code === "unknown-top-level-key")).toHaveLength(0);
	});

	it("accepts all valid top-level keys without warnings", () => {
		const findings = validateSchemaDefinitionStructure({
			$schema: "https://example.com/schema.json",
			options: {},
			shortcodes: {},
			formats: {},
			projects: [],
			attributes: {},
			classes: {},
			cells: {},
		});
		expect(findings.filter((f) => f.code === "unknown-top-level-key")).toHaveLength(0);
	});

	it("reports non-object options section", () => {
		const findings = validateSchemaDefinitionStructure({ options: "not an object" });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "options")).toBe(true);
	});

	it("reports non-object formats section", () => {
		const findings = validateSchemaDefinitionStructure({ formats: [1, 2] });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "formats")).toBe(true);
	});

	it("reports non-array projects section", () => {
		const findings = validateSchemaDefinitionStructure({ projects: 42 });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "projects")).toBe(true);
	});

	it("accepts valid projects array of strings", () => {
		const findings = validateSchemaDefinitionStructure({ projects: ["my-website", "my-book"] });
		expect(findings.filter((f) => f.keyPath?.startsWith("projects"))).toHaveLength(0);
	});

	it("reports non-string entries in projects array", () => {
		const findings = validateSchemaDefinitionStructure({ projects: ["valid", 42] });
		expect(findings.some((f) => f.code === "invalid-project-type")).toBe(true);
	});

	it("reports non-object shortcodes section", () => {
		const findings = validateSchemaDefinitionStructure({ shortcodes: true });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "shortcodes")).toBe(true);
	});

	it("reports non-object attributes section", () => {
		const findings = validateSchemaDefinitionStructure({ attributes: "bad" });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "attributes")).toBe(true);
	});

	it("validates attributes field descriptors inside groups", () => {
		const findings = validateSchemaDefinitionStructure({
			attributes: {
				_any: {
					colour: { type: "string", description: "Text colour." },
				},
			},
		});
		expect(findings.filter((f) => f.severity === "error")).toHaveLength(0);
	});

	it("reports non-object attributes group value", () => {
		const findings = validateSchemaDefinitionStructure({
			attributes: {
				_any: "bad",
			},
		});
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "attributes._any")).toBe(true);
	});

	it("accepts valid classes section", () => {
		const findings = validateSchemaDefinitionStructure({
			classes: { panel: { description: "A panel." } },
		});
		expect(findings.filter((f) => f.severity === "error")).toHaveLength(0);
	});

	it("reports non-object classes section", () => {
		const findings = validateSchemaDefinitionStructure({ classes: "bad" });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "classes")).toBe(true);
	});

	it("reports non-object class entry", () => {
		const findings = validateSchemaDefinitionStructure({
			classes: { panel: "bad" },
		});
		expect(findings.some((f) => f.code === "invalid-class-entry")).toBe(true);
	});

	it("reports non-string class description", () => {
		const findings = validateSchemaDefinitionStructure({
			classes: { panel: { description: 42 } },
		});
		expect(findings.some((f) => f.code === "invalid-class-description")).toBe(true);
	});
});

describe("field descriptor validation", () => {
	it("reports non-object field descriptor entries", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { myField: "not an object" },
		});
		expect(findings.some((f) => f.code === "invalid-field-descriptor" && f.keyPath === "options.myField")).toBe(true);
	});

	it("warns about unknown field properties", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: "string",
					unknownProp: true,
				},
			},
		});
		expect(findings.some((f) => f.code === "unknown-field-property")).toBe(true);
	});

	it("reports invalid type values", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: "foobar",
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-type")).toBe(true);
	});

	it("accepts all valid type values (except content outside shortcode args)", () => {
		const validTypes = ["string", "number", "integer", "boolean", "array", "object", "null"];
		for (const t of validTypes) {
			const findings = validateSchemaDefinitionStructure({
				options: { f: { type: t } },
			});
			expect(findings.filter((f) => f.code === "invalid-type")).toHaveLength(0);
			expect(findings.filter((f) => f.code === "content-type-outside-shortcode-argument")).toHaveLength(0);
		}
	});

	it("rejects content type outside shortcode arguments", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "content" } },
		});
		expect(findings.some((f) => f.code === "content-type-outside-shortcode-argument")).toBe(true);
	});

	it("accepts content type inside shortcode arguments", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				mysc: {
					arguments: [{ name: "body", type: "content" }],
				},
			},
		});
		expect(findings.filter((f) => f.code === "content-type-outside-shortcode-argument")).toHaveLength(0);
	});

	it("accepts array type values", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: ["string", "number"],
				},
			},
		});
		expect(findings.filter((f) => f.code === "invalid-type")).toHaveLength(0);
	});

	it("reports invalid types in array type values", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: ["string", "badtype"],
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-type")).toBe(true);
	});

	it("accepts kebab-case field properties", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: "string",
					"min-length": 1,
					"max-length": 10,
					"pattern-exact": true,
					"enum-case-insensitive": true,
				},
			},
		});
		expect(findings.filter((f) => f.code === "unknown-field-property")).toHaveLength(0);
	});

	it("validates nested items descriptor", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: "array",
					items: {
						type: "invalid_type",
					},
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-type")).toBe(true);
	});

	it("validates nested properties descriptors", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				myField: {
					type: "object",
					properties: {
						nested: {
							type: "badtype",
						},
					},
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-type")).toBe(true);
	});
});

describe("shortcode validation", () => {
	it("accepts valid shortcode structure", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: {
					description: "A shortcode.",
					arguments: [{ name: "arg1", type: "string" }],
					attributes: {
						attr1: { type: "boolean" },
					},
				},
			},
		});
		expect(findings).toHaveLength(0);
	});

	it("warns about unknown shortcode keys", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: {
					description: "A shortcode.",
					unknownKey: true,
				},
			},
		});
		expect(findings.some((f) => f.code === "unknown-shortcode-property")).toBe(true);
	});

	it("reports non-array arguments", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: {
					arguments: "not an array",
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-shortcode-arguments")).toBe(true);
	});

	it("reports missing argument name", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: {
					arguments: [{ type: "string" }],
				},
			},
		});
		expect(findings.some((f) => f.code === "missing-shortcode-argument-name")).toBe(true);
	});

	it("reports non-object shortcode entry", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: "bad",
			},
		});
		expect(findings.some((f) => f.code === "invalid-shortcode-type")).toBe(true);
	});

	it("reports non-object attributes", () => {
		const findings = validateSchemaDefinitionStructure({
			shortcodes: {
				myShortcode: {
					attributes: "not an object",
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-shortcode-attributes")).toBe(true);
	});
});

describe("semantic checks", () => {
	it("reports a boolean keyword that holds a string other than true or false", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				token: { type: "string", required: "yes" },
				tags: { type: "array", uniqueItems: "yes" },
				mode: { type: "string", enum: ["dark"], enumCaseInsensitive: "yes" },
				style: { type: "object", additionalProperties: "no" },
			},
		});
		const reported = findings.filter((f) => f.code === "invalid-boolean-keyword");
		expect(reported.map((f) => f.keyPath)).toEqual([
			"options.token.required",
			"options.tags.uniqueItems",
			"options.mode.enumCaseInsensitive",
			"options.style.additionalProperties",
		]);
		expect(reported[0].severity).toBe("error");
		expect(reported[0].message).toBe('"required" is "yes"; write true or false.');
	});

	it("reports a list or a map under a boolean keyword other than additionalProperties", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				size: { type: "string", required: ["size"] },
				tags: { type: "array", uniqueItems: { on: true } },
				style: { type: "object", additionalProperties: ["a", "b"] },
				open: { type: "object", additionalProperties: {} },
				empty: { type: "object", additionalProperties: [] },
			},
		});
		expect(findings.filter((f) => f.code === "invalid-boolean-keyword").map((f) => f.keyPath)).toEqual([
			"options.size.required",
			"options.tags.uniqueItems",
			"options.style.additionalProperties",
		]);
	});

	it("accepts a boolean keyword written as a boolean, or as the string true or false", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				token: { type: "string", required: "True" },
				tags: { type: "array", uniqueItems: true },
				style: { type: "object", additionalProperties: "FALSE" },
				nested: { type: "object", additionalProperties: { type: "string" } },
			},
		});
		expect(findings.filter((f) => f.code === "invalid-boolean-keyword")).toHaveLength(0);
	});

	it("reports min > max", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", min: 10, max: 5 } },
		});
		expect(findings.some((f) => f.code === "min-greater-than-max")).toBe(true);
	});

	it("accepts min <= max", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", min: 5, max: 10 } },
		});
		expect(findings.filter((f) => f.code === "min-greater-than-max")).toHaveLength(0);
	});

	it("reports min > max with JSON Schema aliases (minimum/maximum)", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", minimum: 10, maximum: 5 } },
		});
		expect(findings.some((f) => f.code === "min-greater-than-max")).toBe(true);
	});

	it("reports minLength > maxLength", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", minLength: 20, maxLength: 5 } },
		});
		expect(findings.some((f) => f.code === "min-length-greater-than-max-length")).toBe(true);
	});

	it("reports minLength > maxLength with kebab-case", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", "min-length": 20, "max-length": 5 } },
		});
		expect(findings.some((f) => f.code === "min-length-greater-than-max-length")).toBe(true);
	});

	it("reports minItems > maxItems", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "array", minItems: 10, maxItems: 2 } },
		});
		expect(findings.some((f) => f.code === "min-items-greater-than-max-items")).toBe(true);
	});

	it("reports minItems > maxItems with kebab-case", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "array", "min-items": 10, "max-items": 2 } },
		});
		expect(findings.some((f) => f.code === "min-items-greater-than-max-items")).toBe(true);
	});

	it("reports exclusiveMinimum > exclusiveMaximum", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", exclusiveMinimum: 10, exclusiveMaximum: 5 } },
		});
		expect(findings.some((f) => f.code === "exclusive-min-greater-than-exclusive-max")).toBe(true);
	});

	it("reports exclusive-minimum > exclusive-maximum with kebab-case", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", "exclusive-minimum": 10, "exclusive-maximum": 5 } },
		});
		expect(findings.some((f) => f.code === "exclusive-min-greater-than-exclusive-max")).toBe(true);
	});

	it("warns when items is defined without array type", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", items: { type: "string" } } },
		});
		expect(findings.some((f) => f.code === "items-without-array-type")).toBe(true);
	});

	it("does not warn when items is defined with array type", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "array", items: { type: "string" } } },
		});
		expect(findings.filter((f) => f.code === "items-without-array-type")).toHaveLength(0);
	});

	it("does not warn when items is defined with array in union type", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: ["string", "array"], items: { type: "string" } } },
		});
		expect(findings.filter((f) => f.code === "items-without-array-type")).toHaveLength(0);
	});

	it("warns when properties is defined without object type", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", properties: { a: { type: "string" } } } },
		});
		expect(findings.some((f) => f.code === "properties-without-object-type")).toBe(true);
	});

	it("does not warn when properties is defined with object type", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "object", properties: { a: { type: "string" } } } },
		});
		expect(findings.filter((f) => f.code === "properties-without-object-type")).toHaveLength(0);
	});

	it("warns when both enum and const are defined", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", enum: ["a", "b"], const: "a" } },
		});
		expect(findings.some((f) => f.code === "enum-and-const")).toBe(true);
	});

	it("warns when enum is empty", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", enum: [] } },
		});
		expect(findings.some((f) => f.code === "empty-enum")).toBe(true);
	});

	it("reports invalid pattern regex", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", pattern: "[invalid" } },
		});
		expect(findings.some((f) => f.code === "invalid-pattern")).toBe(true);
	});

	it("accepts valid pattern regex", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", pattern: "^[a-z]+$" } },
		});
		expect(findings.filter((f) => f.code === "invalid-pattern")).toHaveLength(0);
	});

	it("warns when both camelCase and kebab-case forms of a keyword are present", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "string", minLength: 1, "min-length": 2 } },
		});
		expect(findings.some((f) => f.code === "duplicate-alias-keys")).toBe(true);
	});

	it("reports invalid multiple-of value (not positive)", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", "multiple-of": 0 } },
		});
		expect(findings.some((f) => f.code === "invalid-multiple-of")).toBe(true);
	});

	it("accepts positive multiple-of", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "number", "multiple-of": 0.5 } },
		});
		expect(findings.filter((f) => f.code === "invalid-multiple-of")).toHaveLength(0);
	});

	it("reports invalid property-names regex", () => {
		const findings = validateSchemaDefinitionStructure({
			options: { f: { type: "object", "property-names": "[invalid" } },
		});
		expect(findings.some((f) => f.code === "invalid-property-names")).toBe(true);
	});

	it("recurses into additional-properties when given as a descriptor", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				f: {
					type: "object",
					"additional-properties": { type: "badtype" },
				},
			},
		});
		expect(findings.some((f) => f.code === "invalid-type")).toBe(true);
	});

	it("accepts boolean additional-properties", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				f: {
					type: "object",
					"additional-properties": false,
				},
			},
		});
		expect(findings.filter((f) => f.severity === "error")).toHaveLength(0);
	});
});

describe("validateSchemaDefinition integration", () => {
	it("returns no findings for a valid YAML schema", () => {
		const yamlContent = [
			"$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json",
			"options:",
			"  title:",
			"    type: string",
			"    description: The document title.",
			"    required: true",
			"  count:",
			"    type: integer",
			"    min: 0",
			"    max: 100",
			"  tags:",
			"    type: array",
			"    items:",
			"      type: string",
			"      min-length: 1",
			"formats:",
			"  html:",
			"    colour:",
			"      type: string",
			'      pattern: "^#[0-9a-fA-F]+$"',
			"shortcodes:",
			"  mysc:",
			"    description: A shortcode.",
			"    arguments:",
			"      - name: arg1",
			"        type: string",
			"    attributes:",
			"      flag:",
			"        type: boolean",
		].join("\n");

		const findings = validateSchemaDefinition(yamlContent, "yaml");
		expect(findings).toHaveLength(0);
	});

	it("returns no findings for a valid JSON schema", () => {
		const jsonContent = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json",
			options: {
				title: {
					type: "string",
					description: "The title.",
				},
			},
			shortcodes: {
				mysc: {
					description: "A shortcode.",
					arguments: [{ name: "arg1", type: "string" }],
				},
			},
		});

		const findings = validateSchemaDefinition(jsonContent, "json");
		expect(findings).toHaveLength(0);
	});

	it("catches syntax errors in YAML", () => {
		const findings = validateSchemaDefinition("foo:\n  bar: [\n", "yaml");
		expect(findings.length).toBeGreaterThan(0);
		expect(findings[0].code).toBe("syntax-error");
	});

	it("catches syntax errors in JSON", () => {
		const findings = validateSchemaDefinition("{invalid json}", "json");
		expect(findings.length).toBeGreaterThan(0);
		expect(findings[0].code).toBe("syntax-error");
	});

	it("returns no findings for empty content", () => {
		const findings = validateSchemaDefinition("", "yaml");
		expect(findings).toHaveLength(0);
	});

	it("warns when $schema URI is unrecognised (falls back to v1)", () => {
		const content = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v3/extension-schema.json",
			options: { f: { type: "string" } },
		});
		const findings = validateSchemaDefinition(content, "json");
		expect(findings.some((f) => f.code === "unknown-schema-version")).toBe(true);
	});

	it("warns when $schema is set but not a string", () => {
		const findings = validateSchemaDefinition(JSON.stringify({ $schema: 42, options: {} }), "json");
		expect(findings.some((f) => f.code === "invalid-schema-uri-type")).toBe(true);
	});

	it("does not warn when $schema is absent", () => {
		const findings = validateSchemaDefinition(JSON.stringify({ options: {} }), "json");
		expect(findings.filter((f) => f.code === "unknown-schema-version")).toHaveLength(0);
	});

	it("recognises v2 URI with a trailing slash", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json/",
			options: { count: { type: "integer", minimum: 1 } },
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.filter((f) => f.code === "unknown-schema-version")).toHaveLength(0);
		expect(findings.filter((f) => f.code === "unknown-field-property")).toHaveLength(0);
	});

	it("flags name on a non-shortcode-argument descriptor", () => {
		const findings = validateSchemaDefinition(
			JSON.stringify({ options: { f: { type: "string", name: "stray" } } }),
			"json",
		);
		expect(findings.some((f) => f.code === "shortcode-argument-only-property" && f.keyPath === "options.f.name")).toBe(
			true,
		);
	});

	it("does not flag name on a shortcode argument", () => {
		const findings = validateSchemaDefinition(
			JSON.stringify({ shortcodes: { sc: { arguments: [{ name: "arg1", type: "string" }] } } }),
			"json",
		);
		expect(findings.filter((f) => f.code === "shortcode-argument-only-property")).toHaveLength(0);
	});

	it("in v2, additional-properties kebab key is flagged unknown without recursing", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			options: {
				f: {
					type: "object",
					"additional-properties": { type: "badtype" },
				},
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.some((f) => f.code === "unknown-field-property")).toBe(true);
		expect(findings.filter((f) => f.code === "invalid-type")).toHaveLength(0);
	});

	it("invalid propertyNames regex reports camelCase keyPath when camelCase form was used", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			options: { f: { type: "object", propertyNames: "[invalid" } },
		});
		const findings = validateSchemaDefinition(v2, "json");
		const finding = findings.find((x) => x.code === "invalid-property-names");
		expect(finding?.keyPath).toBe("options.f.propertyNames");
	});

	it("flags unknown keys on class entries", () => {
		const findings = validateSchemaDefinition(
			JSON.stringify({ classes: { panel: { description: "A panel.", colour: "red" } } }),
			"json",
		);
		expect(findings.some((f) => f.code === "unknown-class-property" && f.keyPath === "classes.panel.colour")).toBe(
			true,
		);
	});

	it("validates a v2 schema with camelCase canonical names", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			options: {
				count: { type: "integer", minimum: 1, maximum: 10, multipleOf: 1 },
				name: { type: "string", minLength: 1 },
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings).toHaveLength(0);
	});

	it("flags kebab-case keys when validating against v2", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			options: {
				count: { type: "integer", min: 1, max: 10 },
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.some((f) => f.code === "unknown-field-property" && f.keyPath === "options.count.min")).toBe(true);
		expect(findings.some((f) => f.code === "unknown-field-property" && f.keyPath === "options.count.max")).toBe(true);
	});

	it("does not warn on duplicate-alias-keys in v2 (kebab forms are unknown there)", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			options: {
				name: { type: "string", minLength: 1, "min-length": 2 },
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.filter((f) => f.code === "duplicate-alias-keys")).toHaveLength(0);
	});

	it("accepts v2 parent-level required array on a shortcode entry", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			shortcodes: {
				mysc: {
					attributes: { format: { type: "string" } },
					required: ["format"],
				},
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.filter((f) => f.severity === "error")).toHaveLength(0);
	});

	it("warns when v2 required[] references an undeclared attribute", () => {
		const v2 = JSON.stringify({
			$schema: "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json",
			shortcodes: {
				mysc: {
					attributes: { format: { type: "string" } },
					required: ["missing"],
				},
			},
		});
		const findings = validateSchemaDefinition(v2, "json");
		expect(findings.some((f) => f.code === "required-references-missing-attribute")).toBe(true);
	});

	it("catches multiple structural issues at once", () => {
		const findings = validateSchemaDefinition(
			JSON.stringify({
				badKey: true,
				options: {
					f: {
						type: "notreal",
						min: 10,
						max: 5,
						enum: [],
					},
				},
			}),
			"json",
		);
		expect(findings.length).toBeGreaterThan(2);
	});
});

describe.each([
	["v1", "https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json"],
	["v2", "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json"],
])("cells validation (%s)", (_name, $schema) => {
	it("reports a non-object cells section", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: [] });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "cells")).toBe(true);
	});

	it("reports a non-object cell entry", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { r: 1 } });
		expect(findings.some((f) => f.code === "invalid-cell-entry" && f.keyPath === "cells.r")).toBe(true);
	});

	it("warns about an unknown cell property", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { r: { foo: 1 } } });
		expect(
			findings.some(
				(f) => f.code === "unknown-cell-property" && f.severity === "warning" && f.keyPath === "cells.r.foo",
			),
		).toBe(true);
	});

	it("reports a non-string cell description", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { r: { description: 1 } } });
		expect(findings.some((f) => f.code === "invalid-cell-description" && f.keyPath === "cells.r.description")).toBe(
			true,
		);
	});

	it("reports a non-object options map", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { r: { options: [] } } });
		expect(findings.some((f) => f.code === "invalid-section-type" && f.keyPath === "cells.r.options")).toBe(true);
	});

	it("validates cell options like an options field", () => {
		const cellFindings = validateSchemaDefinitionStructure({
			$schema,
			cells: { r: { options: { dpi: { type: "integr" } } } },
		});
		const optionFindings = validateSchemaDefinitionStructure({
			$schema,
			options: { dpi: { type: "integr" } },
		});
		expect(optionFindings.length).toBeGreaterThan(0);
		expect(cellFindings.map((f) => ({ ...f, keyPath: f.keyPath?.replace("cells.r.", "") }))).toEqual(optionFindings);
		expect(cellFindings.every((f) => f.keyPath?.startsWith("cells.r.options.dpi"))).toBe(true);
	});

	it("accepts a valid cell", () => {
		const findings = validateSchemaDefinitionStructure({
			$schema,
			cells: { typst: { description: "d", options: { dpi: { type: "integer" } } } },
		});
		expect(findings).toEqual([]);
	});

	it.each([
		["Typst", "typst"],
		["my-lang", "my_lang"],
	])("warns when %s and %s name one language", (first, second) => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { [first]: {}, [second]: {} } });
		expect(findings).toEqual([
			{
				message: `Cell language "${second}" repeats "${first}"; language keys ignore case and treat "-" and "_" alike.`,
				severity: "warning",
				code: "duplicate-cell-language",
				keyPath: `cells.${second}`,
			},
		]);
	});

	it("accepts distinct cell languages", () => {
		const findings = validateSchemaDefinitionStructure({ $schema, cells: { typst: {}, r: {}, "my-lang": {} } });
		expect(findings).toEqual([]);
	});
});

describe("optionsKey validation (v2)", () => {
	const v2Uri = "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json";
	const check = (optionsKey: unknown) =>
		validateSchemaDefinition(JSON.stringify({ $schema: v2Uri, optionsKey }), "json");

	it("accepts a valid optionsKey", () => {
		expect(check("revealjs-demo")).toHaveLength(0);
	});

	it.each([["extensions"], ["format"], ["has space"], [3]])("rejects optionsKey %j", (value) => {
		const findings = check(value);
		expect(findings.length).toBeGreaterThan(0);
		expect(findings.some((f) => f.keyPath === "optionsKey" && f.severity === "error")).toBe(true);
	});
});

describe("keyword value types", () => {
	const V2 = "https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json";

	function keywordFindings(descriptor: Record<string, unknown>): { keyPath?: string; message: string }[] {
		return validateSchemaDefinitionStructure({ $schema: V2, options: { x: descriptor } })
			.filter((finding) => finding.code === "invalid-keyword-type")
			.map(({ keyPath, message }) => ({ keyPath, message }));
	}

	it("reports a keyword whose value does not have the type of the meta-schema", () => {
		expect(
			keywordFindings({ type: "string", enum: "light", minimum: "5", aliases: "sz", minLength: 2.5, pattern: 3 }),
		).toEqual([
			{ keyPath: "options.x.enum", message: '"enum" is "light"; write an array.' },
			{ keyPath: "options.x.minimum", message: '"minimum" is "5"; write a number.' },
			{ keyPath: "options.x.aliases", message: '"aliases" is "sz"; write an array of strings.' },
			{ keyPath: "options.x.minLength", message: '"minLength" is 2.5; write a whole number.' },
			{ keyPath: "options.x.pattern", message: '"pattern" is 3; write a string.' },
		]);
	});

	it("accepts keywords whose values have the right type", () => {
		expect(
			keywordFindings({
				type: "string",
				enum: ["a"],
				minimum: 1,
				aliases: ["b"],
				minLength: 2,
				pattern: "^a$",
				dependentRequired: { a: ["b"] },
			}),
		).toEqual([]);
	});

	it("reports an alias entry that is not a string", () => {
		expect(keywordFindings({ aliases: ["b", 3] })).toEqual([
			{ keyPath: "options.x.aliases", message: '"aliases" is ["b",3]; write an array of strings.' },
		]);
	});
});

describe("YAML aliases", () => {
	const chained = ["a: &a [x, x]", "b: &b [*a, *a]", "c: &c [*b, *b]", "options: {}", ""].join("\n");
	const selfReference = "options:\n  x: &x\n    type: object\n    properties:\n      y: *x\n";

	it("are refused, as the Lua validator refuses them", () => {
		for (const content of [chained, selfReference]) {
			const findings = validateSchemaDefinition(content, "yaml");
			expect(findings).toHaveLength(1);
			expect(findings[0]).toMatchObject({
				code: "syntax-error",
				message: "aliases are not supported in a schema file",
			});
			expect(findings[0].line).toBeTypeOf("number");
		}
	});
});

describe("patterns the Lua validator cannot compile", () => {
	it("are reported with the reason of the Lua validator", () => {
		const findings = validateSchemaDefinitionStructure({
			options: {
				colour: { type: "string", pattern: "^#[0-9a-f]{6}$" },
				map: { type: "object", propertyNames: "^(a+)+$" },
			},
		});
		expect(findings.map(({ code, keyPath, message }) => ({ code, keyPath, message }))).toEqual([
			{
				code: "invalid-pattern",
				keyPath: "options.colour.pattern",
				message: 'The validator cannot compile "pattern" "^#[0-9a-f]{6}$": unsupported counted quantifier "{n,m}".',
			},
			{
				code: "invalid-property-names",
				keyPath: "options.map.propertyNames",
				message: 'The validator cannot compile "propertyNames" "^(a+)+$": unsupported quantifier applied to a group.',
			},
		]);
	});
});
