/**
 * @title Template Use Module
 * @description Use extension operation for installing and copying template files.
 *
 * Combines installation with template file copying for starter templates.
 *
 * @module operations
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { glob } from "glob";
import { minimatch } from "minimatch";
import { OPERATING_SYSTEM_FILES } from "../constants.js";
import type { AuthConfig } from "../types/auth.js";
import { formatExtensionId, type ExtensionId } from "../types/extension.js";
import type { InstallTrack, SourceType } from "../types/manifest.js";
import { ExtensionError, throwIfCancelled } from "../errors.js";
import { isInside, pathExists } from "../filesystem/walk.js";
import {
	install,
	installPlannedExtension,
	planExtensionInstalls,
	parseInstallSource,
	applySourceOwner,
	archiveNaming,
	selectExtensionsFromSource,
	confirmQuartoRequirements,
	type InstallSource,
	type InstallResult,
	type ExtensionSelectionCallback,
	type ConfirmLocalEditsCallback,
	type ValidateQuartoVersionCallback,
} from "./install.js";
import { cleanupExtraction, readArchiveExtensions, type DiscoveredExtension } from "../archive/extract.js";
import { getExtensionInstallPath } from "../filesystem/discovery.js";
import { assertNotInInstalledExtension } from "../filesystem/projects.js";
import { quartoIgnoreGlobs, readQuartoIgnore } from "../filesystem/quartoignore.js";

/**
 * Options for globbing files.
 */
interface GlobFilesOptions {
	/** Include hidden files (dot files). */
	includeHidden?: boolean;
	/** Patterns to ignore. */
	ignore?: string[];
}

/**
 * Glob all files in a directory with sensible defaults.
 *
 * @param cwd - Directory to search in
 * @param options - Glob options
 * @returns Array of file paths relative to cwd
 */
async function globFiles(cwd: string, options: GlobFilesOptions = {}): Promise<string[]> {
	const { includeHidden = false, ignore = [] } = options;
	return glob("**/*", {
		cwd,
		nodir: true,
		dot: includeHidden,
		ignore,
		posix: true, // Ensure consistent forward slashes on all platforms
	});
}

/**
 * Default patterns to exclude when copying templates.
 * These files are typically repository metadata and should not be copied to the project.
 */
const DEFAULT_EXCLUDE_PATTERNS = [
	// Extension directory (already installed separately)
	"_extensions/**",

	// Git files
	".git/**",
	".github/**",
	".gitignore",
	".gitattributes",

	// Quarto files
	".quartoignore",

	// Documentation (repository-specific)
	"README.md",
	"README.qmd",
	"LICENSE",
	"LICENSE.md",
	"CHANGELOG.md",
	"CONTRIBUTING.md",
	"CODE_OF_CONDUCT.md",
	"CITATION.cff",

	// Node.js
	"node_modules/**",
	"package-lock.json",
	"yarn.lock",
	"pnpm-lock.yaml",

	// Python
	"__pycache__/**",
	"*.pyc",
	"venv/**",
	".venv/**",

	// R
	".Rproj.user/**",
	"renv/**",

	// Build artifacts
	"dist/**",
	"build/**",
	"_site/**",
	"docs/**",

	// Test/coverage
	"coverage/**",
	".nyc_output/**",

	...OPERATING_SYSTEM_FILES,

	// Temporary/backup files
	"*.log",
	"*.bak",
	"*.tmp",
	"*.swp",
	"*.swo",
	"*~",

	// IDE files
	".vscode/**",

	// LLM
	".claude/**",
];

/**
 * Patterns the file-selection UI starts with unticked.
 *
 * `_extensions/**` is dropped from the defaults because the extension itself is installed
 * separately and its files are offered on purpose. On top of the defaults, the repository's
 * own `.quartoignore` declares what a project created from this template should not receive,
 * so those paths start unselected too. They stay selectable: the ignore file states an
 * intent, not a prohibition.
 *
 * @param sourceRoot - Root of the extracted template source
 * @returns Glob patterns to leave unselected
 */
function defaultUnselectedPatterns(sourceRoot: string): string[] {
	return [
		...DEFAULT_EXCLUDE_PATTERNS.filter((pattern) => pattern !== "_extensions/**"),
		...quartoIgnoreGlobs(readQuartoIgnore(sourceRoot)),
	];
}

/**
 * Callback for confirming file overwrites (per-file).
 */
