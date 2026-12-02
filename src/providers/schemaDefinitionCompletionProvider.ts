import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	ALLOWED_TOP_LEVEL_KEYS,
	ALLOWED_FIELD_PROPERTIES,
	ALLOWED_TYPES,
	ALLOWED_SHORTCODE_KEYS,
	SCHEMA_V1_VERSION_URI,
	SCHEMA_V2_VERSION_URI,
	fieldDescriptorMetadata,
	shortcodeEntryMetadata,
	rootKeyMetadata,
	resolveSchemaVersion,
	OPTIONS_KEY_DESCRIPTION,
} from "@quarto-wizard/schema";
import { getErrorMessage } from "@quarto-wizard/core";
import { getDocumentYaml } from "../utils/documentScan";
import { keyPathOf } from "../utils/yamlAnnotated";
import { yamlCursorAt } from "../utils/yamlCursor";
import { logMessage } from "../utils/log";

/**
 * File patterns for schema definition YAML documents.
 */
export const SCHEMA_DEFINITION_SELECTOR: vscode.DocumentSelector = [
	{ language: "yaml", pattern: "**/_schema.{yml,yaml}" },
];

/**
 * Discriminated union describing the completion context within a
 * schema definition file.
 */
export type SchemaContext =
	| { kind: "root" }
	| { kind: "field-descriptor"; allowName?: boolean }
	| { kind: "shortcode-entry" }
	| { kind: "class-entry" }
	| { kind: "cell-entry" }
	| { kind: "value"; valueType: "type" | "boolean" | "schema-uri" }
	| null;

/**
 * Determine the schema context for a given key path.
 *
 * @param keyPath - The YAML key path from the cursor position.
 * @param isValuePosition - Whether the cursor is after a colon.
 * @returns The schema context, or null when no completions apply.
 */
export function getSchemaContext(keyPath: string[], isValuePosition: boolean): SchemaContext {
	// Value position handling.
	if (isValuePosition && keyPath.length > 0) {
		const lastKey = keyPath[keyPath.length - 1];

		// $schema at depth 1.
		if (lastKey === "$schema" && keyPath.length === 1) {
			return { kind: "value", valueType: "schema-uri" };
		}

		// Check whether we are inside a field-descriptor context.
		const parentCtx = getSchemaContext(keyPath.slice(0, -1), false);
		if (parentCtx && parentCtx.kind === "field-descriptor") {
			if (lastKey === "type") {
				return { kind: "value", valueType: "type" };
			}
			if (fieldDescriptorMetadata.booleanProperties.has(lastKey)) {
				return { kind: "value", valueType: "boolean" };
			}
		}

		return null;
	}

	// Key position handling.
	if (keyPath.length === 0) {
		return { kind: "root" };
	}

	const first = keyPath[0];

	// "options" section.
	if (first === "options") {
		if (keyPath.length === 1) {
			return null; // Children are user-defined names.
		}
		return resolveFieldDescriptorContext(keyPath.slice(2));
	}

	// "projects" is a simple array of strings; no structured completions.
	if (first === "projects") {
		return null;
	}

	// "formats" section.
	if (first === "formats") {
		if (keyPath.length <= 2) {
			return null; // Direct children and format names are user-defined.
		}
		return resolveFieldDescriptorContext(keyPath.slice(3));
	}

	// "attributes" section.
	if (first === "attributes") {
		if (keyPath.length <= 2) {
			return null;
		}
		return resolveFieldDescriptorContext(keyPath.slice(3));
	}

	// "classes" section.
	if (first === "classes") {
		if (keyPath.length === 1) {
			return null; // Children are user-defined class names.
		}
		if (keyPath.length === 2) {
			return { kind: "class-entry" };
		}
		return null;
	}

	// "cells" section.
	if (first === "cells") {
		if (keyPath.length === 1) {
			return null; // Children are language names.
		}
		if (keyPath.length === 2) {
			return { kind: "cell-entry" };
		}
		if (keyPath[2] !== "options" || keyPath.length === 3) {
			return null; // Children of options are user-defined option names.
		}
		return resolveFieldDescriptorContext(keyPath.slice(4));
	}

	// "shortcodes" section.
	if (first === "shortcodes") {
		if (keyPath.length === 1) {
			return null; // Children are shortcode names.
		}
		if (keyPath.length === 2) {
			return { kind: "shortcode-entry" };
		}

		const thirdKey = keyPath[2];

		if (thirdKey === "arguments") {
			// arguments is a list of field descriptors with `name`.
			return resolveFieldDescriptorContext(keyPath.slice(3), true);
		}

		if (thirdKey === "attributes") {
			if (keyPath.length === 3) {
				return null; // Children are user-defined attribute names.
			}
			return resolveFieldDescriptorContext(keyPath.slice(4));
		}

		return null;
	}

	return null;
}

