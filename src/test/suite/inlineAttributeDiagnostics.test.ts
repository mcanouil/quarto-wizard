import * as assert from "assert";
import {
	findSpacesAroundEquals,
	findEmptyValueAssignments,
	findKeyValueOffset,
	findArgumentOffset,
	extractBareWords,
	extractBlocks,
} from "../../utils/inlineAttributeText";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
	diagnosticsSettle,
	PROVIDER_FIXTURES,
	releaseProviderProject,
	replaceText,
	useProviderProject,
} from "./providerFixtures";
import { findFieldDescriptor, isRequiredPresent } from "../../utils/fieldLookup";
import {
	InlineAttributeDiagnosticsProvider,
	findInlineReplacement,
	validateDeclaredValue,
	validateInlineValue,
} from "../../providers/inlineAttributeDiagnosticsProvider";
import { resolveShortcodeAttribute } from "../../providers/shortcodeCompletionProvider";
import { type CellOptionSchemas, mergeCellSchemas } from "../../providers/cellOptionSchemas";
import { type ExtensionDeclarations, combineDeclarations } from "../../providers/attributeDeclarations";
import { getDocumentFencedBlocks } from "../../utils/documentScan";
import { invalidateWorkspaceSchemaIndex } from "../../utils/workspaceSchemaIndex";
import type { ExtensionAttributeSchema } from "../../providers/elementAttributeCompletionProvider";
import { SchemaCache as RealSchemaCache } from "@quarto-wizard/schema";
import type { FieldDescriptor, SchemaCache, ShortcodeSchema } from "@quarto-wizard/schema";

function cellOptions(
	options: Record<string, { descriptor: FieldDescriptor; source: string }>,
): CellOptionSchemas[string] {
	const bySource = new Map<string, ExtensionDeclarations>();
	for (const [name, { descriptor, source }] of Object.entries(options)) {
		const ext = bySource.get(source) ?? {
			source,
			sourceId: source,
			descriptors: Object.create(null),
			origins: Object.create(null),
		};
		ext.descriptors[name] = descriptor;
		ext.origins[name] = "any";
		bySource.set(source, ext);
	}
	return combineDeclarations([...bySource.values()]);
}