export type OverwriteCallback = (file: string) => Promise<boolean>;

/**
 * Result of batch overwrite confirmation.
 * - 'all': Overwrite all files.
 * - 'none': Skip all files.
 * - string[]: List of specific files to overwrite.
 */
export type OverwriteBatchResult = "all" | "none" | string[];

/**
 * Callback for confirming file overwrites in batch.
 * Receives all conflicting files upfront and returns which ones to overwrite.
 */
export type OverwriteBatchCallback = (files: string[]) => Promise<OverwriteBatchResult>;

/**
 * Result of file selection callback.
 */
export interface FileSelectionResult {
	/** Files selected for copying. */
	selectedFiles: string[];
	/** Whether to overwrite existing files without prompting. */
	overwriteExisting: boolean;
}

/**
 * Callback for interactive file selection.
 * Receives all available template files and which ones already exist.
 * Returns which files to copy and whether to overwrite existing.
 */
export type FileSelectionCallback = (
	availableFiles: string[],
	existingFiles: string[],
	defaultExcludePatterns: string[],
) => Promise<FileSelectionResult | null>;

/**
 * Callback for selecting target subdirectory.
 * Returns:
 *   - undefined: user cancelled (stop operation)
 *   - null: user selected project root
 *   - string: user entered a subdirectory path
 */
export type SelectTargetSubdirCallback = () => Promise<string | null | undefined>;

/**
 * Options for "use extension" operation.
 */
export interface UseOptions {
	/** Project directory. */
	projectDir: string;
	/**
	 * AbortSignal for cancellation.
	 * An aborted signal rejects with a `CancellationError`.
	 * It cancels the downloads, and it is checked before each extension install and before each template file is written.
	 */
	signal?: AbortSignal;
	/** Authentication configuration. */
	auth?: AuthConfig;
	/** Skip template copying. */
	noTemplate?: boolean;
	/** File patterns to include (overrides defaults). */
	include?: string[];
	/** Additional patterns to exclude. */
	exclude?: string[];
	/** Callback to confirm overwrites (per-file). Takes precedence if confirmOverwriteBatch is not provided. */
	confirmOverwrite?: OverwriteCallback;
	/** Callback to confirm overwrites in batch. Receives all conflicting files upfront. Takes precedence over confirmOverwrite. */
	confirmOverwriteBatch?: OverwriteBatchCallback;
	/** Callback for interactive file selection. Takes precedence over include/exclude/confirmOverwrite. */
	selectFiles?: FileSelectionCallback;
	/**
	 * Show file selection before installing extension (default: false).
	 * When true, the extension is only installed if the user confirms file selection.
	 * When false, the extension is installed immediately and then files are selected.
	 */
	selectFilesFirst?: boolean;
	/** Progress callback. */
	onProgress?: (info: { phase: string; message: string; file?: string }) => void;
	/** Dry run mode - resolve and validate without copying files. */
	dryRun?: boolean;
	/**
	 * Replace an installed extension even when it has local changes or is at the same version.
	 * Cannot be combined with `dryRun`.
	 */
	force?: boolean;
	/**
	 * Ask before installed extensions with local changes are replaced, instead of refusing them.
	 * It is called once, with every edited extension of the selection.
	 * Without it, `use` throws `LocalEditsError`. `force` skips the question.
	 * A refusal throws `CancellationError`, and nothing is written.
	 */
	confirmLocalEdits?: ConfirmLocalEditsCallback;
	/**
	 * Asked before anything is written, once for each extension to install whose manifest has `quarto-required`.
	 * A refusal cancels the operation, and nothing is written.
	 * Without it, the requirements are not checked.
	 */
	validateQuartoVersion?: ValidateQuartoVersionCallback;
	/**
	 * Callback for selecting extensions when source contains multiple.
	 * If not provided and source contains multiple extensions, the first one is installed.
	 */
	selectExtension?: ExtensionSelectionCallback;
	/**
	 * Callback to confirm overwriting existing extensions.
	 * Called with extensions that already exist in the project.
	 * Returns the extensions to overwrite, or null to cancel.
	 */
	confirmExtensionOverwrite?: (extensions: DiscoveredExtension[]) => Promise<DiscoveredExtension[] | null>;
	/**
	 * Subdirectory within projectDir where template files should be copied.
	 * If selectTargetSubdir callback is provided and selectFilesFirst is true,
	 * the callback takes precedence.
	 */
	targetSubdir?: string;
	/**
	 * Callback for interactive target subdirectory selection.
	 * Called before file selection in two-phase flow.
	 * Returns subdirectory path, or null/empty string for project root.
	 */
	selectTargetSubdir?: SelectTargetSubdirCallback;
	/**
	 * Source type of the install.
	 * Use "registry" when installing via the extension registry.
	 */
	sourceType?: SourceType;
	/** What updates of a GitHub install without a ref follow, as `InstallOptions.track`. */
	track?: InstallTrack;
}

