import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { invalidateInstalledExtensionsCache } from "../../utils/installedExtensionsCache";
import { invalidateProjectRoots, setProjectRoots } from "../../utils/projectRootsRegistry";
import { invalidateWorkspaceSchemaIndex } from "../../utils/workspaceSchemaIndex";
import { makeRoot } from "./projectFixtures";

const FIXTURES = path.resolve(__dirname, "..", "..", "..", "test-fixtures", "providers");

/**
 * Point the project root registry at the provider fixture project, which holds
 * two installed extensions with a schema each: `acme/demo`, which has snippets,
 * and `acme/plugin`, which declares an `optionsKey`, so its options do not sit
 * under `extensions.<name>`.
 * Pair with {@link releaseProviderProject}.
 */
export function useProviderProject(): void {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		throw new Error("The test workspace folder is missing; the provider fixtures need it.");
	}
	invalidateInstalledExtensionsCache();
	invalidateWorkspaceSchemaIndex();
	setProjectRoots([makeRoot(folder, "providers")]);
}

export function releaseProviderProject(): void {
	invalidateInstalledExtensionsCache();
	invalidateWorkspaceSchemaIndex();
	invalidateProjectRoots();
}

export async function openProviderFixture(name: string): Promise<vscode.TextDocument> {
	return vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, name)));
}

/**
 * The position just after the first (or last) occurrence of `needle`.
 */
export function positionAfter(
	document: vscode.TextDocument,
	needle: string,
	which: "first" | "last" = "first",
): vscode.Position {
	const text = document.getText();
	const index = which === "first" ? text.indexOf(needle) : text.lastIndexOf(needle);
	if (index < 0) {
		throw new Error(`The fixture ${document.fileName} does not contain "${needle}".`);
	}
	return document.positionAt(index + needle.length);
}

/**
 * The position at the start of the first occurrence of `needle`, moved right
 * by `delta` characters.
 */
export function positionAt(document: vscode.TextDocument, needle: string, delta = 0): vscode.Position {
	const index = document.getText().indexOf(needle);
	if (index < 0) {
		throw new Error(`The fixture ${document.fileName} does not contain "${needle}".`);
	}
	return document.positionAt(index + delta);
}

/**
 * The position at the end of the line that follows the first line containing `needle`.
 */
export function endOfLineAfter(document: vscode.TextDocument, needle: string): vscode.Position {
	const found = positionAt(document, needle);
	return document.lineAt(found.line + 1).range.end;
}

export function labelOf(item: vscode.CompletionItem): string {
	return typeof item.label === "string" ? item.label : item.label.label;
}

export function labelsOf(items: readonly vscode.CompletionItem[] | undefined | null): string[] {
	return (items ?? []).map(labelOf);
}

export function hoverText(hover: vscode.Hover | null): string {
	if (!hover) {
		return "";
	}
	return hover.contents.map((content) => (typeof content === "string" ? content : content.value)).join("\n");
}

/**
 * Write a file that a test opens and the caller removes.
 *
 * @param directory - The folder to write in.
 * @param name - The file name, which gets a random prefix so two tests never share a file.
 * @param text - The content.
 */
export function writeTempFile(directory: string, name: string, text: string): vscode.Uri {
	fs.mkdirSync(directory, { recursive: true });
	const file = path.join(directory, `tmp-${Math.random().toString(36).slice(2, 10)}-${name}`);
	fs.writeFileSync(file, text);
	return vscode.Uri.file(file);
}

/** The folder that holds the provider fixtures. */
export const PROVIDER_FIXTURES = FIXTURES;

/**
 * Wait until the diagnostics of every document satisfy a check.
 * Rejects after `timeoutMs` with the diagnostics that were found.
 *
 * @param uris - The documents to watch.
 * @param check - Whether the diagnostics of one document are the expected ones.
 * @param timeoutMs - How long to wait.
 */
export async function diagnosticsSettle(
	uris: readonly vscode.Uri[],
	check: (diagnostics: readonly vscode.Diagnostic[]) => boolean = (diagnostics) => diagnostics.length > 0,
	timeoutMs = 5000,
): Promise<void> {
	const settled = () => uris.every((uri) => check(vscode.languages.getDiagnostics(uri)));
	if (settled()) {
		return;
	}
	await new Promise<void>((resolve, reject) => {
		const listener = vscode.languages.onDidChangeDiagnostics(() => {
			if (settled()) {
				clearTimeout(timer);
				listener.dispose();
				resolve();
			}
		});
		const timer = setTimeout(() => {
			listener.dispose();
			const found = uris.map((uri) => `${uri.fsPath}: ${vscode.languages.getDiagnostics(uri).length}`).join("; ");
			reject(new Error(`The diagnostics did not settle in ${timeoutMs} ms (${found}).`));
		}, timeoutMs);
	});
}

/**
 * Replace the whole text of a document in the editor, without saving it.
 *
 * @param document - The document to change.
 * @param text - The new text.
 */
export async function replaceText(document: vscode.TextDocument, text: string): Promise<void> {
	const edit = new vscode.WorkspaceEdit();
	edit.replace(
		document.uri,
		new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
		text,
	);
	await vscode.workspace.applyEdit(edit);
}
