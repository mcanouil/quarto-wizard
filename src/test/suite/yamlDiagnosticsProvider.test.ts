import * as assert from "assert";
import * as vscode from "vscode";
import { SchemaCache } from "@quarto-wizard/schema";
import { YamlDiagnosticsProvider } from "../../providers/yamlDiagnosticsProvider";
import * as fs from "node:fs";
import {
	diagnosticsSettle,
	openProviderFixture,
	PROVIDER_FIXTURES,
	releaseProviderProject,
	replaceText,
	useProviderProject,
	writeTempFile,
} from "./providerFixtures";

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
		// The extension host runs its own provider, which now validates on open too, so a finding can arrive twice.
		const seen = new Map<string, { text: string; message: string; severity: number }>();
		for (const diagnostic of vscode.languages.getDiagnostics(document.uri)) {
			const { start } = diagnostic.range;
			seen.set(`${diagnostic.message}@${start.line}:${start.character}`, {
				text: document.getText(diagnostic.range),
				message: diagnostic.message,
				severity: diagnostic.severity,
			});
		}
		return [...seen.values()];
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

	suite("many documents", () => {
		const invalid = "---\nrevealjs-plugin:\n  mode: other\n---\n";
		const valid = "---\ntitle: Plain\n---\n";
		let files: vscode.Uri[];

		setup(() => {
			files = [];
		});

		teardown(() => {
			for (const file of files) {
				fs.rmSync(file.fsPath, { force: true });
			}
		});

		function temp(text: string): vscode.Uri {
			const file = writeTempFile(PROVIDER_FIXTURES, "many.qmd", text);
			files.push(file);
			return file;
		}

		test("Keeps the findings of every document that a sweep covers", async () => {
			const first = temp(invalid);
			const second = temp(invalid);
			await vscode.workspace.openTextDocument(first);
			await vscode.workspace.openTextDocument(second);
			const swept = new YamlDiagnosticsProvider(new SchemaCache());
			try {
				await diagnosticsSettle([first, second]);
			} finally {
				swept.dispose();
			}
		});

		test("Validates a document when it opens", async () => {
			const file = temp(invalid);
			await vscode.workspace.openTextDocument(file);
			await diagnosticsSettle([file]);
		});

		test("Validates two documents edited within one debounce window", async () => {
			const first = await vscode.workspace.openTextDocument(temp(valid));
			const second = await vscode.workspace.openTextDocument(temp(valid));
			await replaceText(first, invalid);
			await replaceText(second, invalid);
			await diagnosticsSettle([first.uri, second.uri]);
		});
	});
});