/**
 * Result of "use extension" operation.
 */
export interface UseResult {
	/** Installation result. */
	install: InstallResult;
	/** Template files copied. */
	templateFiles: string[];
	/** Files skipped due to existing. */
	skippedFiles: string[];
	/** Whether this was a dry run (no files were actually copied). */
	dryRun?: boolean;
	/** Template files that would be copied (only set in dry run mode). */
	wouldCopy?: string[];
	/** Files that would conflict with existing files (only set in dry run mode). */
	wouldConflict?: string[];
	/** Whether the user cancelled the file selection (only set when selectFilesFirst is true). */
	cancelled?: boolean;
}

/**
 * The folder that receives the template files.
 *
 * @param projectDir - Project folder
 * @param targetSubdir - Subfolder of the project, or nothing for the project folder
 * @returns The absolute folder
 * @throws ExtensionError when the subfolder is an absolute path or leaves the project,
 *   or when the folder is inside an installed extension
 */
function resolveTargetDir(projectDir: string, targetSubdir: string | undefined): string {
	const targetDir = targetSubdir ? resolveSubdir(projectDir, targetSubdir) : projectDir;
	assertNotInInstalledExtension(targetDir);
	return targetDir;
}

/** The absolute folder of a subfolder of the project, refused when it is absolute or leaves the project. */
function resolveSubdir(projectDir: string, targetSubdir: string): string {
	if (path.isAbsolute(targetSubdir) || path.win32.isAbsolute(targetSubdir)) {
		throw new ExtensionError(`The target folder ${targetSubdir} must be a relative subfolder of the project.`, {
			code: "INVALID_TARGET_FOLDER",
			suggestion: "Give a folder below the project folder, for example drafts or docs/templates",
		});
	}
	const resolved = path.resolve(projectDir, targetSubdir);
	if (!isInside(projectDir, resolved)) {
		throw new ExtensionError(`The target folder ${targetSubdir} is not inside the project.`, {
			code: "INVALID_TARGET_FOLDER",
			suggestion: "Give a folder below the project folder, for example drafts or docs/templates",
		});
	}
	return resolved;
}

/**
 * Refuse a target folder inside an extension that this command installs.
 *
 * `resolveTargetDir` runs before the install, when these extensions are not there yet.
 *
 * @throws ExtensionError with the code `INSIDE_INSTALLED_EXTENSION`
 */
function assertTargetOutsideInstalls(targetDir: string, projectDir: string, ids: ExtensionId[]): void {
	for (const id of ids) {
		if (isInside(getExtensionInstallPath(projectDir, id), targetDir)) {
			throw new ExtensionError(
				`${targetDir} is inside ${formatExtensionId(id)}, which this command installs, and the next update of that extension replaces its files. Choose a folder outside that extension.`,
				{ code: "INSIDE_INSTALLED_EXTENSION" },
			);
		}
	}
}

/**
 * Two-phase use: show file selection before installing.
 *
 * New flow:
 * 1. Download/extract source (dry-run without extension selection).
 * 2. Show file selection dialog.
 * 3. Show extension selection dialog.
 * 4. Show overwrite prompts (for extensions that already exist).
 * 5. Install selected extensions and copy selected files.
 *
 * @param source - Extension source
 * @param options - Use options (must include selectFiles callback)
 * @returns Use result with cancelled flag if user cancelled
 */
