import * as assert from "assert";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ExtensionSchema, FieldDescriptor } from "@quarto-wizard/schema";
import { collectCellOptionSchemas, mergeCellSchemas } from "../../providers/cellOptionSchemas";
import { cellLanguageKey } from "../../utils/cellOptions";
import { SchemaCache } from "@quarto-wizard/schema";
import { PROVIDER_FIXTURES, releaseProviderProject, useProviderProject } from "./providerFixtures";
import { resolveDeclarations } from "../../providers/attributeDeclarations";
import { collectShortcodeSchemas } from "../../providers/shortcodeCompletionProvider";
import {
	collectClassDefinitions,
	collectElementAttributeSchemas,
} from "../../providers/elementAttributeCompletionProvider";
import { setProjectRoots } from "../../utils/projectRootsRegistry";
import { getDocumentSchemas } from "../../utils/workspaceSchemaIndex";
import { makeRoot } from "./projectFixtures";

function cells(language: string, options: Record<string, FieldDescriptor>): ExtensionSchema {
	return { cells: { [language]: { options } } };
}

suite("cellOptionSchemas Test Suite", () => {
	suite("mergeCellSchemas", () => {
		test("matches a language without regard to case, hyphen or underscore", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: cells("my-lang", { dpi: { type: "integer" } }) },
				{ source: "B", schema: cells("My_Lang", { dpi: { type: "integer" } }) },
			]);
			assert.deepStrictEqual(Object.keys(merged), ["my-lang"]);
			assert.deepStrictEqual(
				merged["my-lang"].byName.dpi.map((declaration) => declaration.source),
				["A", "B"],
			);
		});

		test("keeps every declaration of a shared option, in discovery order", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: cells("typst", { dpi: { type: "integer", description: "from A" } }) },
				{ source: "B", schema: cells("typst", { dpi: { type: "integer", description: "from B" } }) },
			]);
			const declarations = merged.typst.byName.dpi;
			assert.deepStrictEqual(
				declarations.map((declaration) => [declaration.source, declaration.descriptor.description]),
				[
					["A", "from A"],
					["B", "from B"],
				],
			);
			assert.ok(declarations.every((declaration) => declaration.groupOrigin === "any"));
		});

		test("counts an extension once when its id repeats", () => {
			const schema = cells("typst", { dpi: { type: "integer" } });
			const merged = mergeCellSchemas([
				{ source: "A", id: "acme/demo", schema },
				{ source: "A", id: "acme/demo", schema },
			]);
			assert.strictEqual(merged.typst.byName.dpi.length, 1);
			assert.strictEqual(merged.typst.byExtension.length, 1);
		});

		test("merges copies of one extension, the first copy winning per option", () => {
			const merged = mergeCellSchemas([
				{ source: "A", id: "acme/demo", schema: cells("typst", { dpi: { type: "integer", description: "first" } }) },
				{ source: "A", id: "acme/demo", schema: cells("typst", { dpi: { type: "string" }, z: { type: "string" } }) },
			]);
			assert.strictEqual(merged.typst.byExtension.length, 1);
			assert.strictEqual(merged.typst.byName.dpi[0].descriptor.description, "first");
			assert.strictEqual(merged.typst.byName.z.length, 1);
		});

		test("counts entries without an id separately", () => {
			const schema = cells("typst", { dpi: { type: "integer" } });
			const merged = mergeCellSchemas([
				{ source: "A", schema },
				{ source: "A", schema },
			]);
			assert.strictEqual(merged.typst.byName.dpi.length, 2);
		});

		test("resolves an alias in one extension and a name in another to both", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: cells("typst", { dpi: { type: "integer" } }) },
				{ source: "B", schema: cells("typst", { resolution: { type: "integer", aliases: ["dpi"] } }) },
			]);
			assert.deepStrictEqual(
				resolveDeclarations(merged.typst, "dpi").map((declaration) => declaration.source),
				["A", "B"],
			);
			assert.deepStrictEqual(
				resolveDeclarations(merged.typst, "resolution").map((declaration) => declaration.source),
				["B"],
			);
		});

		test("resolves a hyphenated or underscored spelling", () => {
			const merged = mergeCellSchemas([{ source: "A", schema: cells("typst", { fig_width: { type: "number" } }) }]);
			assert.strictEqual(resolveDeclarations(merged.typst, "fig-width").length, 1);
		});

		test("merges language keys case-insensitively", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: cells("Typst", { dpi: { type: "integer" } }) },
				{ source: "B", schema: cells("typst", { fit: { type: "boolean" } }) },
			]);
			assert.deepStrictEqual(Object.keys(merged), ["typst"]);
			assert.deepStrictEqual(Object.keys(merged.typst.byName).sort(), ["dpi", "fit"]);
		});

		test("merges the options of one extension that spells a language two ways", () => {
			const merged = mergeCellSchemas([
				{
					source: "A",
					schema: {
						cells: {
							Typst: { options: { a: { type: "string" }, c: { type: "string", description: "first" } } },
							typst: { options: { b: { type: "string" }, c: { type: "string", description: "second" } } },
						},
					},
				},
			]);
			assert.deepStrictEqual(Object.keys(merged.typst.byName).sort(), ["a", "b", "c"]);
			assert.strictEqual(merged.typst.byName.c.length, 1);
			assert.strictEqual(merged.typst.byName.c[0].descriptor.description, "first");
		});

		test("does not resolve names from Object.prototype", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: cells("constructor", { toString: { type: "string" } }) },
				{ source: "B", schema: cells("python", { dpi: { type: "integer" } }) },
			]);
			assert.ok(Object.hasOwn(merged, "constructor"));
			const language = "constructor";
			const optionName = "toString";
			assert.strictEqual(merged[language].byName[optionName][0].source, "A");
			assert.strictEqual(merged.python.byName[language], undefined);
			assert.deepStrictEqual(resolveDeclarations(merged.python, "constructor"), []);
			assert.strictEqual(resolveDeclarations(merged.python, "dpi")[0].source, "B");
		});

		test("handles a __proto__ language and option name", () => {
			const merged = mergeCellSchemas([
				{ source: "A", schema: JSON.parse('{"cells":{"__proto__":{"options":{"__proto__":{"type":"string"}}}}}') },
			]);
			assert.strictEqual(merged[cellLanguageKey("__proto__")]?.byName["__proto__"]?.[0].source, "A");
		});

		test("ignores schemas without cells", () => {
			assert.deepStrictEqual(Object.keys(mergeCellSchemas([{ source: "A", schema: {} }])), []);
		});
	});

	suite("collectCellOptionSchemas", () => {
		setup(() => {
			useProviderProject();
		});

		teardown(() => {
			releaseProviderProject();
		});

		test("returns one declaration per option of the installed extension", async () => {
			const schemas = collectCellOptionSchemas(
				await getDocumentSchemas(vscode.Uri.file(path.join(PROVIDER_FIXTURES, "cells.qmd")), new SchemaCache()),
			);
			assert.ok(schemas.typst, JSON.stringify(Object.keys(schemas)));
			for (const declarations of Object.values(schemas.typst.byName)) {
				assert.strictEqual(declarations.length, 1);
			}
		});
	});
});

