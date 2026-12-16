/**
 * @title Extension Installation Module
 * @description Extension installation operations.
 *
 * Handles installing extensions from GitHub, URLs, and local sources.
 *
 * @module operations
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AuthConfig } from "../types/auth.js";
import type { ExtensionId, VersionSpec } from "../types/extension.js";
import type { ExtensionManifest, InstallTrack, SourceType } from "../types/manifest.js";
import {
	extractCommitFromSource,
	formatGitHubLocator,
	parseGitHubLocator,
	recordedCommit,
	recordedTrack,
	shortCommit,
	splitSourceRef,
} from "../types/manifest.js";
import { formatExtensionId, isSameExtensionId, parseExtensionRef } from "../types/extension.js";
import {
	CancellationError,
	ExtensionError,
	LocalEditsError,
	ManifestError,
	getErrorMessage,
	throwIfCancelled,
} from "../errors.js";
import type { LocalEdit } from "../types/localEdit.js";
import {
	NO_SOURCE_RECORD,
	getExtensionInstallPath,
	getExtensionsDir,
	toInstalledExtension,
	type InstalledExtension,
} from "../filesystem/discovery.js";
import { assertNotInInstalledExtension } from "../filesystem/projects.js";
import { copyDirectory, collectFiles, isInside, pathExists, toRelativePosixPath } from "../filesystem/walk.js";
import { isHomePath } from "../filesystem/home.js";
import { readManifest, type ManifestReadResult } from "../filesystem/manifest.js";
import {
	compareInstallAction,
	getInstalledState,
	readSourceRecord,
	readSourceRecordKeys,
	isOperatingSystemFile,
	writeSourceRecord,
	type SourceRecord,
	type SourceRecordData,
	type SourceRecordReadResult,
} from "../filesystem/sourceRecord.js";
import { downloadGitHubArchive, downloadFromUrl } from "../github/download.js";
import {
	extractArchive,
	parseArchiveCommit,
	readArchiveExtensions,
	resolveSourceRoot,
	cleanupExtraction,
	type DiscoveredExtension,
} from "../archive/extract.js";
import type { RegistryOptions } from "../registry/fetcher.js";

/**
 * Source for extension installation.
 */
export type InstallSource =
	| { type: "github"; owner: string; repo: string; subdirectory?: string; version: VersionSpec }
	| { type: "url"; url: string }
	| { type: "local"; path: string };

/**
 * Progress phases for installation.
 */
export type InstallPhase = "resolving" | "downloading" | "extracting" | "installing" | "finalizing";

/**
 * Progress callback for installation.
 */
export type InstallProgressCallback = (progress: { phase: InstallPhase; message: string; percentage?: number }) => void;

/**
 * Callback for selecting which extension(s) to install from a multi-extension source.
 * Called when a repository contains multiple extensions.
 *
 * @param extensions - Array of discovered extensions in the source
 * @returns Selected extensions to install, or null to cancel
 */
export type ExtensionSelectionCallback = (extensions: DiscoveredExtension[]) => Promise<DiscoveredExtension[] | null>;

/**
 * Callback for confirming overwrite when extension already exists.
 *
 * @param extension - The extension that already exists
 * @returns True to overwrite, false to skip/cancel
 */
export type ConfirmOverwriteCallback = (extension: DiscoveredExtension) => Promise<boolean>;

/**
 * An installed extension with local changes, and the changes.
 */
export interface EditedExtension {
	id: ExtensionId;
	edits: LocalEdit[];
}

/**
 * Callback that asks whether installed copies with local changes may be replaced.
 * It is called once with every edited extension of the run.
 * Return true to replace them all and discard the changes, false to cancel.
 */
export type ConfirmLocalEditsCallback = (edited: readonly EditedExtension[]) => Promise<boolean>;

/**
 * Callback for validating Quarto version requirement.
 *
 * @param required - The required Quarto version string from the manifest
 * @param manifest - The extension manifest
 * @returns True to proceed with installation, false to cancel
 */
export type ValidateQuartoVersionCallback = (required: string, manifest: ExtensionManifest) => Promise<boolean>;

/**
 * Options for extension installation.
 */
export interface InstallOptions extends RegistryOptions {
	/** Project directory. */
	projectDir: string;
	/** Authentication configuration. */
	auth?: AuthConfig;
	/** Progress callback. */
	onProgress?: InstallProgressCallback;
	/**
	 * Replace an installed copy even when it has local changes or is at the same version.
	 * Cannot be combined with `dryRun`.
	 */
	force?: boolean;
	/**
	 * Ask before installed copies with local changes are replaced, instead of refusing them.
	 * It is called once, with every edited extension of the selection.
	 * Without it, `install` throws `LocalEditsError`. `force` skips the question.
	 * A refusal throws `CancellationError`, and nothing is written.
	 */
	confirmLocalEdits?: ConfirmLocalEditsCallback;
	/**
	 * Replace an installed copy at the same version, as an update does.
	 * Unlike `force`, a copy with local changes is still refused.
	 * Updates set it, because a new tag or commit can keep the manifest version.
	 */
	replaceSameVersion?: boolean;
	/** AbortSignal for cancellation. */
	signal?: AbortSignal;
	/** Keep source directory after installation (for template copying). */
	keepSourceDir?: boolean;
	/** Dry run mode - resolve without installing. */
	dryRun?: boolean;
	/**
	 * Source to write in the install record in place of the typed form of `source`.
	 * The record `ref` is the text after its last `@`.
	 * An update sets it to install an exact tag or commit while the record keeps the source it follows.
	 */
	recordSource?: string;
	/**
	 * What updates of a GitHub install follow: the latest tag (default) or the head of a branch.
	 * It applies to a source without a ref, which installs the latest tag or the head of the
	 * default branch, and to the record when `recordSource` is set.
	 * A source with a ref records `branch` for a branch and `tag` otherwise.
	 */
	track?: InstallTrack;
	/**
	 * Callback for selecting extensions when source contains multiple.
	 * If not provided and source contains multiple extensions, the first one is installed (legacy behaviour).
	 */
	selectExtension?: ExtensionSelectionCallback;
	/**
	 * Identifier of the one extension to install from the source.
	 * Only the discovered extension with this owner and name (ignoring case) is kept, however many the source holds.
	 * A null owner matches any owner and installs into `_extensions/<name>`, so an extension installed without an owner is replaced in place.
	 * Installation fails before anything is written when none matches.
	 * When set, `selectExtension` is not called.
	 */
	expectedExtensionId?: ExtensionId;
	/**
	 * Identifiers of the extensions to install from the source.
	 * The discovered extensions that match one of them (ignoring case, a null owner matches any owner) are installed,
	 * however many the source holds.
	 * Installation fails with the code `EXTENSION_NOT_FOUND` before anything is written when one of them matches none.
	 * When set and not empty, `selectExtension` is not called. An empty list counts as not set.
	 * `expectedExtensionId` takes precedence.
	 */
	extensionIds?: readonly ExtensionId[];
	/**
	 * Callback for confirming overwrite when extension already exists.
	 * Called before an installed copy is replaced. If not provided, overwrites silently.
	 * Return true to overwrite, false to cancel.
	 */
	confirmOverwrite?: ConfirmOverwriteCallback;
	/**
	 * Callback for validating Quarto version requirement.
	 * Called before anything is written, once for each selected extension whose manifest specifies a quartoRequired field.
	 * Return true to proceed, false to cancel.
	 */
	validateQuartoVersion?: ValidateQuartoVersionCallback;
	/**
	 * Source type of the install.
	 * Use "registry" when installing via the extension registry: the install record of a GitHub
	 * source then holds `source-type: registry` under its `quarto-wizard` key.
	 */
	sourceType?: SourceType;
}

