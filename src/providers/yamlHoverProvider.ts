import * as vscode from "vscode";
import { formatType } from "@quarto-wizard/schema";
import type { SchemaCache, ExtensionSchema, FieldDescriptor, DeprecatedSpec } from "@quarto-wizard/schema";
import { formatExtensionId, getExtensionTypes, type InstalledExtension, getErrorMessage } from "@quarto-wizard/core";
import { getDocumentYaml } from "../utils/documentScan";
import { keyPathOf, yamlRegionHolds } from "../utils/yamlAnnotated";
import { logMessage } from "../utils/log";
import { getWorkspaceSchemaIndex } from "../utils/workspaceSchemaIndex";
import { findOwningProjectRoot } from "../utils/projectRootsRegistry";
import { isRelevantYaml } from "../utils/metadataFilesRegistry";
import { findOptionsScope, usesExtensionsKey, type OptionsScope } from "./optionsScope";

/**
 * Provides hover information for Quarto extension options
 * defined in extension schema files.
 */
export class YamlHoverProvider implements vscode.HoverProvider {
	constructor(private schemaCache: SchemaCache) {}

	async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | null> {
		try {
			if (!isRelevantYaml(document)) {
				return null;
			}

			const text = document.getText();
			const offset = document.offsetAt(position);

			if (!yamlRegionHolds(text, document.languageId, offset)) {
				return null;
			}

			// The parse says which half of the pair the cursor is on. The rule this
			// replaces compared the cursor against the first colon of the line, which
			// reads the colon inside a value such as `title: "a: b"` as the separator.
			const found = getDocumentYaml(document, text)?.pathAt(offset);
			if (found === undefined) {
				return null;
			}
			const keyPath = keyPathOf(found.path);
			const isOnValue = found.on === "value";
			if (keyPath.length === 0) {
				return null;
			}

			// Hover on the "extensions" key itself.
			if (!isOnValue && keyPath.length === 1 && keyPath[0] === "extensions") {
				return new vscode.Hover(new vscode.MarkdownString("Configure options for installed Quarto extensions."));
			}

			const projectDir = await findOwningProjectRoot(document.uri);
			if (!projectDir) {
				return null;
			}

			const { schemaMap, extMap } = await getWorkspaceSchemaIndex(projectDir, this.schemaCache);
			const installedExtensions = Array.from(new Set(extMap.values()));

			// Hover on an extension name under "extensions:".
			if (keyPath.length === 2 && keyPath[0] === "extensions" && !isOnValue) {
				const extName = keyPath[1];
				const ext = this.findExtension(installedExtensions, extName);
				if (ext) {
					return new vscode.Hover(this.buildExtensionHover(ext));
				}
			}

			if (schemaMap.size === 0) {
				return null;
			}

			const scope = findOptionsScope(keyPath, schemaMap);

			// Hover on the options key that a schema names.
			if (!isOnValue) {
				if (scope && !usesExtensionsKey(scope.schema) && scope.rest.length === 0) {
					const ext = this.findExtension(installedExtensions, scope.extensionName);
					if (ext) {
						return new vscode.Hover(this.buildExtensionHover(ext));
					}
				}
			}

			const descriptor = this.resolveDescriptor(keyPath, scope, schemaMap);
			if (!descriptor) {
				return null;
			}

			const leafKey = keyPath[keyPath.length - 1];
			const markdown = this.buildHoverContent(leafKey, descriptor, isOnValue);
			return new vscode.Hover(markdown);
		} catch (error) {
			logMessage(`YAML hover error: ${getErrorMessage(error)}.`, "warn");
			return null;
		}
	}

	private resolveDescriptor(
		keyPath: string[],
		scope: OptionsScope | undefined,
		schemaMap: Map<string, ExtensionSchema>,
	): FieldDescriptor | undefined {
		if (keyPath.length < 2) {
			return undefined;
		}

		const topKey = keyPath[0];

		if (scope) {
			if (!scope.schema.options || scope.rest.length === 0) {
				return undefined;
			}
			return this.walkDescriptor(scope.schema.options, scope.rest);
		}

		if (topKey === "format" && keyPath.length >= 3) {
			const formatName = keyPath[1];
			const formatFields = this.collectFormatFields(formatName, schemaMap);
			if (!formatFields) {
				return undefined;
			}
			return this.walkDescriptor(formatFields, keyPath.slice(2));
		}

		return undefined;
	}

	/**
	 * Find an installed extension by short name or full "owner/name" ID.
	 */
	private findExtension(extensions: InstalledExtension[], name: string): InstalledExtension | undefined {
		for (const ext of extensions) {
			if (ext.id.name === name || formatExtensionId(ext.id) === name) {
				return ext;
			}
		}
		return undefined;
	}

	/**
	 * Build a hover card for an extension name showing its manifest metadata.
	 */
	private buildExtensionHover(ext: InstalledExtension): vscode.MarkdownString {
		const md = new vscode.MarkdownString();

		const parts: string[] = [];

		const title = ext.manifest.title || ext.id.name;
		parts.push(`**${title}**`);

		const types = getExtensionTypes(ext.manifest);
		if (types.length > 0) {
			parts.push(`Provides: ${types.join(", ")}`);
		}

		const meta: string[] = [];
		if (ext.manifest.author) {
			meta.push(`**Author:** ${ext.manifest.author}`);
		}
		if (ext.manifest.version) {
			meta.push(`**Version:** ${ext.manifest.version}`);
		}
		if (meta.length > 0) {
			parts.push(meta.join("  \n"));
		}

		md.appendMarkdown(parts.join("\n\n"));
		return md;
	}