/**
 * Walk path segments to determine whether we land on a field descriptor
 * level. Valid traversal steps are "items" (single descriptor) and
 * "properties" + user-defined name (skip both).
 *
 * @param segments - Remaining path segments after the section prefix and
 *   user-defined field name.
 * @param allowName - Whether to allow "name" as a field property (for
 *   shortcode arguments).
 * @returns A field-descriptor context, or null if the path lands on a
 *   user-defined level.
 */
function resolveFieldDescriptorContext(segments: string[], allowName = false): SchemaContext | null {
	let i = 0;
	while (i < segments.length) {
		const seg = segments[i];

		if (seg === "items") {
			// "items" maps to a single field descriptor; continue walking.
			i++;
			continue;
		}

		if (seg === "properties") {
			// "properties" is a map of user-defined names.
			if (i + 1 >= segments.length) {
				return null; // At the "properties" level: children are user-defined.
			}
			// Skip the user-defined name.
			i += 2;
			continue;
		}

		// Any other segment is a field property key; we are at field-descriptor level.
		return { kind: "field-descriptor", allowName };
	}

	// Exhausted all segments: we are at field-descriptor level.
	return { kind: "field-descriptor", allowName };
}

/**
 * Report whether a schema definition file declares the v2 `$schema`.
 * The line is read from the text, because a half-typed key leaves the document unparsable.
 */