/**
 * Result of installation.
 */
export interface InstallResult {
	/** Whether installation succeeded. */
	success: boolean;
	/** Installed extension details. */
	extension: InstalledExtension;
	/** Files created during installation. */
	filesCreated: string[];
	/** Source written in the install record. */
	source: string;
	/** Source type of the installed extension, as discovery reports it. */
	sourceType?: SourceType;
	/**
	 * Data of the install record, written or, in dry run mode, to be written.
	 * Not set when the install was cancelled.
	 */
	recordData?: SourceRecordData;
	/** Path to extracted source root (only set if keepSourceDir was true). */
	sourceRoot?: string;
	/**
	 * Temporary extraction directory the caller must remove once it is done with
	 * `sourceRoot` (only set if keepSourceDir was true). Absent for a local directory
	 * source, which belongs to the user and must not be deleted.
	 */
	temporaryDir?: string;
	/** Whether this was a dry run (no files were actually created). */
	dryRun?: boolean;
	/** Files that would be created (only set in dry run mode). */
	wouldCreate?: string[];
	/** Whether the extension already exists (only relevant in dry run mode). */
	alreadyExists?: boolean;
	/**
	 * Additional extensions installed when multiple were selected (only set when using selectExtension callback).
	 * In a dry run, every selected extension after the first, whether or not its install would succeed.
	 */
	additionalInstalls?: InstallResult[];
	/** Additional extensions that failed to install when multiple were selected. */
	additionalInstallFailures?: { extensionId: ExtensionId; error: string }[];
	/** Whether the installation was cancelled by user (via callbacks). */
	cancelled?: boolean;
	/** Whether the installed copy is at the same version and was left as it was. */
	unchanged?: boolean;
	/** Whether an installed copy without an install record was replaced. */
	replacedUntracked?: boolean;
}

const ARCHIVE_NAME_PATTERN = /\.(zip|tar\.gz|tgz)$/i;
const BARE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const REF_PATTERN = /^\S+$/;

function isArchiveName(input: string): boolean {
	return ARCHIVE_NAME_PATTERN.test(input);
}

/**
 * Whether a source string is a path: `.`, `..`, or a path that starts with `./`, `../`, `.\`,
 * `..\`, `/`, a home path (`~`, `~/`, or `~\` on Windows), a Windows drive, or `\\` (UNC).
 */
function hasLocalPathPrefix(input: string): boolean {
	return (
		input === "." ||
		input === ".." ||
		/^\.{1,2}[/\\]/.test(input) ||
		input.startsWith("/") ||
		isHomePath(input) ||
		/^[a-zA-Z]:[/\\]/.test(input) ||
		input.startsWith("\\\\")
	);
}

/**
 * Check whether a source string is a bare extension name, such as `lightbox` or `lightbox@v1.0.0`.
 * A bare name is one segment with an optional `@ref`; it is not a path and not an archive name.
 *
 * @param input - Source string
 * @returns True when the input is a bare name
 */
export function isBareName(input: string): boolean {
	const trimmed = input.trim();
	const { base, ref } = splitSourceRef(trimmed);
	return (
		BARE_NAME_PATTERN.test(base) &&
		(ref === undefined || REF_PATTERN.test(ref)) &&
		!hasLocalPathPrefix(trimmed) &&
		!isArchiveName(trimmed)
	);
}

/**
 * Parse an install source string.
 *
 * A local source is `.`, `..`, or starts with `./`, `../`, `.\`, `..\`, `/`, a home path (`~`, `~/`, or `~\` on Windows), `file://`, a Windows drive, or `\\` (UNC).
 * A bare name throws an `ExtensionError` with code `BARE_NAME`; use `resolveInstallSource` to
 * resolve it through the registry. An archive name without a path prefix throws.
 *
 * @param input - Source string (GitHub ref, URL, or local path)
 * @returns Parsed InstallSource
 *
 * @example
 * ```typescript
 * // GitHub reference
 * parseInstallSource("quarto-ext/fontawesome");
 * // { type: "github", owner: "quarto-ext", repo: "fontawesome", version: { type: "latest" } }
 *
 * // GitHub with version
 * parseInstallSource("quarto-ext/lightbox@v1.0.0");
 * // { type: "github", ..., version: { type: "tag", tag: "v1.0.0" } }
 *
 * // URL
 * parseInstallSource("https://example.com/ext.zip");
 * // { type: "url", url: "https://example.com/ext.zip" }
 *
 * // Local path
 * parseInstallSource("./my-extension");
 * // { type: "local", path: "./my-extension" }
 * ```
 */