async function twoPhaseUse(source: InstallSource, options: UseOptions): Promise<UseResult> {
	const {
		projectDir,
		auth,
		selectFiles,
		selectExtension,
		confirmExtensionOverwrite,
		onProgress,
		targetSubdir: staticTargetSubdir,
		selectTargetSubdir,
		signal,
	} = options;

	resolveTargetDir(projectDir, staticTargetSubdir);
	if (!selectFiles) {
		throw new ExtensionError("selectFiles callback is required for twoPhaseUse");
	}

	throwIfCancelled(signal);

	let dryRunResult: InstallResult | null = null;

	try {
		// STEP 1: Download/extract source (dry-run WITHOUT extension selection)
		onProgress?.({ phase: "preparing", message: "Preparing template preview..." });

		dryRunResult = await install(source, {
			projectDir,
			auth,
			keepSourceDir: true,
			dryRun: true,
			signal,
			sourceType: options.sourceType,
			track: options.track,
			// Do NOT pass selectExtension here - we'll handle it after file selection
			onProgress: (p) => {
				onProgress?.({ phase: p.phase, message: p.message });
			},
		});

		if (!dryRunResult.success || !dryRunResult.sourceRoot || !dryRunResult.recordData) {
			throw new ExtensionError("Failed to prepare template preview");
		}

		const sourceRoot = dryRunResult.sourceRoot;
		// The extensions are installed from the extracted copy, so they take the record of the source.
		const recordData = dryRunResult.recordData;

		// STEP 1.5: Target subdirectory selection (before file selection)
		let effectiveTargetSubdir: string | undefined;
		if (selectTargetSubdir) {
			onProgress?.({ phase: "selecting", message: "Awaiting target directory selection..." });
			const selectedSubdir = await selectTargetSubdir();
			// undefined means user cancelled (pressed Escape) - stop the operation.
			// Cleanup is handled by the finally block.
			if (selectedSubdir === undefined) {
				return {
					install: {
						success: false,
						extension: dryRunResult.extension,
						filesCreated: [],
						source: recordData.source,
					},
					templateFiles: [],
					skippedFiles: [],
					cancelled: true,
				};
			}
			// null means project root, string means subdirectory
			effectiveTargetSubdir = selectedSubdir || undefined;
		} else {
			effectiveTargetSubdir = staticTargetSubdir;
		}

		// Compute effective target directory for existing file checks
		const effectiveTargetDir = resolveTargetDir(projectDir, effectiveTargetSubdir);

		// STEP 2: File selection
		// Get all available files from extracted source
		const allFiles = await globFiles(sourceRoot, {
			includeHidden: true,
			ignore: ["_extensions/**"],
		});

		// Find which files already exist in the target directory
		const existingFiles: string[] = [];
		for (const file of allFiles) {
			const targetPath = path.join(effectiveTargetDir, file);
			if (await pathExists(targetPath)) {
				existingFiles.push(file);
			}
		}

		onProgress?.({ phase: "selecting", message: "Awaiting file selection..." });

		const selectionResult = await selectFiles(allFiles, existingFiles, defaultUnselectedPatterns(sourceRoot));

		if (!selectionResult) {
			// User cancelled file selection. Cleanup is handled by the finally block.
			return {
				install: {
					success: false,
					extension: dryRunResult.extension,
					filesCreated: [],
					source: recordData.source,
				},
				templateFiles: [],
				skippedFiles: allFiles,
				cancelled: true,
			};
		}

		// STEP 3: Extension selection
		// Find all extensions in the extracted source
		// `sourceRoot` is already the repository root or the subdirectory the source names.
		const fromArchive = dryRunResult.temporaryDir !== undefined && !(source.type === "github" && source.subdirectory);
		const { extensions: allExtensions } = await readArchiveExtensions(sourceRoot, {
			stripWrapper: false,
			...(fromArchive && { archive: archiveNaming(source) }),
		});

		if (allExtensions.length === 0) {
			throw new ExtensionError("No extensions found in source", {
				suggestion: "Ensure the source contains a valid Quarto extension with _extension.yml",
			});
		}

		applySourceOwner(allExtensions, source);

		onProgress?.({ phase: "selecting", message: "Awaiting extension selection..." });
		const selectedExtensions = await selectExtensionsFromSource(allExtensions, selectExtension);
		if (!selectedExtensions) {
			// User cancelled extension selection. Cleanup is handled by the finally block.
			return {
				install: {
					success: false,
					extension: dryRunResult.extension,
					filesCreated: [],
					source: recordData.source,
				},
				templateFiles: [],
				skippedFiles: allFiles,
				cancelled: true,
			};
		}

		// STEP 4: Check for existing extensions and prompt for overwrite
		const existingExtensions: DiscoveredExtension[] = [];
		for (const ext of selectedExtensions) {
			const targetDir = getExtensionInstallPath(projectDir, ext.id);
			if (await pathExists(targetDir)) {
				existingExtensions.push(ext);
			}
		}

		let extensionsToInstall = selectedExtensions;
		if (existingExtensions.length > 0 && confirmExtensionOverwrite) {
			onProgress?.({ phase: "confirming", message: "Awaiting overwrite confirmation..." });
			const confirmed = await confirmExtensionOverwrite(existingExtensions);
			if (confirmed === null) {
				// User cancelled overwrite confirmation. Cleanup is handled by the finally block.
				return {
					install: {
						success: false,
						extension: dryRunResult.extension,
						filesCreated: [],
						source: recordData.source,
					},
					templateFiles: [],
					skippedFiles: allFiles,
					cancelled: true,
				};
			}
			// Filter to only install: non-existing + confirmed overwrites
			const confirmedIds = new Set(confirmed.map((e) => `${e.id.owner}/${e.id.name}`));
			extensionsToInstall = selectedExtensions.filter((ext) => {
				const extId = `${ext.id.owner}/${ext.id.name}`;
				const exists = existingExtensions.some((e) => `${e.id.owner}/${e.id.name}` === extId);
				return !exists || confirmedIds.has(extId);
			});
		}

		if (selectionResult.selectedFiles.length > 0) {
			assertTargetOutsideInstalls(
				effectiveTargetDir,
				projectDir,
				extensionsToInstall.map((ext) => ext.id),
			);
		}

		// STEP 5: Install selected extensions and copy files
		// Install each extension directly from its discovered ID to preserve owner info
		let primaryInstallResult: InstallResult | null = null;
		const allFilesCreated: string[] = [];

		if (extensionsToInstall.length > 0) {
			onProgress?.({ phase: "installing", message: "Installing extension(s)..." });

			// Every extension is checked before the first is written, so a refusal writes nothing.
			const plans = await planExtensionInstalls(
				extensionsToInstall,
				projectDir,
				recordData,
				options.force ?? false,
				false,
				options.confirmLocalEdits,
			);
			const manifests = plans.map((plan) => plan.manifestResult.manifest);
			if (!(await confirmQuartoRequirements(manifests, options.validateQuartoVersion))) {
				return {
					install: {
						success: false,
						extension: dryRunResult.extension,
						filesCreated: [],
						source: recordData.source,
					},
					templateFiles: [],
					skippedFiles: allFiles,
					cancelled: true,
				};
			}

			for (const plan of plans) {
				throwIfCancelled(signal);
				const result = await installPlannedExtension(plan, recordData, (p) =>
					onProgress?.({ phase: p.phase, message: p.message }),
				);

				if (!primaryInstallResult) {
					primaryInstallResult = result;
				}
				allFilesCreated.push(...result.filesCreated);
			}
		}

		// Copy selected template files (ONCE, after all extensions installed)
		// This happens even if no extensions were installed (all skipped)
		throwIfCancelled(signal);
		onProgress?.({ phase: "copying", message: "Copying template files..." });

		const { templateFiles, skippedFiles } = await copyTemplateFiles(sourceRoot, effectiveTargetDir, {
			signal,
			filesToCopy: selectionResult.selectedFiles,
			overwriteAll: selectionResult.overwriteExisting,
			onProgress: (file) => {
				onProgress?.({ phase: "copying", message: `Copying ${file}...`, file });
			},
		});

		// Use primary install result or create a success result if no extensions installed
		const installResult: InstallResult = primaryInstallResult ?? {
			success: true,
			extension: dryRunResult.extension,
			filesCreated: [],
			source: recordData.source,
		};

		return {
			install: { ...installResult, filesCreated: allFilesCreated },
			templateFiles,
			skippedFiles,
		};
	} finally {
		// Only the temporary extraction directory is ours to remove. A local directory
		// source is the user's own folder and `temporaryDir` is unset for it.
		if (dryRunResult?.temporaryDir) {
			await cleanupExtraction(dryRunResult.temporaryDir);
		}
	}
}

