import * as assert from "assert";
import * as vscode from "vscode";
import { SchemaCache } from "@quarto-wizard/schema";
import { YamlDiagnosticsProvider } from "../../providers/yamlDiagnosticsProvider";
import { openProviderFixture, releaseProviderProject, useProviderProject } from "./providerFixtures";

suite("YAML Diagnostics Provider", () => {
	let provider: YamlDiagnosticsProvider;

	setup(() => {
		useProviderProject();
		provider = new YamlDiagnosticsProvider(new SchemaCache());
	});

	teardown(() => {
		provider.dispose();
		releaseProviderProject();
	});

	async function findingsOf(fixture: string): Promise<{ text: string; message: string; severity: number }[]> {
		const document = await openProviderFixture(fixture);
		await provider.validateDocument(document);
		return vscode.languages.getDiagnostics(document.uri).map((diagnostic) => ({
			text: document.getText(diagnostic.range),
			message: diagnostic.message,
			severity: diagnostic.severity,
		}));
	}

	test("Checks the options under the optionsKey of a schema", async () => {
		const findings = await findingsOf("diagnostics-options-key.qmd");
		assert.strictEqual(findings.length, 1);
		assert.strictEqual(findings[0].text, "other");
		assert.ok(findings[0].message.includes('Option "mode"'));
	});

	test("Checks the options under the optionsKey of a schema in a format", async () => {
		const findings = await findingsOf("diagnostics-options-key-format.qmd");
		assert.strictEqual(findings.length, 1);
		assert.strictEqual(findings[0].text, "other");
	});

	test("Does not require options in a format override of an optionsKey block", async () => {
		assert.deepStrictEqual(await findingsOf("diagnostics-options-key-format-override.qmd"), []);
	});

	test("Warns when the block of the optionsKey is not an object", async () => {
		const findings = await findingsOf("diagnostics-options-key-scalar.qmd");
		assert.deepStrictEqual(findings, [
			{
				text: "revealjs-plugin",
				message: 'The "revealjs-plugin" block should be an object.',
				severity: vscode.DiagnosticSeverity.Warning,
			},
		]);
	});

	test("Does not check extensions.<name> for a schema with an optionsKey", async () => {
		assert.deepStrictEqual(await findingsOf("diagnostics-options-key-extensions.qmd"), []);
	});

	test("Reports nothing when the document has no optionsKey block", async () => {
		assert.deepStrictEqual(await findingsOf("diagnostics-options-key-absent.qmd"), []);
	});
});