export function parseInstallSource(input: string): InstallSource {
	// HTTP/HTTPS URLs
	if (input.startsWith("http://") || input.startsWith("https://")) {
		return { type: "url", url: input };
	}

	// file:// protocol - use URL API for correct parsing when the URI has three
	// slashes (file:///path). For non-standard forms like file://./relative or
	// file://host/share, fall back to stripping the protocol prefix to preserve
	// backwards compatibility.
	if (input.startsWith("file:///")) {
		try {
			const fileUrl = new URL(input);
			return { type: "local", path: decodeURIComponent(fileUrl.pathname) };
		} catch {
			return { type: "local", path: input.slice(7) };
		}
	}
	if (input.startsWith("file://")) {
		return { type: "local", path: input.slice(7) };
	}

	if (hasLocalPathPrefix(input)) {
		return { type: "local", path: input };
	}

	if (isArchiveName(input)) {
		throw new ExtensionError(`Local archive "${input}" needs a path prefix`, {
			suggestion: `Use "./${input}" or an absolute path`,
		});
	}

	if (input.includes("\\") && !input.includes("/")) {
		throw new ExtensionError(`Local path "${input}" needs a path prefix`, {
			suggestion: `Use ".\\${input}" or an absolute path`,
		});
	}

	if (isBareName(input)) {
		throw new ExtensionError(`"${input}" is a bare name, not an install source`, {
			code: "BARE_NAME",
			suggestion: 'Use "owner/repo", or resolve the name through the registry',
		});
	}

	const trimmed = input.trim();
	const { base } = splitSourceRef(trimmed);
	const locator = parseGitHubLocator(base);
	const ref = parseExtensionRef(locator ? `${locator.owner}/${locator.repo}${trimmed.slice(base.length)}` : input);

	if (!ref.id.owner) {
		throw new ExtensionError(`Invalid extension reference: "${input}"`, {
			suggestion: 'Use format "owner/repo" or "owner/repo@version"',
		});
	}

	return {
		type: "github",
		owner: ref.id.owner,
		repo: ref.id.name,
		...(locator?.subdirectory ? { subdirectory: locator.subdirectory } : {}),
		version: ref.version,
	};
}

/**
 * Format an install source as a string.
 */
export function formatInstallSource(source: InstallSource): string {
	switch (source.type) {
		case "github": {
			const base = formatGitHubLocator(source);
			if (source.version.type === "latest") {
				return base;
			}
			if (source.version.type === "tag") {
				return `${base}@${source.version.tag}`;
			}
			if (source.version.type === "branch") {
				return `${base}@${source.version.branch}`;
			}
			if (source.version.type === "exact") {
				return `${base}@v${source.version.version}`;
			}
			if (source.version.type === "commit") {
				return `${base}@${source.version.commit.substring(0, 7)}`;
			}
			return base;
		}
		case "url":
			return source.url;
		case "local":
			return source.path;
	}
}

/**
 * Install an extension from a source.
 *
 * @param source - Installation source
 * @param options - Installation options
 * @returns Installation result
 *
 * @example
 * ```typescript
 * // Install from GitHub
 * const source = parseInstallSource("quarto-ext/fontawesome");
 * const result = await install(source, { projectDir: "." });
 * console.log(`Installed ${result.extension.id.name}`);
 *
 * // Install with progress tracking
 * await install(source, {
 *   projectDir: ".",
 *   onProgress: ({ phase, message }) => console.log(`[${phase}] ${message}`),
 * });
 * ```
 */