suite("Schemas of the project that owns a document", () => {
	const inProvider = () => vscode.Uri.file(path.join(PROVIDER_FIXTURES, "cells.qmd"));
	const inOther = () => vscode.Uri.file(path.join(PROVIDER_FIXTURES, "..", "schema-diagnostics", "doc.qmd"));

	setup(() => {
		const folder = vscode.workspace.workspaceFolders?.[0];
		assert.ok(folder, "The test workspace folder is missing.");
		useProviderProject();
		setProjectRoots([makeRoot(folder, "providers"), makeRoot(folder, "schema-diagnostics")]);
	});

	teardown(() => {
		releaseProviderProject();
	});

	test("reads the cell options of the owning project only", async () => {
		assert.ok(collectCellOptionSchemas(await getDocumentSchemas(inProvider(), new SchemaCache())).typst);
		assert.deepStrictEqual(
			Object.keys(collectCellOptionSchemas(await getDocumentSchemas(inOther(), new SchemaCache()))),
			[],
		);
	});

	test("reads the shortcodes of the owning project only", async () => {
		assert.ok(collectShortcodeSchemas(await getDocumentSchemas(inProvider(), new SchemaCache())).has("demo"));
		assert.strictEqual(collectShortcodeSchemas(await getDocumentSchemas(inOther(), new SchemaCache())).size, 0);
	});

	test("reads the element attributes and classes of the owning project only", async () => {
		assert.ok(collectElementAttributeSchemas(await getDocumentSchemas(inProvider(), new SchemaCache())).length > 0);
		assert.deepStrictEqual(collectElementAttributeSchemas(await getDocumentSchemas(inOther(), new SchemaCache())), []);
		assert.ok("demo-box" in collectClassDefinitions(await getDocumentSchemas(inProvider(), new SchemaCache())));
		assert.deepStrictEqual(collectClassDefinitions(await getDocumentSchemas(inOther(), new SchemaCache())), {});
	});

	test("reads every project for a document that no project owns", async () => {
		// An untitled buffer, such as a new reprex, belongs to no project.
		const untitled = vscode.Uri.parse("untitled:Untitled-1");
		assert.ok(collectShortcodeSchemas(await getDocumentSchemas(untitled, new SchemaCache())).has("demo"));
		const outside = vscode.Uri.file(path.join(PROVIDER_FIXTURES, "..", "..", "outside.qmd"));
		assert.ok(collectShortcodeSchemas(await getDocumentSchemas(outside, new SchemaCache())).has("demo"));
	});
});
