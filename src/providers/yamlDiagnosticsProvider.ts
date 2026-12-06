import * as vscode from "vscode";
import { formatType, validateFieldValue, deprecationMessage, coerceFieldValue } from "@quarto-wizard/schema";
import type { SchemaCache, FieldDescriptor } from "@quarto-wizard/schema";
import { getErrorMessage, pluralise } from "@quarto-wizard/core";
import { getDocumentYaml } from "../utils/documentScan";
import type { AnnotatedYaml, YamlPathSegment } from "../utils/yamlAnnotated";
import type { TextRange } from "../utils/yamlPosition";
import { logMessage } from "../utils/log";
import { findFieldDescriptor, isRequiredPresent } from "../utils/fieldLookup";
import { KeyedDebounce, ValidationVersions } from "../utils/keyedDebounce";
import { getWorkspaceSchemaIndex, onDidInvalidateWorkspaceSchemaIndex } from "../utils/workspaceSchemaIndex";
import { findOwningProjectRoot } from "../utils/projectRootsRegistry";
import { isRelevantYaml } from "../utils/metadataFilesRegistry";
import { readYamlValueForType } from "../utils/quartoYamlScalar";
import { optionsKeysOf, usesExtensionsKey } from "./optionsScope";

/**
 * Validate a single value against a field descriptor, returning error messages.
 * Used for array item validation where each item is checked independently.
 * The messages name no key, so the caller adds the prefix.
 *
 * Exported for its own tests, as the provider needs a workspace to run.
 */
export function validateSingleValue(key: string, rawValue: unknown, descriptor: FieldDescriptor): string[] {
	const errors: string[] = [];
	const value = coerceFieldValue(readYamlValueForType(rawValue, descriptor.type), descriptor.type);

	if (value === null || value === undefined) {
		return errors;
	}

	// Type check.
	if (descriptor.type) {
		const knownTypes = new Set(["string", "number", "boolean", "array", "object", "integer"]);
		const types = Array.isArray(descriptor.type) ? descriptor.type : [descriptor.type];
		const relevantTypes = types.filter((t) => knownTypes.has(t));
		if (relevantTypes.length > 0) {
			const matchesAny = relevantTypes.some((t) => {
				switch (t) {
					case "string":
						return typeof value === "string";
					case "number":
						return typeof value === "number";
					case "integer":
						return typeof value === "number" && Number.isInteger(value);
					case "boolean":
						return typeof value === "boolean";
					case "array":
						return Array.isArray(value);
					case "object":
						return typeof value === "object" && !Array.isArray(value);
					default:
						return false;
				}
			});
			if (!matchesAny) {
				errors.push(
					`expected type "${formatType(descriptor.type)}", got ${Array.isArray(value) ? "array" : typeof value}.`,
				);
				return errors;
			}
		}
	}

	// Const check.
	if (descriptor.const !== undefined && value !== descriptor.const) {
		errors.push(`value must be ${JSON.stringify(descriptor.const)}.`);
	}

	// Enum, numeric range, pattern and string length checks. A deprecation
	// is about the key, so the caller reports it there.
	for (const finding of validateFieldValue(key, value, descriptor)) {
		if (finding.code !== "schema-deprecated") {
			errors.push(finding.message);
		}
	}

	return errors;
}

/**
 * Where a diagnostic goes, read from the annotated parse.
 *
 * A finding about a key points at the key, and a finding about a value points at
 * the value. The line walk this replaces pointed at the whole line for both, and
 * could not point at either inside a flow style mapping.
 *
 * Exported for its own tests. Choosing where a diagnostic goes is what changed
 * for the user here, and it is not reachable through the provider without a
 * workspace, a project root and an installed extension schema.
 */
export class DiagnosticRanges {
	constructor(
		private readonly document: vscode.TextDocument,
		private readonly annotated: AnnotatedYaml,
	) {}