export async function install(source: InstallSource, options: InstallOptions): Promise<InstallResult> {
	const {
		projectDir,
		auth,
		onProgress,
		force = false,
		replaceSameVersion = false,
		keepSourceDir = false,
		dryRun = false,
		track = "tag",
		signal,
	} = options;

	if (dryRun && force) {
		throw new ExtensionError("The dryRun option cannot be combined with the force option");
	}
	assertNotInInstalledExtension(projectDir);

	let archivePath: string | undefined;
	let extractDir: string | undefined;
	// Set only when the extraction directory is a temporary one this call created, so a
	// local directory source is never mistaken for something safe to delete.
	let temporaryDir: string | undefined;
	// True once a result hands `temporaryDir` to the caller, which then removes it.
	let handedOver = false;
	let tagName: string | undefined;
	let repoRoot: string | undefined;
	let commitSha: string | undefined;
	let fromTag = false;

	try {
		onProgress?.({ phase: "resolving", message: "Resolving extension source..." });

		if (source.type === "github") {
			const result = await downloadGitHubArchive(source.owner, source.repo, source.version, {
				auth,
				path: source.subdirectory,
				track,
				signal,
				onProgress: (p) => {
					onProgress?.({
						phase: p.phase === "resolving" ? "resolving" : "downloading",
						message: p.message,
						percentage: p.percentage,
					});
				},
			});
			archivePath = result.archivePath;
			tagName = result.tagName;
			commitSha = result.commitSha;
			fromTag = result.fromTag;
		} else if (source.type === "url") {
			onProgress?.({ phase: "downloading", message: "Downloading archive..." });
			archivePath = await downloadFromUrl(source.url, { auth, signal });
		} else {
			archivePath = source.path;
		}

		onProgress?.({ phase: "extracting", message: "Extracting archive..." });
		throwIfCancelled(signal);

		const archiveStats = await fs.promises.stat(archivePath);
		let archiveCommit: string | undefined;
		if (source.type === "local" && archiveStats.isDirectory()) {
			extractDir = archivePath;
		} else {
			const extracted = await extractArchive(archivePath);
			extractDir = extracted.extractDir;
			temporaryDir = extracted.extractDir;
			archiveCommit = extracted.commit;
		}
		const resolvedCommit = parseArchiveCommit(commitSha);
		const installCommit =
			source.type === "github" && source.subdirectory
				? (resolvedCommit ?? archiveCommit)
				: (archiveCommit ?? resolvedCommit);
		const recordData = sourceRecordData(source, {
			projectDir,
			recordSource: options.recordSource,
			sourceType: options.sourceType,
			track,
			tagName,
			fromTag,
			commit: installCommit,
			isDirectory: archiveStats.isDirectory(),
		});

		// Find all extensions in the archive, or only below the subdirectory the source names
		const searchRoot = source.type === "github" ? await resolveSourceRoot(extractDir, source, tagName) : extractDir;
		const { root: archiveRoot, extensions: allExtensions } = await readArchiveExtensions(searchRoot, {
			stripWrapper: searchRoot === extractDir,
			...(temporaryDir !== undefined && searchRoot === extractDir && { archive: archiveNaming(source) }),
		});

		if (allExtensions.length === 0) {
			throw new ExtensionError("No _extension.yml found in archive", {
				suggestion: "Ensure the archive contains a valid Quarto extension",
			});
		}

		applySourceOwner(allExtensions, source);

		const expected = options.expectedExtensionId;
		// An expected extension installed without an owner is replaced in that folder,
		// not copied next to it under the owner of the source.
		let offered = expected
			? allExtensions
					.filter((candidate) => isSameExtensionId(candidate.id, expected))
					.map((candidate) =>
						expected.owner === null ? { ...candidate, id: { owner: null, name: expected.name } } : candidate,
					)
			: allExtensions;
		// Before version 4, an extension at the root of an archive took the name of the archive folder,
		// such as `repo-v1.0.0`, so such a copy is replaced in its own folder.
		if (expected && offered.length === 0 && allExtensions.length === 1 && allExtensions[0].path === archiveRoot) {
			offered = [{ ...allExtensions[0], id: { ...expected } }];
		}
		if (expected && offered.length === 0) {
			const location = formatResolvedSource(source, tagName, commitSha);
			throw new ExtensionError(`${formatExtensionId(expected)} is no longer in ${location}`);
		}

		// An expected extension or a list of identifiers is already the selection, so the user is not asked to choose.
		const wanted = expected ? undefined : options.extensionIds;
		const selectedExtensions =
			wanted && wanted.length > 0
				? pickExtensions(offered, wanted)
				: await selectExtensionsFromSource(offered, expected ? undefined : options.selectExtension);
		if (!selectedExtensions) {
			// User cancelled extension selection
			return {
				success: false,
				cancelled: true,
				extension: {
					id: offered[0].id,
					manifest: {} as ExtensionManifest,
					manifestPath: "",
					directory: "",
					...NO_SOURCE_RECORD,
				},
				filesCreated: [],
				source: recordData.source,
			};
		}

		// Use the first selected extension as the primary one
		const extensionRoot = selectedExtensions[0].path;

		// `readArchiveExtensions` already resolved the repository root, wrapper directory and
		// all, so take its answer rather than deriving a second one from the extension path.
		// Splitting on `_extensions` used to fall back to the parent directory for a
		// repository that is itself an extension, which pointed `sourceRoot` outside the
		// source and made template copying sweep up the parent's contents.
		repoRoot = archiveRoot;

		const manifestResult = readManifest(extensionRoot);

		if (!manifestResult) {
			throw new ExtensionError("Failed to read extension manifest");
		}

		const refusedForQuarto = (): InstallResult => ({
			success: false,
			cancelled: true,
			extension: {
				id: selectedExtensions[0].id,
				manifest: manifestResult.manifest,
				manifestPath: path.join(getExtensionInstallPath(projectDir, selectedExtensions[0].id), manifestResult.filename),
				directory: getExtensionInstallPath(projectDir, selectedExtensions[0].id),
				...NO_SOURCE_RECORD,
			},
			filesCreated: [],
			source: recordData.source,
		});

		onProgress?.({ phase: "installing", message: dryRun ? "Checking installation..." : "Installing extension..." });

		// In dry-run mode, return what would happen without making changes
		if (dryRun) {
			const [primary, ...additionalInstalls] = await Promise.all(
				selectedExtensions.map((extension) => dryRunInstall(extension, projectDir, recordData.source)),
			);
			const manifests = [primary, ...additionalInstalls].map((result) => result.extension.manifest);
			if (!(await confirmQuartoRequirements(manifests, options.validateQuartoVersion))) {
				return refusedForQuarto();
			}

			handedOver = keepSourceDir;
			return {
				...primary,
				recordData,
				sourceRoot: keepSourceDir ? repoRoot : undefined,
				temporaryDir: handedOver ? temporaryDir : undefined,
				additionalInstalls: additionalInstalls.length > 0 ? additionalInstalls : undefined,
			};
		}

		// Every selected extension is checked before the first is written, so a refusal writes nothing.
		const plans = await planExtensionInstalls(
			selectedExtensions,
			projectDir,
			recordData,
			force,
			replaceSameVersion,
			options.confirmLocalEdits,
		);
		// Asked after the plan, so an extension that local edits refuse is never asked about.
		if (
			!(await confirmQuartoRequirements(
				plans.map((plan) => plan.manifestResult.manifest),
				options.validateQuartoVersion,
			))
		) {
			return refusedForQuarto();
		}

		// The signal is read again after each question, so a cancel never lets the copy start.
		const askOverwrite = options.confirmOverwrite;
		const confirmOverwrite: ConfirmOverwriteCallback | undefined = askOverwrite
			? async (extension) => {
					const proceed = await askOverwrite(extension);
					throwIfCancelled(signal);
					return proceed;
				}
			: undefined;
		throwIfCancelled(signal);
		const primary = await installPlannedExtension(plans[0], recordData, onProgress, confirmOverwrite);
		if (primary.cancelled) {
			return primary;
		}

		const additionalInstalls: InstallResult[] = [];
		const additionalInstallFailures: { extensionId: ExtensionId; error: string }[] = [];
		for (const plan of plans.slice(1)) {
			throwIfCancelled(signal);
			try {
				additionalInstalls.push(await installPlannedExtension(plan, recordData, onProgress, confirmOverwrite));
			} catch (error) {
				if (error instanceof CancellationError) {
					throw error;
				}
				const message = getErrorMessage(error);
				additionalInstallFailures.push({ extensionId: plan.extension.id, error: message });
				onProgress?.({
					phase: "installing",
					message: `Failed to install additional extension ${formatExtensionId(plan.extension.id)}: ${message}`,
				});
			}
		}

		handedOver = keepSourceDir;
		return {
			...primary,
			sourceRoot: keepSourceDir ? repoRoot : undefined,
			temporaryDir: handedOver ? temporaryDir : undefined,
			additionalInstalls: additionalInstalls.length > 0 ? additionalInstalls : undefined,
			additionalInstallFailures: additionalInstallFailures.length > 0 ? additionalInstallFailures : undefined,
		};
	} finally {
		if (archivePath && source.type !== "local" && fs.existsSync(archivePath)) {
			// Cleanup is best-effort; archive deletion failure is non-critical since
			// it's in a temp directory that will be cleaned up eventually by the OS
			// eslint-disable-next-line @typescript-eslint/no-empty-function
			await fs.promises.unlink(archivePath).catch(() => {});
		}

		// Only the temporary directory is ours to remove, and only when no result handed it to the caller.
		if (temporaryDir && !handedOver) {
			await cleanupExtraction(temporaryDir);
		}
	}
}

