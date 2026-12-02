import * as assert from "assert";
import type { ExtensionSchema } from "@quarto-wizard/schema";
import { findOptionsScope, optionsKeysOf } from "../../providers/optionsScope";

function schemaOf(optionsKey: string | undefined, option: string): ExtensionSchema {
	return { optionsKey, options: { [option]: { type: "string" } } } as ExtensionSchema;
}

suite("Options Scope", () => {
	const first = schemaOf("shared-key", "from-first");
	const second = schemaOf("shared-key", "from-second");
	const plain = schemaOf(undefined, "plain-option");
	const schemaMap = new Map<string, ExtensionSchema>([
		["acme/first", first],
		["first", first],
		["acme/second", second],
		["acme/plain", plain],
	]);

	test("The first schema in map order wins a shared options key", () => {
		assert.deepStrictEqual(
			optionsKeysOf(schemaMap),
			new Map([["shared-key", { extensionName: "acme/first", schema: first }]]),
		);
		const scope = findOptionsScope(["shared-key", "from-second"], schemaMap);
		assert.strictEqual(scope?.schema, first);
		assert.strictEqual(scope?.extensionName, "acme/first");
		assert.deepStrictEqual(scope?.rest, ["from-second"]);
	});

	test("Finds the options key in a format", () => {
		const scope = findOptionsScope(["format", "revealjs", "shared-key", "a"], schemaMap);
		assert.strictEqual(scope?.schema, first);
		assert.deepStrictEqual(scope?.rest, ["a"]);
	});

	test("Matches extensions.<name> only for a schema without an options key", () => {
		assert.strictEqual(findOptionsScope(["extensions", "acme/first", "x"], schemaMap), undefined);
		assert.strictEqual(findOptionsScope(["extensions", "acme/plain", "x"], schemaMap)?.schema, plain);
	});

	test("Returns nothing for an unknown key", () => {
		assert.strictEqual(findOptionsScope(["title"], schemaMap), undefined);
		assert.strictEqual(findOptionsScope(["format", "html"], schemaMap), undefined);
	});
});