suite("Inline Attribute Diagnostics", () => {
	suite("findSpacesAroundEquals", () => {
		test('should flag space before and after = in bc = "blue"', () => {
			const results = findSpacesAroundEquals('bc = "blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test('should flag space before = in bc ="blue"', () => {
			const results = findSpacesAroundEquals('bc ="blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test('should flag space after = in bc= "blue"', () => {
			const results = findSpacesAroundEquals('bc= "blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test('should not flag bc="blue" (no spaces)', () => {
			const results = findSpacesAroundEquals('bc="blue"');
			assert.strictEqual(results.length, 0);
		});

		test("should not flag = inside a double-quoted string", () => {
			const results = findSpacesAroundEquals('bc="a = b"');
			assert.strictEqual(results.length, 0);
		});

		test("should not flag = inside a single-quoted string", () => {
			const results = findSpacesAroundEquals("bc='a = b'");
			assert.strictEqual(results.length, 0);
		});

		test("should handle escaped quotes inside strings", () => {
			const results = findSpacesAroundEquals('bc="a \\" = b"');
			assert.strictEqual(results.length, 0);
		});

		test("should flag multiple assignments in one block", () => {
			const results = findSpacesAroundEquals('bc = "blue" fg = "red"');
			assert.strictEqual(results.length, 2);
			assert.strictEqual(results[0].replacement, "bc=");
			assert.strictEqual(results[1].replacement, "fg=");
		});

		test("should flag in shortcode content", () => {
			const results = findSpacesAroundEquals('name bc = "blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test("should flag in element attribute content", () => {
			const results = findSpacesAroundEquals('.class bc = "blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test("should handle multiple spaces around =", () => {
			const results = findSpacesAroundEquals('bc  =  "blue"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});

		test("should handle hyphenated attribute names", () => {
			const results = findSpacesAroundEquals('border-color = "red"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "border-color=");
		});

		test("should return correct offsets", () => {
			const text = 'bc = "blue"';
			const results = findSpacesAroundEquals(text);
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].start, 0);
			// end should cover up to the start of the value (the quote).
			assert.strictEqual(text.slice(results[0].start, results[0].end), "bc = ");
		});

		test("should not flag = not preceded by an identifier", () => {
			const results = findSpacesAroundEquals('= "blue"');
			assert.strictEqual(results.length, 0);
		});

		test("should handle mixed correct and incorrect assignments", () => {
			const results = findSpacesAroundEquals('a="ok" b = "bad" c="ok"');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "b=");
		});

		test("should handle unquoted values", () => {
			const results = findSpacesAroundEquals("bc = blue");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].replacement, "bc=");
		});
	});

	suite("findKeyValueOffset", () => {
		test("should find quoted value offsets", () => {
			const content = '.class bc="blue" fg="red"';
			const result = findKeyValueOffset(content, "bc");
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.keyStart, result!.keyEnd), "bc");
			assert.strictEqual(content.slice(result!.valueStart, result!.valueEnd), '"blue"');
		});

		test("should find unquoted value offsets", () => {
			const content = ".class bc=blue fg=red";
			const result = findKeyValueOffset(content, "fg");
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.keyStart, result!.keyEnd), "fg");
			assert.strictEqual(content.slice(result!.valueStart, result!.valueEnd), "red");
		});

		test("should return null for missing key", () => {
			const content = '.class bc="blue"';
			const result = findKeyValueOffset(content, "missing");
			assert.strictEqual(result, null);
		});

		test("should handle content with id prefix", () => {
			const content = '#my-id bc="val"';
			const result = findKeyValueOffset(content, "bc");
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.keyStart, result!.keyEnd), "bc");
		});

		test("should handle escaped quotes in values", () => {
			const content = 'bc="val\\"ue"';
			const result = findKeyValueOffset(content, "bc");
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.valueStart, result!.valueEnd), '"val\\"ue"');
		});

		test("should find hyphenated key", () => {
			const content = 'border-color="red"';
			const result = findKeyValueOffset(content, "border-color");
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.keyStart, result!.keyEnd), "border-color");
		});
	});

	suite("findArgumentOffset", () => {
		test("should find correct positional argument offset", () => {
			const content = " mysc arg1 arg2";
			const result = findArgumentOffset(content, 0);
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.start, result!.end), "arg1");
		});

		test("should find second positional argument", () => {
			const content = " mysc arg1 arg2";
			const result = findArgumentOffset(content, 1);
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.start, result!.end), "arg2");
		});

		test("should return null when index out of range", () => {
			const content = " mysc arg1";
			const result = findArgumentOffset(content, 1);
			assert.strictEqual(result, null);
		});

		test("should skip key=value pairs", () => {
			const content = ' mysc key="val" arg1';
			const result = findArgumentOffset(content, 0);
			assert.notStrictEqual(result, null);
			assert.strictEqual(content.slice(result!.start, result!.end), "arg1");
		});

		test("should return null for empty content", () => {
			const result = findArgumentOffset("", 0);
			assert.strictEqual(result, null);
		});

		test("should return null when only shortcode name present", () => {
			const content = " mysc";
			const result = findArgumentOffset(content, 0);
			assert.strictEqual(result, null);
		});
	});

	suite("validateInlineValue", () => {
		test("number type: valid number", () => {
			const descriptor: FieldDescriptor = { type: "number" };
			const findings = validateInlineValue("count", "42", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("number type: invalid number", () => {
			const descriptor: FieldDescriptor = { type: "number" };
			const findings = validateInlineValue("count", "abc", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
			assert.strictEqual(findings[0].severity, "error");
			assert.ok(findings[0].message.includes("string"));
			assert.ok(findings[0].message.includes('"abc"'));
		});

		test("boolean type: valid true", () => {
			const descriptor: FieldDescriptor = { type: "boolean" };
			const findings = validateInlineValue("flag", "true", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("boolean type: valid false (case-insensitive)", () => {
			const descriptor: FieldDescriptor = { type: "boolean" };
			const findings = validateInlineValue("flag", "False", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("boolean type: invalid value", () => {
			const descriptor: FieldDescriptor = { type: "boolean" };
			const findings = validateInlineValue("flag", "yes", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
			assert.ok(findings[0].message.includes("string"));
			assert.ok(findings[0].message.includes('"yes"'));
		});

		test("string type: always valid", () => {
			const descriptor: FieldDescriptor = { type: "string" };
			const findings = validateInlineValue("name", "anything", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("array type: skipped", () => {
			const descriptor: FieldDescriptor = { type: "array" };
			const findings = validateInlineValue("items", "val", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("object type: skipped", () => {
			const descriptor: FieldDescriptor = { type: "object" };
			const findings = validateInlineValue("data", "val", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("content type: skipped", () => {
			const descriptor: FieldDescriptor = { type: "content" };
			const findings = validateInlineValue("body", "val", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("enum: exact match", () => {
			const descriptor: FieldDescriptor = { enum: ["red", "blue", "green"] };
			const findings = validateInlineValue("color", "blue", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("enum: case-insensitive match", () => {
			const descriptor: FieldDescriptor = { enum: ["red", "blue"], enumCaseInsensitive: true };
			const findings = validateInlineValue("color", "RED", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("enum: invalid value", () => {
			const descriptor: FieldDescriptor = { enum: ["red", "blue"] };
			const findings = validateInlineValue("color", "purple", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-enum");
		});

		test("min: coerced number below min", () => {
			const descriptor: FieldDescriptor = { type: "number", min: 10 };
			const findings = validateInlineValue("size", "5", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-min");
		});

		test("max: coerced number above max", () => {
			const descriptor: FieldDescriptor = { type: "number", max: 100 };
			const findings = validateInlineValue("size", "150", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-max");
		});

		test("min/max: value within range", () => {
			const descriptor: FieldDescriptor = { type: "number", min: 0, max: 100 };
			const findings = validateInlineValue("size", "50", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("pattern: matching value", () => {
			const descriptor: FieldDescriptor = { pattern: "^[a-z]+$" };
			const findings = validateInlineValue("name", "hello", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("pattern: non-matching value", () => {
			const descriptor: FieldDescriptor = { pattern: "^[a-z]+$" };
			const findings = validateInlineValue("name", "Hello123", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-pattern");
		});

		test("pattern: exact mode", () => {
			const descriptor: FieldDescriptor = { pattern: "[a-z]+", patternExact: true };
			const findings = validateInlineValue("name", "abc123", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-pattern");
		});

		test("pattern: partial match without exact mode", () => {
			const descriptor: FieldDescriptor = { pattern: "[a-z]+" };
			const findings = validateInlineValue("name", "abc123", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("minLength: too short", () => {
			const descriptor: FieldDescriptor = { minLength: 5 };
			const findings = validateInlineValue("code", "ab", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-min-length");
		});

		test("maxLength: too long", () => {
			const descriptor: FieldDescriptor = { maxLength: 3 };
			const findings = validateInlineValue("code", "abcde", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-max-length");
		});

		test("minLength/maxLength: within range", () => {
			const descriptor: FieldDescriptor = { minLength: 2, maxLength: 5 };
			const findings = validateInlineValue("code", "abc", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("deprecated: boolean true", () => {
			const descriptor: FieldDescriptor = { deprecated: true };
			const findings = validateInlineValue("old", "val", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-deprecated");
			assert.strictEqual(findings[0].severity, "warning");
		});

		test("deprecated: string message", () => {
			const descriptor: FieldDescriptor = { deprecated: "use new-attr instead" };
			const findings = validateInlineValue("old", "val", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-deprecated");
			assert.ok(findings[0].message.includes("use new-attr instead"));
		});

		test("deprecated: structured spec with replaceWith", () => {
			const descriptor: FieldDescriptor = { deprecated: { replaceWith: "new-attr" } };
			const findings = validateInlineValue("old", "val", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-deprecated");
			assert.ok(findings[0].message.includes("new-attr"));
		});

		suite("replaceWith", () => {
			const oldField: FieldDescriptor = { type: "number", deprecated: { replaceWith: "new" } };
			const newField: FieldDescriptor = { type: "number" };

			test("a replaced value is checked against its replacement", () => {
				const findings = validateInlineValue("old", "abc", oldField, { key: "new", descriptor: newField });
				assert.deepStrictEqual(
					findings.map((finding) => finding.code),
					["schema-deprecated", "schema-type-mismatch"],
				);
				assert.ok(findings[1].message.startsWith('Attribute "new":'));
			});

			test("a replaced value with the replacement present gets the deprecation only", () => {
				const findings = validateInlineValue("old", "abc", oldField);
				assert.deepStrictEqual(
					findings.map((finding) => finding.code),
					["schema-deprecated"],
				);
			});

			test("a valid replaced value gets the deprecation only", () => {
				const findings = validateInlineValue("old", "3", oldField, { key: "new", descriptor: newField });
				assert.deepStrictEqual(
					findings.map((finding) => finding.code),
					["schema-deprecated"],
				);
			});
		});

		test("deprecated: structured spec with since and message", () => {
			const descriptor: FieldDescriptor = { deprecated: { since: "2.0", message: "Removed in 3.0." } };
			const findings = validateInlineValue("old", "val", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.ok(findings[0].message.includes("2.0"));
			assert.ok(findings[0].message.includes("Removed in 3.0."));
		});

		test("no descriptor constraints: no findings", () => {
			const descriptor: FieldDescriptor = {};
			const findings = validateInlineValue("attr", "val", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("type mismatch short-circuits further checks", () => {
			const descriptor: FieldDescriptor = { type: "number", min: 0, max: 100 };
			const findings = validateInlineValue("count", "abc", descriptor);
			// Should only get the type mismatch, not range errors.
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
		});

		test("blank text is not a number", () => {
			const descriptor: FieldDescriptor = { type: "number", min: 10 };
			const findings = validateInlineValue("size", "  ", descriptor);
			assert.deepStrictEqual(
				findings.map((finding) => finding.code),
				["schema-type-mismatch"],
			);
		});

		test("union type [number, boolean]: accepts valid number", () => {
			const descriptor: FieldDescriptor = { type: ["number", "boolean"] };
			const findings = validateInlineValue("val", "42", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("union type [number, boolean]: accepts valid boolean", () => {
			const descriptor: FieldDescriptor = { type: ["number", "boolean"] };
			const findings = validateInlineValue("val", "true", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("union type [number, boolean]: rejects invalid value", () => {
			const descriptor: FieldDescriptor = { type: ["number", "boolean"] };
			const findings = validateInlineValue("val", "hello", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
		});

		test("union type [number, array]: validates number component", () => {
			const descriptor: FieldDescriptor = { type: ["number", "array"] };
			const findings = validateInlineValue("val", "42", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("union type [number, array]: rejects non-number string", () => {
			const descriptor: FieldDescriptor = { type: ["number", "array"] };
			const findings = validateInlineValue("val", "hello", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
		});

		test("union type [string, array]: accepts any string", () => {
			const descriptor: FieldDescriptor = { type: ["string", "array"] };
			const findings = validateInlineValue("val", "anything", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("union type [boolean, array]: accepts valid boolean", () => {
			const descriptor: FieldDescriptor = { type: ["boolean", "array"] };
			const findings = validateInlineValue("val", "false", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("union type [boolean, array]: rejects non-boolean string", () => {
			const descriptor: FieldDescriptor = { type: ["boolean", "array"] };
			const findings = validateInlineValue("val", "hello", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-type-mismatch");
		});

		test("pure non-inline union [array, object]: skipped", () => {
			const descriptor: FieldDescriptor = { type: ["array", "object"] };
			const findings = validateInlineValue("val", "anything", descriptor);
			assert.strictEqual(findings.length, 0);
		});

		test("deprecated field with pure non-inline union still warns", () => {
			const descriptor: FieldDescriptor = {
				type: ["array", "object"],
				deprecated: { message: "Use 'items' instead." },
			};
			const findings = validateInlineValue("old", "val", descriptor);
			assert.strictEqual(findings.length, 1);
			assert.strictEqual(findings[0].code, "schema-deprecated");
		});
	});

	suite("findEmptyValueAssignments", () => {
		test("should flag key= at end of content", () => {
			const results = findEmptyValueAssignments("bc=");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "bc");
			assert.strictEqual(results[0].replacement, 'bc=""');
		});

		test("should flag key= followed by whitespace", () => {
			const results = findEmptyValueAssignments("bc= ");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "bc");
			assert.strictEqual(results[0].replacement, 'bc=""');
		});

		test("should not flag key=value", () => {
			const results = findEmptyValueAssignments('bc="blue"');
			assert.strictEqual(results.length, 0);
		});

		test("should not flag key=unquoted", () => {
			const results = findEmptyValueAssignments("bc=blue");
			assert.strictEqual(results.length, 0);
		});

		test("should flag only trailing key= when intermediate one precedes another token", () => {
			const results = findEmptyValueAssignments("bc= fg=");
			// Only fg= is flagged: bc= is followed by a non-whitespace
			// character after the space, so the forward lookahead treats it
			// as a (possibly spaced) value assignment rather than empty.
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "fg");
		});

		test("should flag key= followed by only whitespace until end", () => {
			const results = findEmptyValueAssignments("bc=   ");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "bc");
		});

		test("should flag key= followed by tab", () => {
			const results = findEmptyValueAssignments("bc=\t");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "bc");
		});

		test("should not flag key=<tab>value as empty", () => {
			const results = findEmptyValueAssignments("bc=\tblue");
			assert.strictEqual(results.length, 0);
		});

		test("should flag key<tab>= as empty (tab before =)", () => {
			const results = findEmptyValueAssignments("bc\t=");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "bc");
		});

		test("should not flag key<tab>=value as empty", () => {
			const results = findEmptyValueAssignments("bc\t=blue");
			assert.strictEqual(results.length, 0);
		});

		test("should not flag = inside quotes", () => {
			const results = findEmptyValueAssignments('bc="a="');
			assert.strictEqual(results.length, 0);
		});

		test("should handle hyphenated attribute names", () => {
			const results = findEmptyValueAssignments("border-color=");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].key, "border-color");
			assert.strictEqual(results[0].replacement, 'border-color=""');
		});

		test("should not flag key= when followed by another token after space", () => {
			// bc= followed by fg="red" is ambiguous (the space before fg
			// is handled by findSpacesAroundEquals instead).
			const results = findEmptyValueAssignments('bc= fg="red"');
			assert.strictEqual(results.length, 0);
		});

		test("should return correct offsets", () => {
			const text = ".class bc=";
			const results = findEmptyValueAssignments(text);
			assert.strictEqual(results.length, 1);
			assert.strictEqual(text.slice(results[0].start, results[0].end), "bc=");
		});

		test("should not flag = not preceded by an identifier", () => {
			const results = findEmptyValueAssignments("=");
			assert.strictEqual(results.length, 0);
		});
	});

	suite("extractBlocks (CRLF)", () => {
		test("should not return blocks from inside a code block with CRLF", () => {
			const text = "---\r\ntitle: Test\r\n---\r\n\r\n```{r}\r\nfunction(x) {\r\n  x + 1\r\n}\r\n```\r\n";
			const blocks = extractBlocks(text);
			// Only the {r} on the fence header should be returned, not the
			// curly braces inside the code body.
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, "r");
		});

		test("should return {r} from fence header with CRLF", () => {
			const text = "text\r\n```{r}\r\ncode\r\n```\r\nmore";
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, "r");
			assert.strictEqual(blocks[0].type, "element");
		});

		test("should not produce spaces-around-equals findings inside code blocks with CRLF", () => {
			const text = ["---", "title: Test", "---", "", "```{r}", "x = 1", "y = 2", "```", ""].join("\r\n");
			const blocks = extractBlocks(text);
			// Only {r} from the fence header.
			const codeBlocks = blocks.filter((b) => b.content !== "r");
			for (const block of codeBlocks) {
				const findings = findSpacesAroundEquals(block.content);
				assert.strictEqual(findings.length, 0, `Unexpected finding in block content: "${block.content}"`);
			}
		});

		test("should not return blocks from R code with key = value patterns and CRLF", () => {
			const text = [
				"---",
				"title: Example document",
				"---",
				"",
				"```{r}",
				"#| label: example-code",
				"",
				"theme_simulation <- function() {",
				"  theme_minimal() +",
				"    theme(",
				'      axis.text.y = element_text(face = "bold"),',
				"      axis.text.x = element_text(angle = 45, hjust = 1),",
				'      strip.background = element_rect(fill = "#F0F0F0", colour = NA),',
				"    )",
				"}",
				"```",
			].join("\r\n");
			const blocks = extractBlocks(text);
			// Only {r} from the fence header should be extracted.
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, "r");
		});
		test("should not return blocks from inside an indented code block", () => {
			const text = [
				"- demo",
				"",
				'  ```{.r filename="demo.qmd"}',
				"  function(x = 1) {",
				"    x = 1",
				"  }",
				"  ```",
				"",
				"- test",
			].join("\n");
			const blocks = extractBlocks(text);
			// Only {.r filename="demo.qmd"} from the fence header.
			assert.strictEqual(blocks.length, 1);
			assert.ok(blocks[0].content.startsWith(".r"));
		});

		test("should not produce spaces-around-equals findings inside indented code blocks", () => {
			const text = ["- demo", "", "  ```{r}", "  x = 1", "  y = 2", "  ```"].join("\n");
			const blocks = extractBlocks(text);
			const codeBlocks = blocks.filter((b) => b.content !== "r");
			for (const block of codeBlocks) {
				const findings = findSpacesAroundEquals(block.content);
				assert.strictEqual(findings.length, 0, `Unexpected finding in block content: "${block.content}"`);
			}
		});

		test("should not extract blocks from code body when fence info has quoted backticks", () => {
			const text = [
				'```{.r code-summary="Show `theme_brand()` implementation"}',
				"theme_brand <- function() {",
				"  amount = 0.25",
				"}",
				"```",
			].join("\n");
			const blocks = extractBlocks(text);
			// Only the fence header block should be extracted.
			assert.strictEqual(blocks.length, 1);
			assert.ok(blocks[0].content.startsWith(".r"));
		});

		test("should not produce spaces-around-equals findings when fence info has quoted backticks", () => {
			const text = ['```{.r code-summary="Show `theme_brand()` implementation"}', "amount = 0.25", "```"].join("\n");
			const blocks = extractBlocks(text);
			for (const block of blocks) {
				const findings = findSpacesAroundEquals(block.content);
				assert.strictEqual(findings.length, 0, `Unexpected finding in block content: "${block.content}"`);
			}
		});
	});

	suite("extractBlocks (inline code spans)", () => {
		test("should extract an attribute between two fences of the same run length", () => {
			// The opening run of the first fence must not pair with the opening
			// run of the second. A span across both would swallow the prose
			// between them, and the attribute in it would report nothing.
			const text = [
				"```{r}",
				"x <- 1",
				"```",
				"",
				"Prose with [text]{.note} in it.",
				"",
				"```{python}",
				"y = 1",
				"```",
				"",
			].join("\n");
			const blocks = extractBlocks(text);
			const contents = blocks.map((block) => block.content);
			assert.ok(contents.includes(".note"), `Expected ".note" among ${JSON.stringify(contents)}`);
		});

		test("should not extract attribute block from inside a single-backtick span", () => {
			const text = 'Pandoc syntax: `{key="value"}` produces an attribute.';
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});

		test("should not extract attribute block with spaces around = inside backticks", () => {
			const text = 'But `{key = "value"}` does not.';
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});

		test("should not produce spaces-around-equals diagnostic for backtick-wrapped {key = value}", () => {
			const text = 'see `{key = "value"}` here';
			const blocks = extractBlocks(text);
			for (const block of blocks) {
				assert.strictEqual(findSpacesAroundEquals(block.content).length, 0);
			}
		});

		test("should still extract a real {=html} attribute on inline code", () => {
			// Pandoc raw inline: `code`{=html} — the {=html} attribute is OUTSIDE
			// the inline code span and is a legitimate attribute block.
			const text = "x `code`{=html} y";
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, "=html");
		});

		test("should still extract a normal attribute outside any backticks", () => {
			const text = '[span]{.cls key="value"} and `inline {a=b}`';
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, '.cls key="value"');
		});

		test("should not extract attribute from inside a double-backtick span", () => {
			const text = "before ``contains {key = val} here`` after";
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});
	});

	suite("extractBlocks (large input)", () => {
		// Each input took minutes with a scan that restarts at every opening
		// delimiter, so the suite timeout fails a quadratic scan.
		const count = 200_000;

		test("should scan braces with no closing brace in linear time", () => {
			assert.deepStrictEqual(extractBlocks("[a]{ ".repeat(count)), []);
		});

		test("should scan shortcode openings with no closing delimiter in linear time", () => {
			assert.deepStrictEqual(extractBlocks("{{<".repeat(count)), []);
		});

		test("should scan many attributes between many fenced blocks in linear time", () => {
			const text = "```{r}\nx\n```\n\n[a]{.b} `c`\n\n".repeat(count / 10);
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.filter((block) => block.content === ".b").length, count / 10);
		});

		test("should read an attribute with a brace inside up to the first closing brace", () => {
			const text = "[a]{b{c} d}";
			const blocks = extractBlocks(text);
			assert.deepStrictEqual(
				blocks.map((block) => [block.content, block.contentOffset]),
				[["b{c", 4]],
			);
		});

		test("should skip a shortcode whose first > does not close it", () => {
			const text = "{{< a > b >}} {{< c >}}";
			const blocks = extractBlocks(text).filter((block) => block.type === "shortcode");
			assert.deepStrictEqual(
				blocks.map((block) => block.content),
				[" c "],
			);
		});
	});

	suite("extractBlocks (escaped shortcodes)", () => {
		test("should not return an escaped shortcode", () => {
			const text = "Write {{{< var name >}}} to show the shortcode.";
			assert.deepStrictEqual(
				extractBlocks(text).filter((block) => block.type === "shortcode"),
				[],
			);
		});

		test("should return a shortcode next to a brace that does not escape it", () => {
			const text = "{{{< var a >}} and {{< var b >}}}";
			const shortcodes = extractBlocks(text).filter((block) => block.type === "shortcode");
			assert.deepStrictEqual(
				shortcodes.map((block) => block.content),
				[" var a ", " var b "],
			);
		});
	});

	suite("extractBlocks (YAML front matter)", () => {
		test("should not extract a {...} block from a YAML literal block scalar", () => {
			const text = [
				"---",
				"format: typst",
				"include-before-body:",
				"  - text: |",
				"      #show raw.where(block: false): it => {",
				"        let text = it.text();",
				"        it",
				"      }",
				"---",
				"",
				"body",
			].join("\n");
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});

		test("should not produce spaces-around-equals findings inside YAML front matter", () => {
			const text = [
				"---",
				"format: typst",
				"include-before-body:",
				"  - text: |",
				"      it => {",
				"        let text = it.text();",
				"      }",
				"---",
			].join("\n");
			const blocks = extractBlocks(text);
			for (const block of blocks) {
				assert.strictEqual(findSpacesAroundEquals(block.content).length, 0);
			}
		});

		test("should not extract {a=b} inside a quoted YAML scalar value", () => {
			const text = ["---", 'title: "literal {a = b} text"', "---", ""].join("\n");
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});

		test("should still extract attribute blocks after the closing front matter", () => {
			const text = ["---", "title: Test", "---", "", '[span]{.cls key="value"}'].join("\n");
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, '.cls key="value"');
		});

		test("should be unaffected when the document has no front matter", () => {
			const text = '[span]{.cls key="value"}';
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, '.cls key="value"');
		});

		test("should handle CRLF front matter correctly", () => {
			const text = ["---", "format: typst", "include-before-body:", "  - text: |", "      it => { x }", "---", ""].join(
				"\r\n",
			);
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});
	});

	suite("extractBlocks (math)", () => {
		test("should not extract a block from \\text{} in display math", () => {
			const text = ["$$", "\\text{X = Y}", "$$"].join("\n");
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});

		test("should not produce spaces-around-equals findings inside display math", () => {
			const text = ["$$", "\\text{X = Y}", "$$"].join("\n");
			const blocks = extractBlocks(text);
			for (const block of blocks) {
				assert.strictEqual(findSpacesAroundEquals(block.content).length, 0);
			}
		});

		test("should not extract a block from \\frac{a = b}{c} in inline math", () => {
			const text = "value $\\frac{a = b}{c}$ here";
			const blocks = extractBlocks(text);
			assert.strictEqual(blocks.length, 0);
		});
	});

	suite("extractBlocks (attribute contexts)", () => {
		test("should extract a span attribute block", () => {
			const blocks = extractBlocks('[text]{.cls key = "v"}');
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, '.cls key = "v"');
		});

		test("should extract a div attribute block and flag spaces around =", () => {
			const blocks = extractBlocks('::: {.panel key = "v"}\n\ncontent\n\n:::');
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(findSpacesAroundEquals(blocks[0].content).length, 1);
		});

		test("should extract a header attribute block", () => {
			const blocks = extractBlocks('# Title {#id key = "v"}');
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(findSpacesAroundEquals(blocks[0].content).length, 1);
		});

		test("should extract a link attribute block", () => {
			const blocks = extractBlocks("[text](url){.cls}");
			assert.strictEqual(blocks.length, 1);
			assert.strictEqual(blocks[0].content, ".cls");
		});
	});

	suite("extractBareWords", () => {
		test("should extract bare word from element content", () => {
			const results = extractBareWords(".class myword");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "myword");
		});

		test("should not match class prefixes", () => {
			const results = extractBareWords(".class");
			assert.strictEqual(results.length, 0);
		});

		test("should not match id prefixes", () => {
			const results = extractBareWords("#my-id");
			assert.strictEqual(results.length, 0);
		});

		test("should not match key=value pairs", () => {
			const results = extractBareWords('bc="blue"');
			assert.strictEqual(results.length, 0);
		});

		test("should not match key= (empty value)", () => {
			const results = extractBareWords("bc=");
			assert.strictEqual(results.length, 0);
		});

		test("should extract multiple bare words", () => {
			const results = extractBareWords(".class foo bar");
			assert.strictEqual(results.length, 2);
			assert.strictEqual(results[0].word, "foo");
			assert.strictEqual(results[1].word, "bar");
		});

		test("should extract bare word among mixed tokens", () => {
			const results = extractBareWords('.class #id bc="blue" myword');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "myword");
		});

		test("should return correct offsets", () => {
			const content = ".class myword";
			const results = extractBareWords(content);
			assert.strictEqual(results.length, 1);
			assert.strictEqual(content.slice(results[0].start, results[0].end), "myword");
		});

		test("should handle empty content", () => {
			const results = extractBareWords("");
			assert.strictEqual(results.length, 0);
		});

		test("should skip quoted strings", () => {
			const results = extractBareWords('"hello" world');
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "world");
		});

		test("should not treat lone . as class prefix consuming next word", () => {
			const results = extractBareWords(". foo");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "foo");
		});

		test("should not treat lone # as id prefix consuming next word", () => {
			const results = extractBareWords("# bar");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "bar");
		});

		test("should not emit bare hyphen as a word", () => {
			const results = extractBareWords(".class - foo");
			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].word, "foo");
		});
	});

	suite("findInlineReplacement", () => {
		const fields: Record<string, FieldDescriptor> = {
			old: { type: "number", deprecated: { replaceWith: "new" } },
			new: { type: "number", aliases: ["n"] },
			orphan: { type: "number", deprecated: { replaceWith: "missing" } },
			plain: { type: "number" },
		};
		const resolvers: [string, (name: string) => FieldDescriptor | undefined][] = [
			["attribute list", (name) => findFieldDescriptor(fields, name)],
			["shortcode", (name) => resolveShortcodeAttribute({ attributes: fields }, name)],
		];

		for (const [label, resolve] of resolvers) {
			suite(label, () => {
				test("a missing replacement takes the value", () => {
					assert.deepStrictEqual(findInlineReplacement(fields.old, { old: "abc" }, resolve), {
						key: "new",
						descriptor: fields.new,
					});
				});

				test("a replacement written under its name counts as present", () => {
					assert.strictEqual(findInlineReplacement(fields.old, { old: "abc", new: "3" }, resolve), undefined);
				});

				test("a replacement written as an alias counts as present", () => {
					assert.strictEqual(findInlineReplacement(fields.old, { old: "abc", n: "3" }, resolve), undefined);
				});

				test("an undeclared replacement gives none", () => {
					assert.strictEqual(findInlineReplacement(fields.orphan, { orphan: "1" }, resolve), undefined);
				});

				test("a field without replaceWith gives none", () => {
					assert.strictEqual(findInlineReplacement(fields.plain, { plain: "1" }, resolve), undefined);
				});
			});
		}
	});

	suite("required options", () => {
		const target: FieldDescriptor = { type: "number", required: true, aliases: ["w"] };
		const descriptors: Record<string, FieldDescriptor> = {
			"fig-width": target,
			old: { type: "number", deprecated: { replaceWith: "fig-width" } },
		};

		suite("isRequiredPresent", () => {
			test("a name, an alias or a variant spelling is present", () => {
				for (const written of ["fig-width", "w", "fig_width"]) {
					assert.ok(isRequiredPresent("fig-width", target, { [written]: 1 }, descriptors), written);
				}
			});

			test("an underscored declaration is satisfied by the hyphenated spelling", () => {
				const underscored: FieldDescriptor = { type: "number", required: true };
				assert.ok(isRequiredPresent("fig_width", underscored, { "fig-width": "1" }, { fig_width: underscored }));
			});

			test("a written deprecated field satisfies its replacement", () => {
				assert.ok(isRequiredPresent("fig-width", target, { old: 1 }, descriptors));
			});

			test("a deprecated field without replaceWith does not satisfy another required field", () => {
				const plain: Record<string, FieldDescriptor> = { ...descriptors, old: { type: "number", deprecated: "gone" } };
				assert.ok(!isRequiredPresent("fig-width", target, { old: 1 }, plain));
			});

			test("an alias of a deprecated field satisfies its replacement", () => {
				const aliased: Record<string, FieldDescriptor> = {
					...descriptors,
					old: { type: "number", aliases: ["o"], deprecated: { replaceWith: "fig-width" } },
				};
				assert.ok(isRequiredPresent("fig-width", target, { o: 1 }, aliased));
			});

			test("only the exact replaceWith spelling names the replacement", () => {
				const variant: Record<string, FieldDescriptor> = {
					...descriptors,
					old: { type: "number", deprecated: { replaceWith: "fig_width" } },
				};
				assert.ok(!isRequiredPresent("fig-width", target, { old: 1 }, variant));
				const exact: Record<string, FieldDescriptor> = {
					underscored: { type: "number", required: true },
					old: { type: "number", deprecated: { replaceWith: "underscored" } },
				};
				assert.ok(isRequiredPresent("underscored", exact.underscored, { old: 1 }, exact));
			});

			test("a required field that is itself deprecated with replaceWith is present when written", () => {
				const both: FieldDescriptor = { type: "number", required: true, deprecated: { replaceWith: "new" } };
				const descriptors = { old: both, new: { type: "number" } };
				assert.ok(isRequiredPresent("old", both, { old: 1 }, descriptors));
				assert.ok(!isRequiredPresent("old", both, {}, descriptors));
			});

			test("a required object is not present through the defaults of its properties", () => {
				const object: FieldDescriptor = {
					type: "object",
					required: true,
					properties: { user: { type: "string", default: "anonymous" } },
				};
				assert.ok(!isRequiredPresent("auth", object, {}, { auth: object }));
			});

			test("names inherited by a plain object are not written", () => {
				for (const inherited of ["constructor", "toString"]) {
					const hostile: FieldDescriptor = { type: "number", required: true, aliases: [inherited] };
					assert.ok(!isRequiredPresent("fig-width", hostile, {}, { "fig-width": hostile }));
				}
			});

			test("a required field with a default is present", () => {
				const defaulted: FieldDescriptor = { type: "number", required: true, default: 1 };
				assert.ok(isRequiredPresent("fig-width", defaulted, {}, { "fig-width": defaulted }));
			});

			test("a descriptor with deprecated null validates normally", () => {
				const nulled = { type: "number", deprecated: null } as unknown as FieldDescriptor;
				assert.deepStrictEqual(
					validateInlineValue("x", "abc", nulled).map((finding) => finding.code),
					["schema-type-mismatch"],
				);
				assert.deepStrictEqual(validateInlineValue("x", "1", nulled), []);
			});

			test("a required field with a default is present when it is written and forwarded by replaceWith", () => {
				const cleared: FieldDescriptor = {
					type: "number",
					required: true,
					default: 1,
					deprecated: { replaceWith: "new" },
				};
				assert.ok(isRequiredPresent("old", cleared, { old: "1" }, { old: cleared, new: { type: "number" } }));
			});

			test("a required field with a default and replaceWith is present when it is not written", () => {
				const cleared: FieldDescriptor = {
					type: "number",
					required: true,
					default: 1,
					deprecated: { replaceWith: "new" },
				};
				assert.ok(isRequiredPresent("old", cleared, {}, { old: cleared, new: { type: "number" } }));
			});

			test("a missing field is absent", () => {
				assert.ok(!isRequiredPresent("fig-width", target, { other: 1 }, descriptors));
				assert.ok(!isRequiredPresent("fig-width", target, {}, descriptors));
			});
		});

		let defaulted = false;
		const required = (): FieldDescriptor => (defaulted ? { ...target, default: 1 } : target);

		const codes = (diagnostics: vscode.Diagnostic[]) =>
			diagnostics.map((diagnostic) => (typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code));

		async function inDocument(content: string, run: (provider: unknown, document: vscode.TextDocument) => void) {
			const document = await vscode.workspace.openTextDocument({ language: "markdown", content });
			const provider = new InlineAttributeDiagnosticsProvider({} as SchemaCache);
			try {
				run(provider, document);
			} finally {
				provider.dispose();
			}
		}

		async function cellCodes(lines: string): Promise<(string | number | undefined)[]> {
			const content = `\`\`\`{typst}\n${lines
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => `//| ${line}`)
				.join("\n")}\n\`\`\`\n`;
			const schemas: CellOptionSchemas = {
				typst: cellOptions({
					"fig-width": { descriptor: required(), source: "ext" },
					old: { descriptor: descriptors.old, source: "ext" },
				}),
			};
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument(content, (provider, document) => {
				const text = document.getText();
				for (const block of getDocumentFencedBlocks(document, text)) {
					(provider as { validateCellBlock: (...args: unknown[]) => void }).validateCellBlock(
						block,
						text,
						schemas,
						document,
						diagnostics,
					);
				}
			});
			return codes(diagnostics);
		}

		async function elementCodes(attributes: string): Promise<(string | number | undefined)[]> {
			const schemas: ExtensionAttributeSchema[] = [
				{ source: "ext", sourceId: "ext", groups: { cls: { "fig-width": required(), old: descriptors.old } } },
			];
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument(`[text]{.cls ${attributes}}\n`, (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateElementBlock: (...args: unknown[]) => void }).validateElementBlock(
					block,
					document.getText(),
					schemas,
					document,
					diagnostics,
					[],
					false,
				);
			});
			return codes(diagnostics);
		}

		async function shortcodeCodes(attributes: string): Promise<(string | number | undefined)[]> {
			const schemas = new Map<string, ShortcodeSchema>([
				["demo", { attributes: { ...descriptors, "fig-width": required() } }],
			]);
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument(`{{< demo ${attributes} >}}\n`, (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateShortcodeBlock: (...args: unknown[]) => void }).validateShortcodeBlock(
					block,
					document.getText(),
					schemas,
					document,
					diagnostics,
					[],
				);
			});
			return codes(diagnostics);
		}

		const surfaces: [string, (written: string) => Promise<(string | number | undefined)[]>, string][] = [
			["a cell", cellCodes, "\n"],
			["an element", elementCodes, " "],
			["a shortcode", shortcodeCodes, " "],
		];

		for (const [surface, runAll, separator] of surfaces) {
			const run = async (written: string) =>
				(await runAll(written)).filter((code) => code === "schema-required-missing");
			const write = (...pairs: string[]) => pairs.join(separator);
			const assign = (name: string) => (surface === "a cell" ? `${name}: 1` : `${name}="1"`);
			const assignAbc = (name: string) => (surface === "a cell" ? `${name}: abc` : `${name}="abc"`);

			test(`${surface} checks a deprecated value against a missing replacement`, async () => {
				const found = await runAll(assignAbc("old"));
				assert.ok(found.includes("schema-deprecated"), String(found));
				assert.ok(found.includes("schema-type-mismatch"), String(found));
			});

			test(`${surface} leaves a deprecated value alone when an alias writes the replacement`, async () => {
				const found = await runAll(write(assignAbc("old"), assign("w")));
				assert.ok(found.includes("schema-deprecated"), String(found));
				assert.ok(!found.includes("schema-type-mismatch"), String(found));
			});

			test(`${surface} validates the underscore spelling against the declared option`, async () => {
				assert.deepStrictEqual(await runAll(assignAbc("fig_width")), ["schema-type-mismatch"]);
			});

			test(`${surface} counts the underscore spelling of a required option`, async () => {
				assert.deepStrictEqual(await run(write(assign("fig_width"))), []);
			});

			test(`${surface} counts a deprecated option that names the required one`, async () => {
				assert.deepStrictEqual(await run(write(assign("old"))), []);
			});

			test(`${surface} counts a required option that has a default`, async () => {
				defaulted = true;
				try {
					assert.deepStrictEqual(await run(write(assign("other"))), []);
				} finally {
					defaulted = false;
				}
			});

			test(`${surface} still reports a missing required option`, async () => {
				assert.deepStrictEqual(await run(write(assign("other"))), ["schema-required-missing"]);
			});
		}

		test("a replacement written with the other separator is not forwarded to", async () => {
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument('[text]{.cls old="abc" fig_width="2"}\n', (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateElementBlock: (...args: unknown[]) => void }).validateElementBlock(
					block,
					document.getText(),
					[{ source: "ext", sourceId: "ext", groups: { cls: { "fig-width": target, old: descriptors.old } } }],
					document,
					diagnostics,
					[],
					false,
				);
			});
			assert.deepStrictEqual(codes(diagnostics), ["schema-deprecated"]);
		});

		test("an element does not flag the underscore spelling as unknown", async () => {
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument('[text]{.cls fig_width="1"}\n', (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateElementBlock: (...args: unknown[]) => void }).validateElementBlock(
					block,
					document.getText(),
					[{ source: "ext", sourceId: "ext", groups: { cls: { "fig-width": target } } }],
					document,
					diagnostics,
					[],
					true,
				);
			});
			assert.deepStrictEqual(codes(diagnostics), []);
		});

		test("an element and a shortcode count the hyphen spelling of an underscored required attribute", async () => {
			const underscored: Record<string, FieldDescriptor> = { fig_width: target };
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument('[text]{.cls fig-width="1"}\n', (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateElementBlock: (...args: unknown[]) => void }).validateElementBlock(
					block,
					document.getText(),
					[{ source: "ext", sourceId: "ext", groups: { cls: { fig_width: target } } }],
					document,
					diagnostics,
					[],
					false,
				);
			});
			await inDocument('{{< demo fig-width="1" >}}\n', (provider, document) => {
				const [block] = extractBlocks(document.getText());
				(provider as { validateShortcodeBlock: (...args: unknown[]) => void }).validateShortcodeBlock(
					block,
					document.getText(),
					new Map<string, ShortcodeSchema>([["demo", { attributes: underscored }]]),
					document,
					diagnostics,
					[],
				);
			});
			assert.deepStrictEqual(codes(diagnostics), []);
		});

		test("a cell counts the hyphen spelling of an underscored required option", async () => {
			const underscored: CellOptionSchemas = {
				typst: cellOptions({
					fig_width: { descriptor: target, source: "ext" },
				}),
			};
			const diagnostics: vscode.Diagnostic[] = [];
			await inDocument("```{typst}\n//| fig-width: 1\n```\n", (provider, document) => {
				const text = document.getText();
				for (const block of getDocumentFencedBlocks(document, text)) {
					(provider as { validateCellBlock: (...args: unknown[]) => void }).validateCellBlock(
						block,
						text,
						underscored,
						document,
						diagnostics,
					);
				}
			});
			assert.deepStrictEqual(codes(diagnostics), []);
		});
	});

	suite("cell options", () => {
		const schemas: CellOptionSchemas = {
			typst: cellOptions({
				dpi: { descriptor: { type: "integer" }, source: "ext" },
				format: { descriptor: { type: "string", enum: ["svg", "png"] }, source: "ext" },
				old: {
					descriptor: { type: "string", deprecated: { replaceWith: "format" } },
					source: "ext",
				},
				must: {
					descriptor: { type: "string", required: true, aliases: ["need"] },
					source: "ext",
				},
				include: { descriptor: { type: "boolean" }, source: "ext" },
			}),
			r: cellOptions({
				"engine-mode": { descriptor: { type: "string", const: "fast" }, source: "ext" },
			}),
		};

		async function diagnose(content: string, cellSchemas = schemas): Promise<vscode.Diagnostic[]> {
			const document = await vscode.workspace.openTextDocument({ language: "markdown", content });
			const provider = new InlineAttributeDiagnosticsProvider({} as SchemaCache);
			try {
				const diagnostics: vscode.Diagnostic[] = [];
				const text = document.getText();
				for (const block of getDocumentFencedBlocks(document, text)) {
					(provider as unknown as { validateCellBlock: (...args: unknown[]) => void }).validateCellBlock(
						block,
						text,
						cellSchemas,
						document,
						diagnostics,
					);
				}
				return diagnostics;
			} finally {
				provider.dispose();
			}
		}

		const codeOf = (diagnostic: vscode.Diagnostic) =>
			typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code;
		const cell = (lines: string, language = "typst", prefix = "//") =>
			`\`\`\`{${language}}\n${lines
				.split("\n")
				.map((line) => `${prefix}| ${line}`)
				.join("\n")}\n\`\`\`\n`;

		test("a type mismatch is reported on the value", async () => {
			const [diagnostic, ...rest] = await diagnose(cell("must: x\ndpi: abc"));
			assert.strictEqual(rest.length, 0);
			assert.strictEqual(codeOf(diagnostic), "schema-type-mismatch");
			assert.ok(diagnostic.message.startsWith('Option "dpi"'));
			assert.strictEqual(diagnostic.source, "quarto-wizard");
			assert.strictEqual(diagnostic.range.start.line, 2);
			assert.strictEqual(diagnostic.range.start.character, 9);
		});

		test("a quoted number is valid", async () => {
			assert.deepStrictEqual(await diagnose(cell('must: x\ndpi: "300"')), []);
		});

		test("an enum value outside the list is reported", async () => {
			const found = await diagnose(cell("must: x\nformat: gif"));
			assert.strictEqual(found.length, 1);
			assert.strictEqual(codeOf(found[0]), "schema-enum");
		});

		test("a deprecated option is reported on the key", async () => {
			const found = await diagnose(cell("must: x\nold: svg"));
			const deprecated = found.find((diagnostic) => codeOf(diagnostic) === "schema-deprecated");
			assert.ok(deprecated);
			assert.strictEqual(deprecated.range.start.character, 4);
			assert.strictEqual(deprecated.range.end.character, 7);
		});

		test("a const mismatch is reported", async () => {
			const found = await diagnose(cell("engine-mode: other", "r", "#"));
			assert.deepStrictEqual(found.map(codeOf), ["schema-const"]);
		});

		test("undeclared options are never reported", async () => {
			assert.deepStrictEqual(await diagnose(cell("label: fig-x\necho: false\nmust: x")), []);
		});

		test("attribute groups do not reach cells", async () => {
			const found = await diagnose('```{.typst filename="Keisen" include="assets/x.typ"}\ncode\n```\n');
			assert.deepStrictEqual(found, []);
		});

		test("the language matches case-insensitively", async () => {
			const found = await diagnose(cell("must: x\ndpi: abc", "Typst"));
			assert.deepStrictEqual(found.map(codeOf), ["schema-type-mismatch"]);
		});

		test("the language matches without regard to hyphen or underscore", async () => {
			const hyphenated: CellOptionSchemas = {
				"my-lang": cellOptions({
					dpi: { descriptor: { type: "integer" }, source: "ext" },
				}),
			};
			for (const language of ["my_lang", "My-Lang"]) {
				const found = await diagnose(cell("dpi: abc", language, "#"), hyphenated);
				assert.deepStrictEqual(found.map(codeOf), ["schema-type-mismatch"]);
			}
		});

		test("a key with a block value is skipped", async () => {
			assert.deepStrictEqual(await diagnose("```{typst}\n//| must: x\n//| format:\n//|   - a\n```\n"), []);
		});

		test("a missing required option is reported on the fence line, empty or unclosed", async () => {
			for (const content of ["```{typst}\n```\n", "```{typst}\n//| dpi: 3\n"]) {
				const found = await diagnose(content);
				assert.deepStrictEqual(found.map(codeOf), ["schema-required-missing"]);
				assert.strictEqual(found[0].message, 'Required option "must" is missing.');
				assert.strictEqual(found[0].severity, vscode.DiagnosticSeverity.Error);
				assert.strictEqual(found[0].range.start.line, 0);
				assert.strictEqual(found[0].range.start.character, 0);
			}
		});

		test("an alias counts as the required option", async () => {
			assert.deepStrictEqual(await diagnose(cell("need: x")), []);
		});
	});

	suite("declarations of several extensions", () => {
		const codeOf = (diagnostic: vscode.Diagnostic) =>
			typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code;
		const summary = (diagnostics: vscode.Diagnostic[]) =>
			diagnostics.map((diagnostic) => `${codeOf(diagnostic)} ${diagnostic.message}`);

		const inc: Record<string, FieldDescriptor> = {
			include: { type: "string", pattern: "\\.typ$" },
			width: { type: "number" },
			caption: { type: "number" },
			dpi: { type: "integer" },
		};
		const tr: Record<string, FieldDescriptor> = {
			include: { type: "boolean" },
			width: { type: "number" },
			resolution: { type: "integer", aliases: ["dpi"] },
		};
		const engine: Record<string, FieldDescriptor> = { engine: { type: "string", required: true } };

		async function withProvider<T>(
			content: string,
			run: (provider: Record<string, (...args: unknown[]) => void>, document: vscode.TextDocument) => T,
		): Promise<T> {
			const document = await vscode.workspace.openTextDocument({ language: "markdown", content });
			const provider = new InlineAttributeDiagnosticsProvider({} as SchemaCache);
			try {
				return run(provider as unknown as Record<string, (...args: unknown[]) => void>, document);
			} finally {
				provider.dispose();
			}
		}

		async function element(
			attributes: string,
			schemas: ExtensionAttributeSchema[] = [
				{ source: "inc", sourceId: "inc", groups: { CodeBlock: inc } },
				{ source: "tr", sourceId: "tr", groups: { typst: tr } },
			],
			reportUnknown = false,
		): Promise<string[]> {
			return withProvider(`\`code\`{.typst ${attributes}}\n`, (provider, document) => {
				const diagnostics: vscode.Diagnostic[] = [];
				const [block] = extractBlocks(document.getText());
				provider.validateElementBlock(block, document.getText(), schemas, document, diagnostics, [], reportUnknown);
				return summary(diagnostics);
			});
		}

		const extension = (source: string, descriptors: Record<string, FieldDescriptor>): ExtensionDeclarations => ({
			source,
			sourceId: source,
			descriptors: Object.assign(Object.create(null), descriptors),
			origins: Object.fromEntries(Object.keys(descriptors).map((name) => [name, "any"])),
		});

		const typstCells = (...extensions: ExtensionDeclarations[]): CellOptionSchemas => ({
			typst: combineDeclarations(extensions),
		});

		async function cell(
			lines: string,
			schemas: CellOptionSchemas = typstCells(extension("inc", inc), extension("tr", tr)),
		): Promise<string[]> {
			const content = `\`\`\`{typst}\n${lines
				.split("\n")
				.map((line) => `//| ${line}`)
				.join("\n")}\n\`\`\`\n`;
			return withProvider(content, (provider, document) => {
				const diagnostics: vscode.Diagnostic[] = [];
				const text = document.getText();
				for (const block of getDocumentFencedBlocks(document, text)) {
					provider.validateCellBlock(block, text, schemas, document, diagnostics);
				}
				return summary(diagnostics);
			});
		}

		suite("validateDeclaredValue", () => {
			const declaration = (source: string, descriptor: FieldDescriptor) => ({
				descriptor,
				source,
				sourceId: source,
				groupOrigin: "any" as const,
			});

			test("one declaration keeps the message", () => {
				assert.deepStrictEqual(
					validateDeclaredValue("x", "abc", [declaration("a", { type: "number" })], "Attribute", () => undefined).map(
						(f) => f.message,
					),
					['Attribute "x": expected type "number", got string "abc".'],
				);
			});

			test("three extensions with the same finding are joined once", () => {
				const number: FieldDescriptor = { type: "number" };
				assert.deepStrictEqual(
					validateDeclaredValue(
						"x",
						"abc",
						[declaration("a", number), declaration("b", number), declaration("c", number)],
						"Option",
						() => undefined,
					).map((f) => f.message),
					['a, b and c: Option "x": expected type "number", got string "abc".'],
				);
			});
		});

		suite("an element", () => {
			test("a value only one extension rejects names that extension", async () => {
				assert.deepStrictEqual(await element('include="x.typ"'), [
					'schema-type-mismatch tr: Attribute "include": expected type "boolean", got string "x.typ".',
				]);
				const [finding, ...rest] = await element("include=true");
				assert.strictEqual(rest.length, 0);
				assert.ok(finding.startsWith("schema-pattern inc: "), finding);
			});

			test("a value every extension accepts gives no diagnostic", async () => {
				assert.deepStrictEqual(await element('width="3"'), []);
			});

			test("the same finding from two extensions is reported once with both names", async () => {
				assert.deepStrictEqual(await element('width="abc"'), [
					'schema-type-mismatch inc and tr: Attribute "width": expected type "number", got string "abc".',
				]);
			});

			test("a single declaring extension keeps the message", async () => {
				assert.deepStrictEqual(await element('caption="abc"'), [
					'schema-type-mismatch Attribute "caption": expected type "number", got string "abc".',
				]);
			});

			test("a required attribute of one extension names that extension", async () => {
				const schemas: ExtensionAttributeSchema[] = [
					{ source: "inc", sourceId: "inc", groups: { CodeBlock: inc } },
					{ source: "tr", sourceId: "tr", groups: { typst: { ...tr, ...engine } } },
				];
				assert.deepStrictEqual(await element('width="3"', schemas), [
					'schema-required-missing tr: Required attribute "engine" is missing.',
				]);
			});

			test("a required attribute of both extensions is reported once with both names", async () => {
				const schemas: ExtensionAttributeSchema[] = [
					{ source: "inc", sourceId: "inc", groups: { CodeBlock: { ...inc, ...engine } } },
					{ source: "tr", sourceId: "tr", groups: { typst: { ...tr, ...engine } } },
				];
				assert.deepStrictEqual(await element('width="3"', schemas), [
					'schema-required-missing inc and tr: Required attribute "engine" is missing.',
				]);
			});

			test("a bare word declared only by the second extension needs a value", async () => {
				assert.deepStrictEqual(await element("resolution"), [
					'schema-bare-attribute Attribute "resolution" requires a value assignment. Use resolution="value".',
				]);
			});

			test("a replacement is looked up in the declaring extension", async () => {
				const schemas: ExtensionAttributeSchema[] = [
					{ source: "tr", sourceId: "tr", groups: { typst: { new: { type: "string" } } } },
					{
						source: "inc",
						sourceId: "inc",
						groups: { CodeBlock: { old: { deprecated: { replaceWith: "new" } }, new: { type: "number" } } },
					},
				];
				const codes = (await element('old="abc"', schemas)).map((line) => line.split(" ")[0]);
				assert.deepStrictEqual(codes, ["schema-deprecated", "schema-type-mismatch"]);
			});

			test("an alias in one extension and a name in another are both checked", async () => {
				assert.deepStrictEqual(await element('dpi="abc"'), [
					'schema-type-mismatch inc and tr: Attribute "dpi": expected type "integer", got string "abc".',
				]);
			});

			test("an unknown spelling is reported, an alias of one extension is not", async () => {
				const schemas: ExtensionAttributeSchema[] = [
					{ source: "inc", sourceId: "inc", groups: { CodeBlock: { width: { type: "number" } } } },
					{ source: "tr", sourceId: "tr", groups: { typst: tr } },
				];
				assert.deepStrictEqual(await element('nope="1"', schemas, true), [
					'schema-unknown-attribute Unknown attribute "nope".',
				]);
				assert.deepStrictEqual(await element('dpi="3"', schemas, true), []);
			});
		});

		suite("a cell", () => {
			test("a value only one extension rejects names that extension", async () => {
				assert.deepStrictEqual(await cell("include: x.typ"), [
					'schema-type-mismatch tr: Option "include": expected type "boolean", got string "x.typ".',
				]);
				const [finding, ...rest] = await cell("include: true");
				assert.strictEqual(rest.length, 0);
				assert.ok(finding.startsWith("schema-pattern inc: "), finding);
			});

			test("a value every extension accepts gives no diagnostic", async () => {
				assert.deepStrictEqual(await cell("width: 3"), []);
			});

			test("the same finding from two extensions is reported once with both names", async () => {
				assert.deepStrictEqual(await cell("width: abc"), [
					'schema-type-mismatch inc and tr: Option "width": expected type "number", got string "abc".',
				]);
			});

			test("a single declaring extension keeps the message", async () => {
				assert.deepStrictEqual(await cell("caption: abc"), [
					'schema-type-mismatch Option "caption": expected type "number", got string "abc".',
				]);
			});

			test("a required option of one extension names that extension", async () => {
				assert.deepStrictEqual(
					await cell("width: 3", typstCells(extension("inc", inc), extension("tr", { ...tr, ...engine }))),
					['schema-required-missing tr: Required option "engine" is missing.'],
				);
			});

			test("a required option of both extensions is reported once with both names", async () => {
				assert.deepStrictEqual(
					await cell(
						"width: 3",
						typstCells(extension("inc", { ...inc, ...engine }), extension("tr", { ...tr, ...engine })),
					),
					['schema-required-missing inc and tr: Required option "engine" is missing.'],
				);
			});

			test("an extension that lists the language without options does not count", async () => {
				const schemas = mergeCellSchemas([
					{ source: "A", id: "a", schema: { cells: { typst: { options: { req: { required: true } } } } } },
					{ source: "B", id: "b", schema: { cells: { typst: {} } } },
				]);
				assert.deepStrictEqual(await cell("other: 1", schemas), [
					'schema-required-missing Required option "req" is missing.',
				]);
			});

			test("a replacement is looked up in the declaring extension", async () => {
				const schemas = typstCells(
					extension("tr", { new: { type: "string" } }),
					extension("inc", { old: { deprecated: { replaceWith: "new" } }, new: { type: "number" } }),
				);
				const codes = (await cell("old: abc", schemas)).map((line) => line.split(" ")[0]);
				assert.deepStrictEqual(codes, ["schema-deprecated", "schema-type-mismatch"]);
			});

			test("an alias in one extension and a name in another are both checked", async () => {
				assert.deepStrictEqual(await cell("dpi: abc"), [
					'schema-type-mismatch inc and tr: Option "dpi": expected type "integer", got string "abc".',
				]);
			});
		});
	});
});

suite("Inline Attribute Diagnostics Provider many documents", () => {
	const invalid = '[text]{.cls key = "value"}\n';
	const valid = "[text]{.cls}\n";
	let directory: string;
	let provider: InlineAttributeDiagnosticsProvider | undefined;

	setup(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "qw-inline-"));
		provider = undefined;
	});

	teardown(() => {
		provider?.dispose();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	let counter = 0;
	function qmd(text: string): vscode.Uri {
		const file = path.join(directory, `doc-${counter++}.qmd`);
		fs.writeFileSync(file, text);
		return vscode.Uri.file(file);
	}

	test("Keeps the findings of every document that a sweep covers", async () => {
		const first = qmd(invalid);
		const second = qmd(invalid);
		await vscode.workspace.openTextDocument(first);
		await vscode.workspace.openTextDocument(second);
		provider = new InlineAttributeDiagnosticsProvider(new RealSchemaCache());
		await diagnosticsSettle([first, second]);
	});

	test("Validates a document when it opens", async () => {
		provider = new InlineAttributeDiagnosticsProvider(new RealSchemaCache());
		const file = qmd(invalid);
		await vscode.workspace.openTextDocument(file);
		await diagnosticsSettle([file]);
	});

	test("Validates two documents edited within one debounce window", async () => {
		const first = await vscode.workspace.openTextDocument(qmd(valid));
		const second = await vscode.workspace.openTextDocument(qmd(valid));
		provider = new InlineAttributeDiagnosticsProvider(new RealSchemaCache());
		await replaceText(first, invalid);
		await replaceText(second, invalid);
		await diagnosticsSettle([first.uri, second.uri]);
	});
});

suite("Inline Attribute Diagnostics Provider schema changes", () => {
	/**
	 * A schema cache that has no schema until `ready` is set, then gives every
	 * extension a shortcode that no fixture declares, so the extension under
	 * test, which validates the same file, reports nothing for it.
	 */
	class DelayedSchemaCache extends RealSchemaCache {
		ready = false;

		override get(): ReturnType<RealSchemaCache["get"]> {
			if (!this.ready) {
				return null;
			}
			return {
				shortcodes: { "schema-change": { attributes: { size: { type: "number" } } } },
			} as unknown as ReturnType<RealSchemaCache["get"]>;
		}
	}

	const file = path.join(PROVIDER_FIXTURES, "schema-change.qmd");
	let provider: InlineAttributeDiagnosticsProvider | undefined;

	setup(() => {
		useProviderProject();
		provider = undefined;
	});

	teardown(() => {
		provider?.dispose();
		releaseProviderProject();
		fs.rmSync(file, { force: true });
	});

	const fromSchema = (diagnostics: readonly vscode.Diagnostic[]) =>
		diagnostics.some((diagnostic) => String(diagnostic.code).startsWith("schema-"));

	/**
	 * Build the provider and record what it sets on its own collection, apart
	 * from the findings of the extension under test on the same file.
	 */
	function createRecordedProvider(schemaCache: SchemaCache): vscode.Diagnostic[][] {
		const languages = vscode.languages as unknown as Record<string, unknown>;
		const original = languages.createDiagnosticCollection as typeof vscode.languages.createDiagnosticCollection;
		const sets: vscode.Diagnostic[][] = [];
		languages.createDiagnosticCollection = (name?: string) => {
			const collection = original(name);
			const set = collection.set.bind(collection) as (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => void;
			return new Proxy(collection, {
				get(target, property) {
					if (property !== "set") {
						const value: unknown = Reflect.get(target, property, target);
						return typeof value === "function" ? value.bind(target) : value;
					}
					return (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => {
						sets.push([...diagnostics]);
						set(uri, diagnostics);
					};
				},
			});
		};
		try {
			provider = new InlineAttributeDiagnosticsProvider(schemaCache);
		} finally {
			languages.createDiagnosticCollection = original;
		}
		return sets;
	}

	async function until(check: () => boolean): Promise<void> {
		const deadline = Date.now() + 5000;
		while (!check()) {
			if (Date.now() > deadline) {
				throw new Error("The provider did not set the expected diagnostics in 5000 ms.");
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	test("Validates the open documents again when the schemas change", async () => {
		fs.writeFileSync(file, "{{< schema-change size=large >}}\n");
		await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		const schemaCache = new DelayedSchemaCache();
		const sets = createRecordedProvider(schemaCache);
		// The open event can start a second validation beside the first one, so
		// both are let finish before the schemas appear.
		await until(() => sets.length > 0);
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.strictEqual(sets.some(fromSchema), false);

		schemaCache.ready = true;
		invalidateWorkspaceSchemaIndex();
		await until(() => sets.some(fromSchema));
	});

	test("Validates a document once for changes that come together", async () => {
		// Two watchers cover a schema file, so one save invalidates the schemas twice.
		fs.writeFileSync(file, "{{< schema-change size=large >}}\n");
		await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		const sets = createRecordedProvider(new DelayedSchemaCache());
		await until(() => sets.length > 0);
		await new Promise((resolve) => setTimeout(resolve, 300));

		const recorded = provider as unknown as { validateDocument: (document: vscode.TextDocument) => Promise<void> };
		const validate = recorded.validateDocument.bind(provider);
		let validations = 0;
		recorded.validateDocument = (document) => {
			if (document.uri.fsPath === file) {
				validations++;
			}
			return validate(document);
		};
		invalidateWorkspaceSchemaIndex();
		invalidateWorkspaceSchemaIndex();
		await until(() => validations > 0);
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.strictEqual(validations, 1);
	});
});