/**
 * Resolve extension ID from source and manifest.
 *
 * @internal
 * Exported for testing purposes only. Not part of the public API.
 */
export function resolveExtensionId(source: InstallSource, extensionRoot: string): ExtensionId {
	if (source.type === "github") {
		return { owner: source.owner, name: source.repo };
	}

	// Normalise path separators for cross-platform compatibility
	// This handles both Unix (/) and Windows (\) paths
	const normalisedPath = extensionRoot.replace(/[/\\]/g, path.sep);
	const pathParts = normalisedPath.split(path.sep);
	const extensionsIndex = pathParts.lastIndexOf("_extensions");

	if (extensionsIndex >= 0) {
		const partsAfterExtensions = pathParts.slice(extensionsIndex + 1);

		if (partsAfterExtensions.length >= 2) {
			// Structure: _extensions/owner/name
			const owner = partsAfterExtensions[0];
			const name = partsAfterExtensions[partsAfterExtensions.length - 1];
			if (owner && !owner.startsWith(".")) {
				return { owner, name };
			}
		}

		// Structure: _extensions/name (no owner)
		if (partsAfterExtensions.length === 1) {
			const name = partsAfterExtensions[0];
			return { owner: null, name };
		}
	}

	// No _extensions in path - invalid extension source
	throw new ExtensionError("Invalid extension structure: missing _extensions directory", {
		suggestion: "Extension source must contain _extensions/owner/name or _extensions/name structure",
	});
}

/**
 * How `readArchiveExtensions` names an extension at the top of an archive of this source.
 * A GitHub archive is named after the repository.
 *
 * @internal
 * Exported for `use`. Not part of the public API.
 */
export function archiveNaming(source: InstallSource): { repo?: string } {
	return source.type === "github" ? { repo: source.repo } : {};
}

/**
 * Apply GitHub owner to all discovered extensions.
 * When installing from GitHub, extensions are namespaced under the repository owner.
 *
 * @param extensions - Discovered extensions to update
 * @param source - Installation source
 */
export function applySourceOwner(extensions: DiscoveredExtension[], source: InstallSource): void {
	if (source.type === "github") {
		for (const ext of extensions) {
			ext.id.owner = source.owner;
		}
	}
}

/**
 * Select extensions from a list using an optional callback.
 * Returns null if the user cancelled.
 *
 * @param allExtensions - All discovered extensions
 * @param selectExtension - Optional callback for user selection
 * @returns Selected extensions, or null if cancelled
 */
export async function selectExtensionsFromSource(
	allExtensions: DiscoveredExtension[],
	selectExtension?: ExtensionSelectionCallback,
): Promise<DiscoveredExtension[] | null> {
	if (allExtensions.length > 1 && selectExtension) {
		const selected = await selectExtension(allExtensions);
		if (!selected || selected.length === 0) {
			return null;
		}
		return selected;
	}
	return allExtensions.length === 1 ? allExtensions : [allExtensions[0]];
}

/**
 * Ask `validateQuartoVersion` about each manifest that has `quarto-required`.
 *
 * @param manifests - The manifests of the extensions to install
 * @param validateQuartoVersion - Callback that accepts or refuses one requirement; without it, every requirement passes
 * @returns False as soon as the callback refuses a requirement, true otherwise
 */
export async function confirmQuartoRequirements(
	manifests: readonly ExtensionManifest[],
	validateQuartoVersion?: ValidateQuartoVersionCallback,
): Promise<boolean> {
	if (!validateQuartoVersion) {
		return true;
	}
	for (const manifest of manifests) {
		if (manifest.quartoRequired && !(await validateQuartoVersion(manifest.quartoRequired, manifest))) {
			return false;
		}
	}
	return true;
}

/**
 * Keep the discovered extensions that match one of the wanted identifiers.
 *
 * @param found - All discovered extensions of the source
 * @param wanted - Identifiers to keep; a null owner matches any owner
 * @returns The matching extensions, in the order of the source
 * @throws ExtensionError with the code `EXTENSION_NOT_FOUND` when an identifier matches no extension
 */
function pickExtensions(found: DiscoveredExtension[], wanted: readonly ExtensionId[]): DiscoveredExtension[] {
	const missing = wanted.filter((id) => !found.some((each) => isSameExtensionId(each.id, id)));
	if (missing.length > 0) {
		throw new ExtensionError(
			`The source has no ${missing.map(formatExtensionId).join(", ")}. It holds ${found.map((each) => formatExtensionId(each.id)).join(", ")}.`,
			{ code: "EXTENSION_NOT_FOUND" },
		);
	}
	return found.filter((each) => wanted.some((id) => isSameExtensionId(each.id, id)));
}

/**
 * Format a source with the tag or commit it resolved to, for messages.
 */
function formatResolvedSource(source: InstallSource, tagName?: string, commitSha?: string): string {
	if (source.type === "github") {
		const base = formatGitHubLocator(source);
		if (commitSha) {
			return `${base}@${shortCommit(commitSha)}`;
		}
		return tagName ? `${base}@${tagName}` : base;
	}

	return formatInstallSource(source);
}

/**
 * Path of a local source as the install record holds it: relative to the project root,
 * `/`-separated and starting with `./`, when it lies inside the project, else absolute.
 */
function formatLocalRecordSource(projectDir: string, sourcePath: string): string {
	const absolute = path.resolve(sourcePath);
	const root = path.resolve(projectDir);
	if (!isInside(root, absolute)) {
		return absolute;
	}
	const relative = toRelativePosixPath(root, absolute);
	return relative === "" ? "." : `./${relative}`;
}