/**
 * Install an extension and optionally copy template files.
 *
 * @param source - Extension source (string or InstallSource)
 * @param options - Use options
 * @returns Use result
 */
export async function use(source: string | InstallSource, options: UseOptions): Promise<UseResult> {
	const {
		projectDir,
		auth,
		noTemplate = false,
		include,
		exclude = [],
		confirmOverwrite,
		confirmOverwriteBatch,
		selectFiles,
		selectFilesFirst = false,
		selectExtension,
		onProgress,
		dryRun = false,
		targetSubdir,
		signal,
	} = options;

	const targetDir = resolveTargetDir(projectDir, targetSubdir);
	throwIfCancelled(signal);

	const installSource = typeof source === "string" ? parseInstallSource(source) : source;

	// Use two-phase flow when selectFilesFirst is enabled
	// This shows file selection before installing, allowing full cancellation
	if (selectFilesFirst && selectFiles && !noTemplate && !dryRun) {
		return twoPhaseUse(installSource, options);
	}

	onProgress?.({ phase: "installing", message: "Installing extension..." });

	// Keep source directory so we can copy template files from the repo root
	const installResult = await install(installSource, {
		projectDir,
		auth,
		force: options.force,
		confirmLocalEdits: options.confirmLocalEdits,
		validateQuartoVersion: options.validateQuartoVersion,
		keepSourceDir: !noTemplate || dryRun,
		dryRun,
		signal,
		sourceType: options.sourceType,
		track: options.track,
		selectExtension,
		onProgress: (p) => {
			onProgress?.({ phase: p.phase, message: p.message });
		},
	});

	// Check if user cancelled extension selection
	if (installResult.cancelled) {
		return {
			install: installResult,
			templateFiles: [],
			skippedFiles: [],
			cancelled: true,
		};
	}

	if (noTemplate) {
		return {
			install: installResult,
			templateFiles: [],
			skippedFiles: [],
		};
	}

	try {
		// Use sourceRoot (the GitHub repo root) for template copying
		const sourceRoot = installResult.sourceRoot;
		if (!sourceRoot) {
			throw new ExtensionError("No source root available for template copying", {
				suggestion: "This may be a bug in the extension installation",
			});
		}

		let filesToCopy: string[];
		let overwriteAll = false;

		if (selectFiles) {
			// Interactive file selection mode
			onProgress?.({ phase: "selecting", message: "Preparing file selection..." });

			// Get all available files (only exclude _extensions/), including hidden files
			const allFiles = await globFiles(sourceRoot, {
				includeHidden: true,
				ignore: ["_extensions/**"],
			});

			// Find which files already exist in the target directory
			const existingFiles: string[] = [];
			for (const file of allFiles) {
				const targetPath = path.join(targetDir, file);
				if (await pathExists(targetPath)) {
					existingFiles.push(file);
				}
			}

			// Call the selection callback
			const selectionResult = await selectFiles(allFiles, existingFiles, defaultUnselectedPatterns(sourceRoot));

			if (!selectionResult) {
				// User cancelled
				return {
					install: installResult,
					templateFiles: [],
					skippedFiles: allFiles,
				};
			}

			filesToCopy = selectionResult.selectedFiles;
			overwriteAll = selectionResult.overwriteExisting;
		} else {
			// Legacy mode: use include/exclude patterns
			// No UI to unselect in, so the repository's `.quartoignore` excludes outright here,
			// matching what `quarto use template` does.
			filesToCopy = await globFiles(sourceRoot, {
				ignore: [...DEFAULT_EXCLUDE_PATTERNS, ...quartoIgnoreGlobs(readQuartoIgnore(sourceRoot)), ...exclude],
			});

			if (include && include.length > 0) {
				filesToCopy = filesToCopy.filter((f) => include.some((pattern) => minimatch(f, pattern)));
			}
		}

		// In dry-run mode, return what would happen without copying
		if (filesToCopy.length > 0) {
			const installed = [installResult, ...(installResult.additionalInstalls ?? [])];
			assertTargetOutsideInstalls(
				targetDir,
				projectDir,
				installed.map((result) => result.extension.id),
			);
		}

		if (dryRun) {
			// Find which files would conflict in the target directory
			const wouldConflict: string[] = [];
			for (const file of filesToCopy) {
				const targetPath = path.join(targetDir, file);
				if (await pathExists(targetPath)) {
					wouldConflict.push(file);
				}
			}

			return {
				install: installResult,
				templateFiles: [],
				skippedFiles: [],
				dryRun: true,
				wouldCopy: filesToCopy,
				wouldConflict,
			};
		}

		throwIfCancelled(signal);
		onProgress?.({ phase: "copying", message: "Copying template files..." });

		const { templateFiles, skippedFiles } = await copyTemplateFiles(sourceRoot, targetDir, {
			signal,
			filesToCopy,
			overwriteAll,
			confirmOverwrite: selectFiles ? undefined : confirmOverwrite,
			confirmOverwriteBatch: selectFiles ? undefined : confirmOverwriteBatch,
			onProgress: (file) => {
				onProgress?.({ phase: "copying", message: `Copying ${file}...`, file });
			},
		});

		return {
			install: installResult,
			templateFiles,
			skippedFiles,
		};
	} finally {
		// Only the temporary extraction directory is ours to remove. A local directory
		// source is the user's own folder and `temporaryDir` is unset for it.
		if (installResult.temporaryDir) {
			await cleanupExtraction(installResult.temporaryDir);
		}
	}
}