	/**
	 * Both halves of an option, read in one walk of the tree.
	 *
	 * A key written with no value has nowhere else to point, so the value falls
	 * back to the key, and a value written with no key of its own, which is an
	 * entry of a sequence, does the reverse.
	 *
	 * @param path - The path of the option.
	 */
	at(path: readonly YamlPathSegment[]): { key?: vscode.Range; value?: vscode.Range } {
		const node = this.annotated.nodeAt(path);
		return { key: this.toRange(node?.keyRange ?? node?.range), value: this.toRange(node?.range ?? node?.keyRange) };
	}

	/**
	 * The range of the key at a path.
	 *
	 * @param path - The path of the option.
	 */
	key(path: readonly YamlPathSegment[]): vscode.Range | undefined {
		return this.at(path).key;
	}

	/**
	 * The range of the value at a path.
	 *
	 * @param path - The path of the option.
	 */
	value(path: readonly YamlPathSegment[]): vscode.Range | undefined {
		return this.at(path).value;
	}

	private toRange(range: TextRange | undefined): vscode.Range | undefined {
		return range === undefined
			? undefined
			: new vscode.Range(this.document.positionAt(range.start), this.document.positionAt(range.end));
	}
}

/**
 * Provides diagnostics for Quarto YAML configuration files
 * by validating values against extension schema definitions.
 */
export class YamlDiagnosticsProvider implements vscode.Disposable {
	private diagnosticCollection: vscode.DiagnosticCollection;
	private disposables: vscode.Disposable[] = [];
	private readonly debouncedValidate: KeyedDebounce<vscode.TextDocument>;
	private readonly versions = new ValidationVersions();