/**
 * Build the data of the install record of a source.
 *
 * `source` is `recordSource` when set, else the source as typed, with the tag it resolved to
 * when it has no ref. `ref` is the text after the last `@` of `source`.
 * A GitHub record always holds `track`, which states what the install fetched.
 * Any record holds `commit` when the full commit of the install is known.
 */
function sourceRecordData(
	source: InstallSource,
	context: {
		projectDir: string;
		recordSource?: string;
		sourceType?: SourceType;
		track: InstallTrack;
		tagName?: string;
		fromTag: boolean;
		commit?: string;
		isDirectory: boolean;
	},
): SourceRecordData {
	const commit = context.commit !== undefined ? { commit: context.commit } : {};
	if (source.type === "url") {
		return { source: context.recordSource ?? source.url, kind: "url", ...commit };
	}
	if (source.type === "local") {
		return {
			source: context.recordSource ?? formatLocalRecordSource(context.projectDir, source.path),
			kind: context.isDirectory ? "local-dir" : "local-archive",
			...commit,
		};
	}
	const { recorded, track } = githubRecordSource(source, context);
	const { ref } = splitSourceRef(recorded);
	return {
		source: recorded,
		kind: "github",
		...(ref !== undefined && { ref }),
		track,
		...commit,
		...(context.sourceType === "registry" && { quartoWizard: { sourceType: "registry" as const } }),
	};
}

/**
 * Source and update mode that the install record of a GitHub source names.
 * The mode is what the install fetched: a tag, the head of a branch, or one commit.
 * A record source keeps the mode of the install it updates.
 */
function githubRecordSource(
	source: Extract<InstallSource, { type: "github" }>,
	context: { recordSource?: string; track: InstallTrack; tagName?: string; fromTag: boolean },
): { recorded: string; track: InstallTrack } {
	if (context.recordSource !== undefined) {
		return { recorded: context.recordSource, track: context.track };
	}
	switch (source.version.type) {
		case "latest": {
			const base = formatGitHubLocator(source);
			if (context.fromTag && context.tagName) {
				return { recorded: `${base}@${context.tagName}`, track: "tag" };
			}
			return { recorded: base, track: "branch" };
		}
		case "commit":
			return { recorded: formatInstallSource(source), track: "commit" };
		default:
			// The shape of a ref only guesses its kind; the download says whether it was a tag.
			return { recorded: formatInstallSource(source), track: context.fromTag ? "tag" : "branch" };
	}
}

/**
 * Read the manifest of an installed copy, or null when it has none or it cannot be parsed.
 * A copy whose manifest cannot be parsed has no version, so an install replaces it.
 */
function readInstalledManifest(dir: string): ManifestReadResult | null {
	try {
		return readManifest(dir);
	} catch (error) {
		if (error instanceof ManifestError) {
			return null;
		}
		throw error;
	}
}

/**
 * Seven-character commit in lower case of an installed copy, or null when it is not known.
 *
 * The install record gives it first. A copy without a record gives the commit of its
 * Quarto Wizard 3 manifest source. A record that cannot be read gives none.
 */
function installedCommit(result: SourceRecordReadResult, installed: ExtensionManifest): string | null {
	if (result.status === "ok") {
		return recordedCommit(result.record);
	}
	return result.status === "absent" && installed.source ? extractCommitFromSource(installed.source) : null;
}

/**
 * Whether an install resolved to a commit, and the installed copy has another one.
 * A copy that names no commit counts as another one, unless the install follows a tag:
 * a tag names the version, so a same-version copy stays as it is.
 * Commits are compared on their first seven characters, without regard to case.
 * The commit of the install comes from the download resolution, which checked a commit ref before it downloaded it.
 */
function movesToAnotherCommit(
	installedRecord: SourceRecordReadResult,
	installed: ExtensionManifest,
	recordData: SourceRecordData,
): boolean {
	const incoming = recordedCommit(recordData);
	if (incoming === null) {
		return false;
	}
	const current = installedCommit(installedRecord, installed);
	return current === null ? recordedTrack(recordData) !== "tag" : current !== incoming;
}

/**
 * What an install does to the installed copy of one extension.
 * `untracked` is true when a copy without an install record is replaced.
 */
type Replacement = { action: "write"; untracked: boolean } | { action: "unchanged"; installed: ManifestReadResult };

/**
 * Decide whether an install writes the extension, with the rules of Quarto 2.
 *
 * Without `force`, a copy at the same version is left as it is, and a copy with local
 * changes is refused before anything is written.
 * An install that resolved to a commit other than the installed one is an update, whatever the versions.
 * With `replaceSameVersion`, a copy at the same version is replaced too, unless it has local changes.
 *
 * @throws LocalEditsError when the installed copy has local changes and `force` is not set
 */
function checkReplacement(
	targetDir: string,
	alreadyExists: boolean,
	extensionId: ExtensionId,
	incoming: ExtensionManifest,
	recordData: SourceRecordData,
	force: boolean,
	replaceSameVersion: boolean,
): Replacement {
	if (!alreadyExists) {
		return { action: "write", untracked: false };
	}
	const installedRecord = readSourceRecord(targetDir);
	if (force) {
		return { action: "write", untracked: installedRecord.status === "absent" };
	}
	const installed = readInstalledManifest(targetDir);
	if (
		installed &&
		!replaceSameVersion &&
		!movesToAnotherCommit(installedRecord, installed.manifest, recordData) &&
		compareInstallAction(installed.manifest.version || undefined, incoming.version || undefined) === "no-change"
	) {
		return { action: "unchanged", installed };
	}
	const state = getInstalledState(targetDir, installedRecord);
	if (state.kind === "modified") {
		throw new LocalEditsError(extensionId, state.edits);
	}
	return { action: "write", untracked: state.kind === "untracked" };
}

const GITATTRIBUTES_CONTENT = [
	"# Created by Quarto Wizard. Tells git to keep installed extension files",
	"# byte-for-byte as installed, without converting line endings. Each",
	"# extension's .quarto-source.yml records a hash of every file, and a",
	"# converted file would look like a local edit.",
	"#",
	"# You can edit this file. Quarto Wizard only creates it when it is missing.",
	"* -text",
	"",
].join("\n");

/**
 * Create `.gitattributes` in the `_extensions` folder when it is missing, as the q2 specification asks.
 *
 * `-text` stops git from converting line endings, for example under `core.autocrlf`, so the hashes of the
 * install records stay true. An existing file belongs to the user and is not changed.
 *
 * @param extensionsDir - The `_extensions` folder of the project
 */