function declaresV2(text: string): boolean {
	const match = /^\$schema:\s*["']?([^\s"'#]+)/m.exec(text);
	return resolveSchemaVersion(match?.[1]) === "v2";
}

/**
 * Provides YAML completions for Quarto extension schema definition
 * files (_schema.yml, _schema.yaml).
 */
export class SchemaDefinitionCompletionProvider implements vscode.CompletionItemProvider {
	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
	): vscode.CompletionItem[] | undefined {
		try {
			// Adjacency gate: only activate when _extension.yml exists.
			const dir = path.dirname(document.fileName);
			if (!fs.existsSync(path.join(dir, "_extension.yml")) && !fs.existsSync(path.join(dir, "_extension.yaml"))) {
				return undefined;
			}

			const text = document.getText();
			// The parse may be absent, because a key half typed into a document
			// leaves it unparsable, and that is the common case while completing one.
			const cursor = yamlCursorAt(document, position, text, getDocumentYaml(document, text));
			if (!cursor) {
				return undefined;
			}

			const isValuePosition = cursor.isValuePosition;
			const context = getSchemaContext(keyPathOf(cursor.path), isValuePosition);
			if (!context) {
				return undefined;
			}

			const items = this.buildCompletions(context, cursor.keys, declaresV2(text));

			if (!items || items.length === 0) {
				return undefined;
			}

			// When in value position, set replacement range from after the
			// colon to the cursor so leading whitespace is not doubled.
			if (isValuePosition) {
				const replaceRange = new vscode.Range(position.line, cursor.colon + 1, position.line, position.character);
				for (const item of items) {
					item.range = replaceRange;
				}
			}

			return items;
		} catch (error) {
			logMessage(`Schema definition completion error: ${getErrorMessage(error)}.`, "warn");
			return undefined;
		}
	}

	private buildCompletions(
		context: NonNullable<SchemaContext>,
		existingKeys: Set<string>,
		isV2: boolean,
	): vscode.CompletionItem[] {
		switch (context.kind) {
			case "root":
				return this.completeRootKeys(existingKeys, isV2);
			case "field-descriptor":
				return this.completeFieldDescriptorKeys(existingKeys, context.allowName);
			case "shortcode-entry":
				return this.completeShortcodeEntryKeys(existingKeys);
			case "class-entry":
				return this.completeClassEntryKeys(existingKeys);
			case "cell-entry":
				return this.completeCellEntryKeys(existingKeys);
			case "value":
				return this.completeValues(context.valueType);
		}
	}

	private completeRootKeys(existingKeys: Set<string>, isV2: boolean): vscode.CompletionItem[] {
		const items: vscode.CompletionItem[] = [];

		for (const key of ALLOWED_TOP_LEVEL_KEYS) {
			if (existingKeys.has(key)) {
				continue;
			}
			if (rootKeyMetadata.yamlHidden.has(key)) {
				continue;
			}

			if (key === "$schema") {
				const item = new vscode.CompletionItem("$schema", vscode.CompletionItemKind.Property);
				item.detail = "Schema version URI.";
				item.insertText = "$schema: ";
				item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				items.push(item);
			} else {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Module);
				item.detail = `Schema section "${key}".`;
				item.insertText = new vscode.SnippetString(`${key}:\n  $0`);
				item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				items.push(item);
			}
		}

		// `optionsKey` exists in the v2 vocabulary only, which the v1 key set lacks.
		if (isV2 && !existingKeys.has("optionsKey")) {
			const item = new vscode.CompletionItem("optionsKey", vscode.CompletionItemKind.Property);
			item.detail = "Top-level metadata key for the extension options.";
			item.documentation = new vscode.MarkdownString(OPTIONS_KEY_DESCRIPTION);
			item.insertText = "optionsKey: ";
			items.push(item);
		}

		return items;
	}

	private completeFieldDescriptorKeys(existingKeys: Set<string>, allowName?: boolean): vscode.CompletionItem[] {
		const items: vscode.CompletionItem[] = [];

		for (const key of ALLOWED_FIELD_PROPERTIES) {
			if (existingKeys.has(key)) {
				continue;
			}
			if (fieldDescriptorMetadata.yamlHidden.has(key)) {
				continue;
			}
			if (fieldDescriptorMetadata.shortcodeArgumentOnly.has(key) && !allowName) {
				continue;
			}

			const doc = fieldDescriptorMetadata.propertyDocs[key];
			const snippet = fieldDescriptorMetadata.snippetOverrides[key];

			if (fieldDescriptorMetadata.nestedProperties.has(key)) {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Module);
				if (doc) {
					item.detail = doc;
				}
				item.insertText = new vscode.SnippetString(`${key}:\n  $0`);
				item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				items.push(item);
			} else if (snippet) {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
				if (doc) {
					item.detail = doc;
				}
				item.insertText = new vscode.SnippetString(`${key}${snippet}`);
				items.push(item);
			} else {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
				if (doc) {
					item.detail = doc;
				}
				item.insertText = `${key}: `;
				if (fieldDescriptorMetadata.valueTriggerProperties.has(key)) {
					item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				}
				items.push(item);
			}
		}

		return items;
	}

	private completeShortcodeEntryKeys(existingKeys: Set<string>): vscode.CompletionItem[] {
		const items: vscode.CompletionItem[] = [];

		for (const key of ALLOWED_SHORTCODE_KEYS) {
			if (existingKeys.has(key)) {
				continue;
			}

			const doc = shortcodeEntryMetadata.propertyDocs[key];
			const snippet = shortcodeEntryMetadata.snippetOverrides[key];

			if (shortcodeEntryMetadata.nestedProperties.has(key)) {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Module);
				if (doc) {
					item.detail = doc;
				}
				item.insertText = new vscode.SnippetString(`${key}${snippet ?? ":\n  $0"}`);
				item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				items.push(item);
			} else {
				const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
				if (doc) {
					item.detail = doc;
				}
				item.insertText = `${key}: `;
				items.push(item);
			}
		}

		return items;
	}

	private completeClassEntryKeys(existingKeys: Set<string>): vscode.CompletionItem[] {
		const items: vscode.CompletionItem[] = [];

		const classEntryKeys: Record<string, string> = {
			description: "Human-readable description of the class.",
		};

		for (const [key, doc] of Object.entries(classEntryKeys)) {
			if (existingKeys.has(key)) {
				continue;
			}
			const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
			item.detail = doc;
			item.insertText = `${key}: `;
			items.push(item);
		}

		return items;
	}

	private completeCellEntryKeys(existingKeys: Set<string>): vscode.CompletionItem[] {
		const items: vscode.CompletionItem[] = [];

		const cellEntryKeys: Record<string, string> = {
			description: "Human-readable description of the cells.",
			options: "Cell options, declared by name.",
		};

		for (const [key, doc] of Object.entries(cellEntryKeys)) {
			if (existingKeys.has(key)) {
				continue;
			}
			const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
			item.detail = doc;
			item.insertText = key === "options" ? new vscode.SnippetString(`${key}:\n  $0`) : `${key}: `;
			items.push(item);
		}

		return items;
	}

	private completeValues(valueType: "type" | "boolean" | "schema-uri"): vscode.CompletionItem[] {
		switch (valueType) {
			case "type": {
				const items: vscode.CompletionItem[] = [];
				for (const t of ALLOWED_TYPES) {
					const item = new vscode.CompletionItem(t, vscode.CompletionItemKind.EnumMember);
					item.insertText = ` ${t}`;
					item.filterText = t;
					items.push(item);
				}
				return items;
			}
			case "boolean": {
				return ["true", "false"].map((v) => {
					const item = new vscode.CompletionItem(v, vscode.CompletionItemKind.Value);
					item.insertText = ` ${v}`;
					item.filterText = v;
					return item;
				});
			}
			case "schema-uri": {
				const uris: { uri: string; sortText: string }[] = [
					{ uri: SCHEMA_V2_VERSION_URI, sortText: "0" },
					{ uri: SCHEMA_V1_VERSION_URI, sortText: "1" },
				];
				return uris.map(({ uri, sortText }) => {
					const item = new vscode.CompletionItem(uri, vscode.CompletionItemKind.Constant);
					item.insertText = ` ${uri}`;
					item.filterText = uri;
					item.sortText = sortText;
					return item;
				});
			}
		}
	}
}