/**
 * Options for copying template files.
 */
interface CopyTemplateOptions {
	/** Explicit list of files to copy. */
	filesToCopy: string[];
	/** Whether to overwrite all existing files without prompting. */
	overwriteAll?: boolean;
	/** Callback to confirm overwrites (per-file). */
	confirmOverwrite?: OverwriteCallback;
	/** Callback to confirm overwrites in batch. */
	confirmOverwriteBatch?: OverwriteBatchCallback;
	/** Progress callback. */
	onProgress?: (file: string) => void;
	/** Checked before each file is written. */
	signal?: AbortSignal;
}

/**
 * Copy template files from repo root to a target folder that `resolveTargetDir` already checked.
 */
async function copyTemplateFiles(
	sourceRoot: string,
	effectiveTargetDir: string,
	options: CopyTemplateOptions,
): Promise<{ templateFiles: string[]; skippedFiles: string[] }> {
	const { filesToCopy, overwriteAll, confirmOverwrite, confirmOverwriteBatch, onProgress, signal } = options;

	if (filesToCopy.length === 0) {
		return { templateFiles: [], skippedFiles: [] };
	}

	const templateFiles: string[] = [];
	const skippedFiles: string[] = [];

	// Collect all conflicting files first
	const conflictingFiles: string[] = [];
	for (const file of filesToCopy) {
		const targetPath = path.join(effectiveTargetDir, file);
		if (await pathExists(targetPath)) {
			conflictingFiles.push(file);
		}
	}

	// Determine which files to overwrite
	let filesToOverwrite: Set<string>;

	if (overwriteAll) {
		// Overwrite all existing files
		filesToOverwrite = new Set(conflictingFiles);
	} else if (conflictingFiles.length > 0 && confirmOverwriteBatch) {
		// Use batch confirmation
		const result = await confirmOverwriteBatch(conflictingFiles);
		if (result === "all") {
			filesToOverwrite = new Set(conflictingFiles);
		} else if (result === "none") {
			filesToOverwrite = new Set();
		} else {
			filesToOverwrite = new Set(result);
		}
	} else if (conflictingFiles.length > 0 && confirmOverwrite) {
		// Fall back to per-file confirmation
		filesToOverwrite = new Set();
		for (const file of conflictingFiles) {
			const shouldOverwrite = await confirmOverwrite(file);
			if (shouldOverwrite) {
				filesToOverwrite.add(file);
			}
		}
	} else {
		// No confirmation callback provided, skip all conflicting files
		filesToOverwrite = new Set();
	}

	// Copy files
	for (const file of filesToCopy) {
		throwIfCancelled(signal);
		const sourcePath = path.join(sourceRoot, file);
		const targetPath = path.join(effectiveTargetDir, file);

		if (await pathExists(targetPath)) {
			if (!filesToOverwrite.has(file)) {
				skippedFiles.push(file);
				continue;
			}
		}

		await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
		await fs.promises.copyFile(sourcePath, targetPath);

		templateFiles.push(file);
		onProgress?.(file);
	}

	return { templateFiles, skippedFiles };
}

/**
 * Get list of template files that would be copied from repo root.
 *
 * @param sourceRoot - Repository root directory
 * @param exclude - Patterns to exclude
 * @returns List of template file paths
 */
export async function getTemplateFiles(
	sourceRoot: string,
	exclude: string[] = DEFAULT_EXCLUDE_PATTERNS,
): Promise<string[]> {
	return globFiles(sourceRoot, { ignore: exclude });
}