	private walkDescriptor(
		fields: Record<string, FieldDescriptor>,
		remainingPath: string[],
	): FieldDescriptor | undefined {
		if (remainingPath.length === 0) {
			return undefined;
		}

		const currentKey = remainingPath[0];
		const descriptor = this.findDescriptor(currentKey, fields);
		if (!descriptor) {
			return undefined;
		}

		if (remainingPath.length === 1) {
			return descriptor;
		}

		if (descriptor.properties) {
			return this.walkDescriptor(descriptor.properties, remainingPath.slice(1));
		}

		return undefined;
	}

	private findDescriptor(key: string, fields: Record<string, FieldDescriptor>): FieldDescriptor | undefined {
		if (fields[key]) {
			return fields[key];
		}

		for (const descriptor of Object.values(fields)) {
			if (descriptor.aliases?.includes(key)) {
				return descriptor;
			}
		}

		return undefined;
	}

	private collectFormatFields(
		formatName: string,
		schemaMap: Map<string, ExtensionSchema>,
	): Record<string, FieldDescriptor> | undefined {
		const merged: Record<string, FieldDescriptor> = {};
		let found = false;

		for (const schema of schemaMap.values()) {
			if (!schema.formats) {
				continue;
			}

			const formatFields = schema.formats[formatName];
			if (formatFields) {
				for (const [key, descriptor] of Object.entries(formatFields)) {
					if (!(key in merged)) {
						merged[key] = descriptor;
					}
				}
				found = true;
			}
		}

		return found ? merged : undefined;
	}

	private buildHoverContent(key: string, descriptor: FieldDescriptor, isOnValue: boolean): vscode.MarkdownString {
		const md = new vscode.MarkdownString();

		const parts: string[] = [];

		if (isOnValue && descriptor.enum) {
			parts.push(`**\`${key}\`** — allowed values: ${descriptor.enum.map((v) => `\`${String(v)}\``).join(", ")}`);
		} else {
			parts.push(`**\`${key}\`**`);
		}

		if (descriptor.description) {
			parts.push(descriptor.description);
		}

		const details: string[] = [];
		if (descriptor.type) {
			details.push(`**Type:** \`${formatType(descriptor.type)}\``);
		}
		if (descriptor.required) {
			details.push("**Required:** yes");
		}
		if (descriptor.default !== undefined) {
			details.push(`**Default:** \`${String(descriptor.default)}\``);
		}
		if (descriptor.enum && !isOnValue) {
			details.push(`**Allowed values:** ${descriptor.enum.map((v) => `\`${String(v)}\``).join(", ")}`);
		}
		if (descriptor.const !== undefined) {
			details.push(`**Const:** \`${JSON.stringify(descriptor.const)}\``);
		}
		if (
			descriptor.min !== undefined ||
			descriptor.max !== undefined ||
			descriptor.exclusiveMinimum !== undefined ||
			descriptor.exclusiveMaximum !== undefined
		) {
			const rangeParts = [
				descriptor.min !== undefined ? `min: ${descriptor.min}` : "",
				descriptor.exclusiveMinimum !== undefined ? `exclusiveMin: ${descriptor.exclusiveMinimum}` : "",
				descriptor.max !== undefined ? `max: ${descriptor.max}` : "",
				descriptor.exclusiveMaximum !== undefined ? `exclusiveMax: ${descriptor.exclusiveMaximum}` : "",
			]
				.filter(Boolean)
				.join(", ");
			details.push(`**Range:** ${rangeParts}`);
		}
		if (descriptor.minItems !== undefined || descriptor.maxItems !== undefined) {
			const itemsParts = [
				descriptor.minItems !== undefined ? `min: ${descriptor.minItems}` : "",
				descriptor.maxItems !== undefined ? `max: ${descriptor.maxItems}` : "",
			]
				.filter(Boolean)
				.join(", ");
			details.push(`**Items:** ${itemsParts}`);
		}
		if (descriptor.pattern) {
			details.push(`**Pattern:** \`${descriptor.pattern}\``);
		}
		if (descriptor.aliases && descriptor.aliases.length > 0) {
			details.push(`**Aliases:** ${descriptor.aliases.map((a) => `\`${a}\``).join(", ")}`);
		}

		if (details.length > 0) {
			parts.push(details.join("  \n"));
		}

		if (descriptor.deprecated) {
			parts.push(this.formatDeprecation(descriptor.deprecated));
		}

		md.appendMarkdown(parts.join("\n\n---\n\n"));
		return md;
	}

	private formatDeprecation(deprecated: boolean | string | DeprecatedSpec): string {
		if (typeof deprecated === "boolean") {
			return "**Deprecated**";
		}
		if (typeof deprecated === "string") {
			return `**Deprecated:** ${deprecated}`;
		}

		const segments: string[] = ["**Deprecated**"];
		if (deprecated.since) {
			segments[0] += ` (since ${deprecated.since})`;
		}
		if (deprecated.message) {
			segments.push(deprecated.message);
		} else if (deprecated.replaceWith) {
			segments.push(`Use \`${deprecated.replaceWith}\` instead.`);
		}
		return segments.join(": ");
	}
}