	constructor(private schemaCache: SchemaCache) {
		this.diagnosticCollection = vscode.languages.createDiagnosticCollection("quarto-schema");

		this.debouncedValidate = new KeyedDebounce((document: vscode.TextDocument) => {
			this.validateDocument(document);
		}, 500);

		// Validate on save.
		this.disposables.push(
			vscode.workspace.onDidSaveTextDocument((document) => {
				if (this.isRelevantDocument(document)) {
					this.validateDocument(document);
				}
			}),
		);

		// Validate when a document opens.
		this.disposables.push(
			vscode.workspace.onDidOpenTextDocument((document) => {
				if (this.isRelevantDocument(document)) {
					this.validateDocument(document);
				}
			}),
		);

		// Validate on change (debounced).
		this.disposables.push(
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (this.isRelevantDocument(event.document)) {
					this.debouncedValidate.call(event.document.uri.toString(), event.document);
				}
			}),
		);

		// Clear diagnostics when a document is closed.
		this.disposables.push(
			vscode.workspace.onDidCloseTextDocument((document) => {
				this.debouncedValidate.forget(document.uri.toString());
				this.versions.forget(document.uri.toString());
				this.diagnosticCollection.delete(document.uri);
			}),
		);

		// Re-validate open documents when the schemas of a project may have changed.
		this.disposables.push(onDidInvalidateWorkspaceSchemaIndex(() => this.scheduleOpenDocuments()));

		// Validate all open relevant documents on activation.
		for (const document of vscode.workspace.textDocuments) {
			if (this.isRelevantDocument(document)) {
				this.validateDocument(document);
			}
		}
	}

	dispose(): void {
		this.debouncedValidate.cancel();
		this.versions.clear();
		this.diagnosticCollection.dispose();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}

	/**
	 * Force revalidation of all open documents.
	 * Useful after schema cache invalidation.
	 */
	revalidateAll(): void {
		for (const document of vscode.workspace.textDocuments) {
			if (this.isRelevantDocument(document)) {
				this.validateDocument(document);
			}
		}
	}

	/**
	 * Validate every open relevant document after the debounce delay, so the
	 * schema changes of one save, which several watchers report, cost one pass.
	 */
	private scheduleOpenDocuments(): void {
		for (const document of vscode.workspace.textDocuments) {
			if (this.isRelevantDocument(document)) {
				this.debouncedValidate.call(document.uri.toString(), document);
			}
		}
	}

	private isRelevantDocument(document: vscode.TextDocument): boolean {
		return isRelevantYaml(document);
	}

	async validateDocument(document: vscode.TextDocument): Promise<void> {
		if (document.isClosed) {
			return;
		}

		const key = document.uri.toString();
		const version = this.versions.begin(key);
		const projectDir = await findOwningProjectRoot(document.uri);
		if (!projectDir) {
			this.setDiagnostics(document, []);
			return;
		}

		const annotated = getDocumentYaml(document, document.getText());
		// A document with no YAML, one that does not parse, and one whose keys are
		// duplicated all report nothing. A syntax error belongs to whichever
		// extension owns the language, not here.
		if (!annotated || !annotated.value || typeof annotated.value !== "object") {
			this.setDiagnostics(document, []);
			return;
		}
		const parsed = annotated.value as Record<string, unknown>;

		let schemaMap;
		try {
			({ schemaMap } = await getWorkspaceSchemaIndex(projectDir, this.schemaCache));
		} catch (error) {
			logMessage(`Failed to discover extensions for diagnostics: ${getErrorMessage(error)}.`, "warn");
			return;
		}

		// A newer validation was started while we awaited; discard this result.
		if (!this.versions.isLatest(key, version)) {
			return;
		}

		if (schemaMap.size === 0) {
			this.setDiagnostics(document, []);
			return;
		}

		const diagnostics: vscode.Diagnostic[] = [];
		const where = new DiagnosticRanges(document, annotated);

		// Validate extension options under "extensions:".
		const extensionsBlock = parsed["extensions"];
		if (extensionsBlock && typeof extensionsBlock === "object" && !Array.isArray(extensionsBlock)) {
			for (const [extName, extConfig] of Object.entries(extensionsBlock as Record<string, unknown>)) {
				const schema = schemaMap.get(extName);
				if (!schema || !schema.options || !usesExtensionsKey(schema)) {
					continue;
				}

				if (extConfig && typeof extConfig === "object" && !Array.isArray(extConfig)) {
					this.validateFields(
						extConfig as Record<string, unknown>,
						schema.options,
						["extensions", extName],
						where,
						diagnostics,
					);
				}
			}
		} else if (Array.isArray(extensionsBlock)) {
			const range = where.key(["extensions"]);
			if (range) {
				diagnostics.push(
					new vscode.Diagnostic(
						range,
						'The "extensions" block should be an object, not an array.',
						vscode.DiagnosticSeverity.Warning,
					),
				);
			}
		}

		// Validate the options of the schemas that name an options key.
		const optionsKeys = optionsKeysOf(schemaMap);
		for (const [key, { schema }] of optionsKeys) {
			this.validateOptionsBlock(parsed, [], key, schema.options, where, diagnostics);
		}

		// Validate format-specific options under "format:".
		const formatBlock = parsed["format"];
		if (formatBlock && typeof formatBlock === "object" && !Array.isArray(formatBlock)) {
			for (const [formatName, formatConfig] of Object.entries(formatBlock as Record<string, unknown>)) {
				if (!formatConfig || typeof formatConfig !== "object" || Array.isArray(formatConfig)) {
					continue;
				}

				for (const [key, { schema }] of optionsKeys) {
					this.validateOptionsBlock(
						formatConfig as Record<string, unknown>,
						["format", formatName],
						key,
						schema.options,
						where,
						diagnostics,
						false,
					);
				}

				// Collect format fields from all schemas that define this format.
				const formatFields: Record<string, FieldDescriptor> = {};
				for (const schema of schemaMap.values()) {
					if (schema.formats && schema.formats[formatName]) {
						for (const [key, descriptor] of Object.entries(schema.formats[formatName])) {
							if (!(key in formatFields)) {
								formatFields[key] = descriptor;
							}
						}
					}
				}

				if (Object.keys(formatFields).length > 0) {
					// The blocks of the options keys are checked above, not as format options.
					this.validateFields(
						formatConfig as Record<string, unknown>,
						formatFields,
						["format", formatName],
						where,
						diagnostics,
						new Set(optionsKeys.keys()),
					);
				}
			}
		}

		this.setDiagnostics(document, diagnostics);
	}

	/**
	 * Validate the block that an options key holds, in the mapping `parent`.
	 * A block that overrides another, such as the one under `format.<name>`, is
	 * merged over it by Quarto, so it skips the check for required options.
	 */
	private validateOptionsBlock(
		parent: Record<string, unknown>,
		parentPath: string[],
		key: string,
		options: Record<string, FieldDescriptor> | undefined,
		where: DiagnosticRanges,
		diagnostics: vscode.Diagnostic[],
		checkRequired = true,
	): void {
		const block = parent[key];
		// An empty block is YAML null, which holds no options.
		if (block === undefined || block === null || !options) {
			return;
		}

		const path = [...parentPath, key];
		if (typeof block === "object" && !Array.isArray(block)) {
			this.validateFields(
				block as Record<string, unknown>,
				options,
				path,
				where,
				diagnostics,
				undefined,
				checkRequired,
			);
			return;
		}

		const range = where.key(path);
		if (range) {
			diagnostics.push(
				new vscode.Diagnostic(range, `The "${key}" block should be an object.`, vscode.DiagnosticSeverity.Warning),
			);
		}
	}

	private setDiagnostics(document: vscode.TextDocument, diagnostics: vscode.Diagnostic[]): void {
		if (document.isClosed) {
			this.diagnosticCollection.delete(document.uri);
			return;
		}
		this.diagnosticCollection.set(document.uri, diagnostics);
	}

	private validateFields(
		values: Record<string, unknown>,
		fields: Record<string, FieldDescriptor>,
		parentPath: string[],
		where: DiagnosticRanges,
		diagnostics: vscode.Diagnostic[],
		skipKeys?: ReadonlySet<string>,
		checkRequired = true,
	): void {
		// Check for required fields that are missing.
		for (const [key, descriptor] of Object.entries(checkRequired ? fields : {})) {
			if (descriptor.required && !isRequiredPresent(key, descriptor, values, fields)) {
				// The option is not written, so the parent that should hold it is the
				// only place to point at.
				const parentRange = where.key(parentPath);
				if (parentRange) {
					diagnostics.push(
						new vscode.Diagnostic(parentRange, `Required option "${key}" is missing.`, vscode.DiagnosticSeverity.Error),
					);
				}
			}
		}

		// Validate each provided value.
		for (const [key, value] of Object.entries(values)) {
			if (skipKeys?.has(key)) {
				continue;
			}
			const currentPath = [...parentPath, key];
			const descriptor = findFieldDescriptor(fields, key);

			// A finding about the key points at the key, and one about the value
			// points at the value. Both come from one walk of the tree.
			const { key: keyRange, value: range } = where.at(currentPath);

			if (!descriptor) {
				// Unknown option.
				if (keyRange) {
					diagnostics.push(
						new vscode.Diagnostic(keyRange, `Unknown option "${key}".`, vscode.DiagnosticSeverity.Information),
					);
				}
				continue;
			}

			if (!keyRange || !range) {
				continue;
			}

			// Deprecated check.
			if (descriptor.deprecated) {
				diagnostics.push(
					new vscode.Diagnostic(
						keyRange,
						`Option ${deprecationMessage(key, descriptor.deprecated)}`,
						vscode.DiagnosticSeverity.Warning,
					),
				);
			}

			// Type check.
			const typeFinding = YamlDiagnosticsProvider.typeFinding(key, value, descriptor);
			if (typeFinding) {
				diagnostics.push(new vscode.Diagnostic(range, typeFinding, vscode.DiagnosticSeverity.Error));
				continue;
			}

			// Value constraint checks (const, enum, numeric range, pattern, string length).
			if (value !== null && value !== undefined) {
				for (const msg of validateSingleValue(key, value, descriptor)) {
					diagnostics.push(new vscode.Diagnostic(range, `Option "${key}": ${msg}`, vscode.DiagnosticSeverity.Error));
				}
			}

			// Array length checks and item validation.
			if (Array.isArray(value)) {
				if (descriptor.minItems !== undefined && value.length < descriptor.minItems) {
					diagnostics.push(
						new vscode.Diagnostic(
							range,
							`Option "${key}": array has ${pluralise(value.length, "item")}, minimum is ${descriptor.minItems}.`,
							vscode.DiagnosticSeverity.Error,
						),
					);
				}
				if (descriptor.maxItems !== undefined && value.length > descriptor.maxItems) {
					diagnostics.push(
						new vscode.Diagnostic(
							range,
							`Option "${key}": array has ${pluralise(value.length, "item")}, maximum is ${descriptor.maxItems}.`,
							vscode.DiagnosticSeverity.Error,
						),
					);
				}
				if (descriptor.items) {
					for (let i = 0; i < value.length; i++) {
						const itemErrors = validateSingleValue(key, value[i], descriptor.items);
						if (itemErrors.length === 0) {
							continue;
						}
						// The entry itself is written, so a finding about it points there
						// rather than at the whole sequence.
						const itemRange = where.value([...currentPath, i]) ?? range;
						for (const msg of itemErrors) {
							diagnostics.push(
								new vscode.Diagnostic(itemRange, `Item ${i + 1} of "${key}": ${msg}`, vscode.DiagnosticSeverity.Error),
							);
						}
					}
				}
			}

			// Recurse into nested objects.
			if (descriptor.properties && value && typeof value === "object" && !Array.isArray(value)) {
				this.validateFields(
					value as Record<string, unknown>,
					descriptor.properties,
					currentPath,
					where,
					diagnostics,
					undefined,
					checkRequired,
				);
			}
		}
	}

	private static readonly KNOWN_TYPES = new Set(["string", "number", "boolean", "array", "object", "integer"]);

	/**
	 * The type finding for a value written under a key, read as Quarto reads it.
	 *
	 * Exported through the class for its own tests, as the provider needs a workspace to run.
	 *
	 * @param key - The option name.
	 * @param rawValue - The value as the extension parsed it.
	 * @param descriptor - The field descriptor of the option.
	 */
	static typeFinding(key: string, rawValue: unknown, descriptor: FieldDescriptor): string | undefined {
		const value = coerceFieldValue(readYamlValueForType(rawValue, descriptor.type), descriptor.type);
		if (!descriptor.type || value === null || value === undefined) {
			return undefined;
		}
		const typeError = YamlDiagnosticsProvider.checkType(value, descriptor.type);
		if (!typeError) {
			return undefined;
		}
		const valueStr = typeof value === "string" ? `"${value}"` : String(value);
		return `Option "${key}": expected type "${formatType(descriptor.type)}", got ${typeError} ${valueStr}.`;
	}

	private static checkType(value: unknown, expectedType: string | string[]): string | undefined {
		if (Array.isArray(expectedType)) {
			const knownTypes = expectedType.filter((t) => YamlDiagnosticsProvider.KNOWN_TYPES.has(t));
			if (knownTypes.length === 0) {
				return undefined;
			}
			for (const t of knownTypes) {
				if (YamlDiagnosticsProvider.checkType(value, t) === undefined) {
					return undefined;
				}
			}
			return Array.isArray(value) ? "array" : typeof value;
		}

		if (!YamlDiagnosticsProvider.KNOWN_TYPES.has(expectedType)) {
			return undefined;
		}

		switch (expectedType) {
			case "string":
				if (typeof value !== "string") {
					return typeof value;
				}
				break;
			case "number":
				if (typeof value !== "number") {
					return typeof value;
				}
				break;
			case "integer":
				if (typeof value !== "number") {
					return Array.isArray(value) ? "array" : typeof value;
				}
				if (!Number.isInteger(value)) {
					return "non-integer number";
				}
				break;
			case "boolean":
				if (typeof value !== "boolean") {
					return typeof value;
				}
				break;
			case "array":
				if (!Array.isArray(value)) {
					return typeof value;
				}
				break;
			case "object":
				if (!value || typeof value !== "object" || Array.isArray(value)) {
					return Array.isArray(value) ? "array" : typeof value;
				}
				break;
		}
		return undefined;
	}
}