async function ensureGitattributes(extensionsDir: string): Promise<void> {
	const file = path.join(extensionsDir, ".gitattributes");
	try {
		await fs.promises.writeFile(file, GITATTRIBUTES_CONTENT, { flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
			throw new ExtensionError(
				`The extension is installed, but Quarto Wizard could not create ${file}: ${getErrorMessage(error)}.`,
				{
					cause: error,
					suggestion: `Make ${extensionsDir} writable, or create ${file} with the line "* -text".`,
				},
			);
		}
	}
}

/**
 * Write an extension to disk, replacing the installed copy only once the new one is complete.
 *
 * Copies extension files to a sibling staging folder and writes the install record at the
 * top of it. Extensions embedded in the copied folder get no record of their own.
 * The manifest is left as the source had it.
 * The staging folder then takes the place of the target folder by rename, and the replaced
 * copy is removed last. If any step fails, the staging folder is removed and the replaced
 * copy is put back, so the project keeps the extension it had.
 *
 * @param sourceDir - Source directory containing the extension
 * @param targetDir - Destination directory for the extension
 * @param recordData - Data of the install record
 * @param previousKeys - Keys of the install record of the replaced copy, kept when Quarto Wizard does not own them
 * @returns List of files created, and the install record written
 */
async function writeExtensionToDisk(
	sourceDir: string,
	targetDir: string,
	recordData: SourceRecordData,
	previousKeys: Record<string, unknown> | undefined,
): Promise<{ filesCreated: string[]; record: SourceRecord }> {
	const parentDir = path.dirname(targetDir);
	await fs.promises.mkdir(parentDir, { recursive: true });
	// A sibling of the target, so that the final rename stays on one file system.
	// `mkdir` applies the umask, where `mkdtemp` would leave the installed folder readable by its owner only.
	const stagingDir = path.join(parentDir, `.${path.basename(targetDir)}.qw-${crypto.randomBytes(6).toString("hex")}`);
	await fs.promises.mkdir(stagingDir);
	const backupDir = `${stagingDir}.old`;
	let movedAside = false;
	try {
		const staged = await copyDirectory(sourceDir, stagingDir, isOperatingSystemFile);
		const record = writeSourceRecord(stagingDir, recordData, previousKeys);
		try {
			await fs.promises.rename(targetDir, backupDir);
			movedAside = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}
		await fs.promises.rename(stagingDir, targetDir);
		if (movedAside) {
			// The new copy is in place; a replaced copy that cannot be removed only costs disk space.
			// eslint-disable-next-line @typescript-eslint/no-empty-function
			await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
		}
		const filesCreated = staged.map((file) => path.join(targetDir, path.relative(stagingDir, file)));
		return { filesCreated, record };
	} catch (error) {
		// eslint-disable-next-line @typescript-eslint/no-empty-function
		await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
		if (movedAside) {
			try {
				await fs.promises.rename(backupDir, targetDir);
			} catch (restoreError) {
				throw new ExtensionError(
					`Failed to install into ${targetDir} (${getErrorMessage(error)}), and the previous copy could not be moved back (${getErrorMessage(restoreError)}).`,
					{ cause: error, suggestion: `Move ${backupDir} back to ${targetDir} by hand.` },
				);
			}
		}
		throw error;
	}
}

/**
 * What installing one extension would do, with nothing written.
 *
 * @throws ExtensionError when the manifest of the extension cannot be read, as `planExtensionInstall` does
 */
async function dryRunInstall(
	extension: DiscoveredExtension,
	projectDir: string,
	source: string,
): Promise<InstallResult> {
	const manifestResult = readManifest(extension.path);
	if (!manifestResult) {
		throw new ExtensionError("Failed to read extension manifest");
	}
	const directory = getExtensionInstallPath(projectDir, extension.id);
	return {
		success: true,
		extension: {
			id: extension.id,
			manifest: manifestResult.manifest,
			manifestPath: path.join(directory, manifestResult.filename),
			directory,
			...NO_SOURCE_RECORD,
		},
		filesCreated: [],
		source,
		dryRun: true,
		wouldCreate: await collectExtensionFiles(extension.path),
		alreadyExists: await pathExists(directory),
	};
}

/**
 * Collect extension files for dry-run preview.
 * Returns relative paths that would be created.
 */
async function collectExtensionFiles(sourceDir: string): Promise<string[]> {
	const absolutePaths = await collectFiles(sourceDir);
	return absolutePaths
		.filter((p) => !isOperatingSystemFile(toRelativePosixPath(sourceDir, p)))
		.map((p) => path.relative(sourceDir, p));
}

/**
 * An extension checked for installation, before anything is written.
 */
export interface ExtensionInstallPlan {
	/** Discovered extension with path and pre-computed ID. */
	extension: DiscoveredExtension;
	/** Manifest of the extension to install. */
	manifestResult: ManifestReadResult;
	/** Folder the extension is installed to. */
	targetDir: string;
	/** The `_extensions` folder of the project. */
	extensionsDir: string;
	/** Whether a copy is installed in `targetDir`. */
	alreadyExists: boolean;
	/** What the install does to the installed copy. */
	replacement: Replacement;
	/** Set when `confirmLocalEdits` accepted the replacement, so `confirmOverwrite` is not asked again. */
	confirmedReplacement?: boolean;
}

/**
 * Check one extension for installation without writing anything.
 *
 * Plan every extension of a source before writing the first one, so that a refusal leaves the project as it was.
 *
 * @param extension - Discovered extension with path and pre-computed ID
 * @param projectDir - Project directory to install to
 * @param recordData - Data of the install record to write
 * @param force - Whether to replace an installed copy that has local changes or is at the same version
 * @param replaceSameVersion - Whether to replace an installed copy at the same version that has no local changes
 * @returns The plan to pass to `installPlannedExtension`
 * @throws LocalEditsError when the installed copy has local changes and `force` is not set
 */
export async function planExtensionInstall(
	extension: DiscoveredExtension,
	projectDir: string,
	recordData: SourceRecordData,
	force: boolean,
	replaceSameVersion: boolean,
): Promise<ExtensionInstallPlan> {
	const manifestResult = readManifest(extension.path);

	if (!manifestResult) {
		throw new ExtensionError("Failed to read extension manifest");
	}

	const targetDir = getExtensionInstallPath(projectDir, extension.id);
	const alreadyExists = await pathExists(targetDir);
	const replacement = checkReplacement(
		targetDir,
		alreadyExists,
		extension.id,
		manifestResult.manifest,
		recordData,
		force,
		replaceSameVersion,
	);
	return {
		extension,
		manifestResult,
		targetDir,
		extensionsDir: getExtensionsDir(projectDir),
		alreadyExists,
		replacement,
	};
}

/**
 * Check every extension of a selection for installation without writing anything.
 *
 * The extensions with local changes are collected, and `confirmLocalEdits` is asked once about all of them.
 *
 * @param extensions - The selected extensions, in the order to install them
 * @param projectDir - Project directory to install to
 * @param recordData - Data of the install record to write
 * @param force - Whether to replace installed copies that have local changes or are at the same version
 * @param replaceSameVersion - Whether to replace installed copies at the same version that have no local changes
 * @param confirmLocalEdits - Asked once before copies with local changes are replaced, instead of refusing them
 * @returns The plans, in the order of `extensions`
 * @throws LocalEditsError for the first edited copy, when neither `force` nor `confirmLocalEdits` is set
 * @throws CancellationError when `confirmLocalEdits` refuses
 */
export async function planExtensionInstalls(
	extensions: readonly DiscoveredExtension[],
	projectDir: string,
	recordData: SourceRecordData,
	force: boolean,
	replaceSameVersion: boolean,
	confirmLocalEdits?: ConfirmLocalEditsCallback,
): Promise<ExtensionInstallPlan[]> {
	const checked: (ExtensionInstallPlan | LocalEditsError)[] = [];
	for (const extension of extensions) {
		try {
			checked.push(await planExtensionInstall(extension, projectDir, recordData, force, replaceSameVersion));
		} catch (error) {
			if (!(error instanceof LocalEditsError) || !confirmLocalEdits) {
				throw error;
			}
			checked.push(error);
		}
	}
	const edited = checked.filter((each) => each instanceof LocalEditsError);
	if (edited.length > 0 && confirmLocalEdits) {
		if (!(await confirmLocalEdits(edited.map((error) => ({ id: error.extensionId, edits: error.edits }))))) {
			throw new CancellationError();
		}
	}
	const plans: ExtensionInstallPlan[] = [];
	for (const [index, each] of checked.entries()) {
		if (each instanceof LocalEditsError) {
			const plan = await planExtensionInstall(extensions[index], projectDir, recordData, true, replaceSameVersion);
			plans.push({ ...plan, confirmedReplacement: true });
		} else {
			plans.push(each);
		}
	}
	return plans;
}

/**
 * Refuse to replace an installed copy with a source that is, holds or lies inside that copy.
 * The replacement removes the installed folder, so such a source would be removed too,
 * and a source that holds it would be copied into its own staging folder.
 * Both paths are resolved with `realpath`, so a symbolic link cannot hide the overlap.
 */
async function assertSourceIsOutsideTarget(sourcePath: string, targetDir: string, id: ExtensionId): Promise<void> {
	const [source, target] = await Promise.all([fs.promises.realpath(sourcePath), fs.promises.realpath(targetDir)]);
	if (isInside(source, target) || isInside(target, source)) {
		throw new ExtensionError(
			`Cannot replace ${formatExtensionId(id)} with itself: the source ${sourcePath} is the installed folder, or holds it.`,
			{
				suggestion:
					"Install from a copy of the extension that is outside the project, or run the command in another folder.",
			},
		);
	}
}

/**
 * Install an extension as its plan says.
 *
 * @param plan - Plan from `planExtensionInstall`
 * @param recordData - Data of the install record to write
 * @param onProgress - Progress callback
 * @param confirmOverwrite - Callback to confirm overwrite when extension exists
 * @returns Installation result
 */
export async function installPlannedExtension(
	plan: ExtensionInstallPlan,
	recordData: SourceRecordData,
	onProgress?: InstallProgressCallback,
	confirmOverwrite?: ConfirmOverwriteCallback,
): Promise<InstallResult> {
	const { extension, manifestResult, targetDir, alreadyExists, replacement, confirmedReplacement } = plan;
	const extensionId: ExtensionId = extension.id;

	if (replacement.action === "unchanged") {
		return {
			success: true,
			unchanged: true,
			extension: toInstalledExtension(
				extensionId,
				replacement.installed.manifest,
				path.join(targetDir, replacement.installed.filename),
				targetDir,
			),
			filesCreated: [],
			source: recordData.source,
			recordData,
			alreadyExists: true,
		};
	}

	let previousKeys: Record<string, unknown> | undefined;
	if (alreadyExists) {
		// If confirmOverwrite callback is provided, ask for confirmation
		if (confirmOverwrite && !confirmedReplacement) {
			const proceed = await confirmOverwrite(extension);
			if (!proceed) {
				// User cancelled overwrite
				return {
					success: false,
					cancelled: true,
					extension: {
						id: extensionId,
						manifest: manifestResult.manifest,
						manifestPath: path.join(targetDir, manifestResult.filename),
						directory: targetDir,
						...NO_SOURCE_RECORD,
					},
					filesCreated: [],
					source: recordData.source,
					alreadyExists: true,
				};
			}
		}
		await assertSourceIsOutsideTarget(extension.path, targetDir, extensionId);
		previousKeys = readSourceRecordKeys(targetDir);
	}

	onProgress?.({ phase: "installing", message: `Installing ${formatExtensionId(extensionId)}...` });

	const { filesCreated, record } = await writeExtensionToDisk(extension.path, targetDir, recordData, previousKeys);
	await ensureGitattributes(plan.extensionsDir);
	const installed = toInstalledExtension(
		extensionId,
		manifestResult.manifest,
		path.join(targetDir, manifestResult.filename),
		targetDir,
		{ status: "ok", record },
	);

	return {
		success: true,
		extension: installed,
		filesCreated,
		source: recordData.source,
		sourceType: installed.manifest.sourceType,
		recordData,
		...(replacement.untracked && { replacedUntracked: true }),
	};
}
