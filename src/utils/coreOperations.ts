import * as vscode from "vscode";
import {
	install,
	remove,
	removeMultiple,
	use,
	useBrand,
	parseInstallSource,
	formatInstallSource,
	parseExtensionId,
	createAuthConfig,
	CancellationError,
	LocalEditsError,
	formatLocalEdit,
	isCancellationError,
	pluralise,
	type UseResult,
	type UseBrandResult,
	type UseBrandOptions,
	type FileSelectionCallback,
	type SelectTargetSubdirCallback,
	type AuthConfig,
	type SourceType,
	type DiscoveredExtension,
	type ExtensionManifest,
	type LocalEdit,
	type EditedExtension,
	type ConfirmLocalEditsCallback,
	type RemoveResult,
	type ExtensionId,
	type InstallTarget,
	type InstallTrack,
	getErrorMessage,
} from "@quarto-wizard/core";
import { logMessage } from "./log";
import { withAbortSignal } from "./cancellation";
import { handleAuthError, GITHUB_SCOPES, usesEnvironmentToken, type HandleAuthErrorOptions } from "./auth";
import { formatExtensionId, resolveLocalSourcePath } from "./extensions";
import { getQuartoVersionInfo } from "../services/quartoVersion";
import { validateQuartoRequirement } from "./versionValidation";
import { showExtensionSelectionQuickPick } from "../ui/extensionSelectionQuickPick";

type ParsedInstallSource = ReturnType<typeof parseInstallSource>;

/**
 * Extensions that an install wrote or failed to write besides the one it was asked for.
 */
export interface AdditionalInstalls {
	/** Additional extensions that were written; unchanged ones are left out. */
	additionalInstalled: ExtensionId[];
	/** Additional extensions that failed to install. */
	additionalFailed: ExtensionId[];
}

/**
 * What {@link installQuartoExtension} did.
 * `local-edits` occurs only with `localEdits: "skip"`.
 */
export type InstallStatus =
	| ({ status: "installed"; id: ExtensionId; version: string; replacedUntracked: boolean } & AdditionalInstalls)
	| ({ status: "unchanged"; id: ExtensionId; version: string } & AdditionalInstalls)
	| { status: "local-edits"; id: ExtensionId; edits: LocalEdit[] }
	| { status: "cancelled" }
	| { status: "failed" };

/**
 * What {@link useQuartoExtension} did.
 */
export type UseStatus = { status: "used"; result: UseResult } | { status: "cancelled" } | { status: "failed" };

/**
 * Optional parameters for {@link installQuartoExtension}.
 */
export interface InstallOptions {
	auth?: AuthConfig;
	sourceDisplay?: string;
	skipOverwritePrompt?: boolean;
	cancellationToken?: vscode.CancellationToken;
	sourceType?: SourceType;
	/**
	 * Extension context used by the reactive private-repo 404 dialog to persist
	 * the session opt-in flag. Required when `offerSessionOnNotFound` is true.
	 */
	context?: vscode.ExtensionContext;
	/**
	 * When true, a 404/"not found" on an attempt that used no auth triggers a
	 * "may be private, sign in?" dialog. Only the explicit GitHub install
	 * entry points should set this.
	 */
	offerSessionOnNotFound?: boolean;
	/**
	 * The extension that an update replaces.
	 * When set, only that extension of the source is installed and no selection quick pick opens.
	 */
	expectedExtensionId?: ExtensionId;
	/**
	 * What to do when the installed copy has local changes.
	 * "ask" (the default) opens a dialog that offers Replace anyway.
	 * "skip" replaces nothing, opens no dialog and returns the `local-edits` status.
	 */
	localEdits?: "ask" | "skip";
	/**
	 * Replace the installed copy even when it is at the same version, as an update and a reinstall do.
	 * A copy with local changes is still handled as `localEdits` says.
	 */
	replaceSameVersion?: boolean;
}

/**
 * Optional parameters for {@link useQuartoExtension}.
 */
export interface UseOptions {
	selectFiles?: FileSelectionCallback;
	selectTargetSubdir?: SelectTargetSubdirCallback;
	auth?: AuthConfig;
	sourceDisplay?: string;
	cancellationToken?: vscode.CancellationToken;
	sourceType?: SourceType;
	/**
	 * Extension context used by the reactive private-repo 404 dialog to persist
	 * the session opt-in flag. Required when `offerSessionOnNotFound` is true.
	 */
	context?: vscode.ExtensionContext;
	/**
	 * When true, a 404/"not found" on an attempt that used no auth triggers a
	 * "may be private, sign in?" dialog. Only the explicit GitHub use-template
	 * entry points should set this.
	 */
	offerSessionOnNotFound?: boolean;
}

/**
 * Optional parameters for {@link useQuartoBrand}.
 */
export interface BrandOptions {
	auth?: AuthConfig;
	sourceDisplay?: string;
	cancellationToken?: vscode.CancellationToken;
	/**
	 * Extension context used to persist the session opt-in flag when the user signs in after a refused download.
	 */
	context?: vscode.ExtensionContext;
}

/**
 * Wraps an async callback with a cancellation check that runs before the callback is invoked.
 * Returns the original callback if no cancellation token is provided.
 */
function wrapWithCancellation<TArgs extends unknown[], TResult>(
	fn: (...args: TArgs) => Promise<TResult>,
	cancellationToken: vscode.CancellationToken | undefined,
	cancelledValue: TResult,
): (...args: TArgs) => Promise<TResult> {
	if (!cancellationToken) {
		return fn;
	}
	return async (...args: TArgs) => {
		if (cancellationToken.isCancellationRequested) {
			logMessage(`Callback skipped: operation cancelled by the user.`, "debug");
			return cancelledValue;
		}
		return fn(...args);
	};
}

/**
 * Obtains a fresh GitHub auth config from the current session.
 */
async function getFreshAuth(): Promise<AuthConfig> {
	const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, { silent: true });
	return session ? createAuthConfig({ githubToken: session.accessToken }) : createAuthConfig();
}

/**
 * Handles the retry-after-authentication pattern.
 * If the error triggers a successful auth flow, retries the operation with fresh credentials.
 *
 * @param prefix - Log prefix for messages.
 * @param error - The caught error.
 * @param flags - Forwarded to {@link handleAuthError}.
 * @param cancellationToken - Optional cancellation token.
 * @param retryFn - The operation to retry, receiving fresh auth.
 * @param fallbackValue - Value to return when retry is not attempted or fails.
 * @param cancelledValue - Value to return when the user cancels before or during the retry.
 * @returns The result of the retry, or the fallback value.
 */
async function retryWithFreshAuth<T>(
	prefix: string,
	error: unknown,
	flags: HandleAuthErrorOptions,
	cancellationToken: vscode.CancellationToken | undefined,
	retryFn: (freshAuth: AuthConfig) => Promise<T>,
	fallbackValue: T,
	cancelledValue: T,
): Promise<T> {
	const signedIn = await handleAuthError(prefix, error, flags);
	if (cancellationToken?.isCancellationRequested) {
		logMessage(`${prefix} Operation cancelled by the user.`, "info");
		return cancelledValue;
	}
	if (!signedIn) {
		return fallbackValue;
	}
	logMessage(`${prefix} Retrying after successful authentication.`, "info");
	try {
		const freshAuth = await getFreshAuth();
		return await retryFn(freshAuth);
	} catch (retryError) {
		if (isCancellationError(retryError)) {
			logMessage(`${prefix} Operation cancelled by the user.`, "info");
			return cancelledValue;
		}
		logMessage(`${prefix} Retry failed: ${getErrorMessage(retryError)}.`, "error");
		return fallbackValue;
	}
}

/**
 * Parses source, runs the operation, and retries with fresh auth on failure.
 */
async function runWithParsedSourceAndAuthRetry<T>(
	sourceInput: string | ParsedInstallSource,
	initialAuth: AuthConfig | undefined,
	prefix: string,
	cancellationToken: vscode.CancellationToken | undefined,
	run: (source: ParsedInstallSource, authConfig?: AuthConfig) => Promise<T>,
	fallbackValue: T,
	cancelledValue: T,
	retryFlags: Omit<HandleAuthErrorOptions, "hadAuth" | "environmentToken"> = {},
): Promise<T> {
	const parse = () => (typeof sourceInput === "string" ? parseInstallSource(sourceInput) : sourceInput);
	try {
		const source = parse();
		return await run(source, initialAuth);
	} catch (error) {
		if (isCancellationError(error)) {
			logMessage(`${prefix} Operation cancelled by the user.`, "info");
			return cancelledValue;
		}
		logMessage(`${prefix} Error: ${getErrorMessage(error)}.`, "error");
		const flags: HandleAuthErrorOptions = {
			...retryFlags,
			hadAuth: Boolean(initialAuth?.githubToken),
			environmentToken: usesEnvironmentToken(initialAuth),
		};
		return retryWithFreshAuth(
			prefix,
			error,
			flags,
			cancellationToken,
			async (freshAuth) => run(parse(), freshAuth),
			fallbackValue,
			cancelledValue,
		);
	}
}

/**
 * Creates a callback for confirming extension overwrite.
 *
 * @param prefix - Log prefix for messages
 * @param skipPrompt - If true, return true without prompting
 * @returns Callback function
 */
function createConfirmOverwriteCallback(
	prefix: string,
	skipPrompt: boolean,
): (extension: DiscoveredExtension) => Promise<boolean> {
	return async (extension: DiscoveredExtension): Promise<boolean> => {
		if (skipPrompt) {
			return true;
		}
		const extId = formatExtensionId(extension.id);
		const action = await vscode.window.showWarningMessage(
			`Extension "${extId}" already exists. Overwrite?`,
			{ modal: true },
			"Overwrite",
		);
		if (action !== "Overwrite") {
			logMessage(`${prefix} Installation cancelled - extension already exists.`, "info");
			return false;
		}
		return true;
	};
}

const MAX_LISTED_EDITS = 10;

/**
 * Writes the files that differ from the install record, at most ten, then the number of the others.
 *
 * @param edits - Differences found in an installed extension
 * @returns For example "a.lua (modified), b.lua (added) and 3 more"
 */
export function formatLocalEdits(edits: readonly LocalEdit[]): string {
	const listed = edits.slice(0, MAX_LISTED_EDITS).map(formatLocalEdit);
	const rest = edits.length - listed.length;
	return rest > 0 ? `${listed.join(", ")} and ${rest} more` : listed.join(", ");
}

/**
 * Writes the files of several extensions, grouped by extension, at most ten files in all.
 */
function formatEditedExtensions(edited: readonly EditedExtension[]): string {
	if (edited.length === 1) {
		return formatLocalEdits(edited[0].edits);
	}
	let room = MAX_LISTED_EDITS;
	const groups: string[] = [];
	for (const { id, edits } of edited) {
		const listed = edits.slice(0, room);
		room -= listed.length;
		if (listed.length > 0) {
			groups.push(`${formatExtensionId(id)}: ${listed.map(formatLocalEdit).join(", ")}`);
		}
	}
	const rest = edited.reduce((total, { edits }) => total + edits.length, 0) - MAX_LISTED_EDITS;
	return rest > 0 ? `${groups.join("; ")} and ${rest} more` : groups.join("; ");
}

/**
 * Asks whether to replace extensions that have local changes.
 *
 * @param prefix - Log prefix for messages
 * @param edited - The extensions with local changes
 * @returns True when the user chose Replace anyway
 */
async function confirmReplaceLocalEdits(prefix: string, edited: readonly EditedExtension[]): Promise<boolean> {
	const names = edited.map(({ id }) => formatExtensionId(id)).join(", ");
	const action = await vscode.window.showWarningMessage(
		`${names} ${edited.length === 1 ? "has" : "have"} local changes that a reinstall would remove: ${formatEditedExtensions(edited)}.`,
		{ modal: true },
		"Replace anyway",
		"Cancel",
	);
	if (action !== "Replace anyway") {
		logMessage(`${prefix} Installation cancelled - extension has local changes.`, "info");
		return false;
	}
	logMessage(`${prefix} User chose to replace the extension despite local changes.`, "info");
	return true;
}

/**
 * Creates the callback that core calls once with every extension of the run that has local changes.
 *
 * @param prefix - Log prefix for messages
 * @param cancellationToken - When cancelled before or during the dialog, the callback refuses
 * @returns The callback for `confirmLocalEdits`
 */
function createConfirmLocalEditsCallback(
	prefix: string,
	cancellationToken: vscode.CancellationToken | undefined,
): ConfirmLocalEditsCallback {
	return wrapWithCancellation(
		async (edited: readonly EditedExtension[]) =>
			(await confirmReplaceLocalEdits(prefix, edited)) && !cancellationToken?.isCancellationRequested,
		cancellationToken,
		false,
	);
}

/**
 * Creates a callback for validating Quarto version requirements.
 * A requirement that the user accepted is not asked again by the same callback.
 *
 * @param prefix - Log prefix for messages
 * @returns Callback function
 */
function createValidateQuartoVersionCallback(
	prefix: string,
): (required: string, manifest: ExtensionManifest) => Promise<boolean> {
	const accepted = new Set<string>();
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	return async (required: string, _manifest: ExtensionManifest): Promise<boolean> => {
		if (accepted.has(required)) {
			return true;
		}
		const quartoInfo = await getQuartoVersionInfo();
		const validation = validateQuartoRequirement(required, quartoInfo.version);

		if (!validation.valid) {
			logMessage(`${prefix} Version requirement not met: ${validation.message}.`, "warn");

			const action = await vscode.window.showWarningMessage(
				`${validation.message}`,
				{ modal: true, detail: "The extension may not work correctly with your current Quarto version." },
				"Install Anyway",
			);

			if (action !== "Install Anyway") {
				logMessage(`${prefix} Installation cancelled by user due to version mismatch.`, "info");
				return false;
			}

			logMessage(`${prefix} User chose to install despite version mismatch.`, "info");
			accepted.add(required);
		}
		return true;
	};
}

/**
 * Update mode that a new install follows, from the `quartoWizard.install.updateSource` setting.
 * Update, Reinstall and Change Update Source name their mode and never read it.
 *
 * @param workspaceFolder - The workspace folder whose setting applies.
 * @returns `branch` for `defaultBranch`, otherwise `tag`.
 */
export function configuredInstallTrack(workspaceFolder: string): InstallTrack {
	const configured = vscode.workspace
		.getConfiguration("quartoWizard.install", vscode.Uri.file(workspaceFolder))
		.get<string>("updateSource");
	return configured === "defaultBranch" ? "branch" : "tag";
}

/**
 * Installs a Quarto extension using the core library.
 * Uses single-pass installation with interactive callbacks for overwrite and version validation.
 *
 * @param extension - The source to install (e.g., "owner/repo" or "owner/repo@version"), or a target that core
 * computed, which also says what to write in the install record and what updates follow.
 * @param workspaceFolder - The workspace folder path.
 * @param options - Optional installation parameters.
 * @returns What the install did. The function shows no result message; the caller reports the status.
 */
export async function installQuartoExtension(
	extension: string | InstallTarget,
	workspaceFolder: string,
	options: InstallOptions = {},
): Promise<InstallStatus> {
	const {
		auth,
		sourceDisplay,
		skipOverwritePrompt,
		cancellationToken,
		sourceType,
		context,
		offerSessionOnNotFound,
		expectedExtensionId,
		localEdits = "ask",
		replaceSameVersion = false,
	} = options;
	const target = typeof extension === "string" ? undefined : extension;
	const track = target?.track ?? configuredInstallTrack(workspaceFolder);

	const prefix = `[${sourceDisplay ?? (target ? formatInstallSource(target.source) : extension)}]`;
	logMessage(`${prefix} Installing ...`, "info");

	if (!workspaceFolder) {
		logMessage(`${prefix} No workspace folder specified.`, "error");
		return { status: "failed" };
	}

	const selectExtension = wrapWithCancellation(showExtensionSelectionQuickPick, cancellationToken, null);
	let resolvedSource: string | ParsedInstallSource;
	if (typeof extension !== "string") {
		resolvedSource = extension.source;
	} else {
		resolvedSource = sourceType === "local" ? resolveLocalSourcePath(extension, workspaceFolder) : extension;
	}

	const doInstall = async (
		source: ParsedInstallSource,
		signal: AbortSignal,
		authConfig?: AuthConfig,
	): Promise<InstallStatus> => {
		let result;
		try {
			result = await install(source, {
				signal,
				projectDir: workspaceFolder,
				auth: authConfig,
				sourceType,
				selectExtension,
				expectedExtensionId,
				recordSource: target?.recordSource,
				track,
				replaceSameVersion,
				confirmLocalEdits:
					localEdits === "ask" ? createConfirmLocalEditsCallback(prefix, cancellationToken) : undefined,
				confirmOverwrite: createConfirmOverwriteCallback(prefix, skipOverwritePrompt ?? false),
				validateQuartoVersion: createValidateQuartoVersionCallback(prefix),
				onProgress: (progress) => {
					logMessage(`${prefix} [${progress.phase}] ${progress.message}`, "debug");
				},
			});
		} catch (error) {
			if (!(error instanceof LocalEditsError)) {
				throw error;
			}
			return { status: "local-edits", id: error.extensionId, edits: error.edits };
		}

		if (result.cancelled) {
			logMessage(`${prefix} Installation cancelled by user.`, "info");
			return { status: "cancelled" };
		}
		if (!result.success) {
			logMessage(`${prefix} Failed to install.`, "error");
			return { status: "failed" };
		}

		const id = result.extension.id;
		const version = result.extension.manifest.version;
		const additional: AdditionalInstalls = {
			additionalInstalled: (result.additionalInstalls ?? [])
				.filter((installed) => !installed.unchanged)
				.map((installed) => installed.extension.id),
			additionalFailed: (result.additionalInstallFailures ?? []).map((failure) => failure.extensionId),
		};
		const wroteSomething = !result.unchanged || additional.additionalInstalled.length > 0;

		if (result.unchanged) {
			logMessage(`${prefix} Already at version ${version}, nothing written.`, "info");
		}
		if (result.replacedUntracked) {
			logMessage(`${prefix} Replaced a copy that had no install record.`, "info");
		}
		if (additional.additionalFailed.length > 0) {
			const failed = additional.additionalFailed.map(formatExtensionId).join(", ");
			logMessage(
				`${prefix} ${result.unchanged ? "Failed" : "Installed, but failed"} to install ${pluralise(additional.additionalFailed.length, "additional extension")}: ${failed}.`,
				"warn",
			);
		} else if (!result.unchanged) {
			logMessage(`${prefix} Successfully installed.`, "info");
		}
		if (additional.additionalInstalled.length > 0) {
			const names = additional.additionalInstalled.map(formatExtensionId).join(", ");
			logMessage(
				`${prefix} Also installed ${pluralise(additional.additionalInstalled.length, "additional extension")}: ${names}.`,
				"info",
			);
		}
		if (wroteSomething) {
			void vscode.commands.executeCommand("quartoWizard.extensionsInstalled.refresh");
		}

		return result.unchanged
			? { status: "unchanged", id, version, ...additional }
			: { status: "installed", id, version, replacedUntracked: result.replacedUntracked === true, ...additional };
	};

	return withAbortSignal(cancellationToken, (signal) =>
		runWithParsedSourceAndAuthRetry<InstallStatus>(
			resolvedSource,
			auth,
			prefix,
			cancellationToken,
			(source, authConfig) => doInstall(source, signal, authConfig),
			{ status: "failed" },
			{ status: "cancelled" },
			{
				context,
				offerSessionOnNotFound,
			},
		),
	);
}

/**
 * Removes a Quarto extension using the core library.
 *
 * @param {string} extension - The name of the extension to remove (e.g., "owner/name").
 * @param {string} workspaceFolder - The workspace folder path.
 * @returns {Promise<boolean>} - A promise that resolves to true if the extension is removed successfully, otherwise false.
 */
export async function removeQuartoExtension(extension: string, workspaceFolder: string): Promise<boolean> {
	const prefix = `[${extension}]`;
	logMessage(`${prefix} Removing ...`, "info");

	if (!workspaceFolder) {
		logMessage(`${prefix} No workspace folder specified.`, "error");
		return false;
	}

	try {
		const extensionId = parseExtensionId(extension);

		const result = await remove(extensionId, {
			projectDir: workspaceFolder,
			cleanupEmpty: true,
		});

		if (result.success) {
			logMessage(`${prefix} Successfully removed.`, "info");
			void vscode.commands.executeCommand("quartoWizard.extensionsInstalled.refresh");
			return true;
		} else {
			logMessage(`${prefix} Failed to remove.`, "error");
			return false;
		}
	} catch (error) {
		logMessage(`${prefix} Error: ${getErrorMessage(error)}.`, "error");
		return false;
	}
}

/**
 * Batch removal result for tracking success/failure.
 */
export interface BatchRemoveResult {
	successCount: number;
	failedExtensions: string[];
}

/**
 * Removes multiple Quarto extensions using the core library.
 *
 * @param extensions - Array of extension names to remove (e.g., "owner/name").
 * @param workspaceFolder - The workspace folder path.
 * @returns A promise that resolves to the batch remove result.
 */
export async function removeQuartoExtensions(
	extensions: string[],
	workspaceFolder: string,
): Promise<BatchRemoveResult> {
	const prefix = `[batch-remove]`;
	logMessage(`${prefix} Removing ${pluralise(extensions.length, "extension")}: ${extensions.join(", ")}.`, "info");

	if (!workspaceFolder) {
		logMessage(`${prefix} No workspace folder specified.`, "error");
		return { successCount: 0, failedExtensions: extensions };
	}

	try {
		const extensionIds = extensions.map((ext) => parseExtensionId(ext));

		const results = await removeMultiple(extensionIds, {
			projectDir: workspaceFolder,
			cleanupEmpty: true,
		});

		const isRemoveError = (
			r: RemoveResult | { extensionId: ExtensionId; error: string },
		): r is { extensionId: ExtensionId; error: string } => "error" in r;

		const successCount = results.filter((r) => !isRemoveError(r) && r.success).length;
		const failedExtensions = results.filter(isRemoveError).map((r) => formatExtensionId(r.extensionId));

		if (successCount > 0) {
			logMessage(`${prefix} Successfully removed ${pluralise(successCount, "extension")}.`, "info");
		}
		if (failedExtensions.length > 0) {
			logMessage(`${prefix} Failed to remove: ${failedExtensions.join(", ")}.`, "error");
		}

		void vscode.commands.executeCommand("quartoWizard.extensionsInstalled.refresh");

		return { successCount, failedExtensions };
	} catch (error) {
		logMessage(`${prefix} Error: ${getErrorMessage(error)}.`, "error");
		return { successCount: 0, failedExtensions: extensions };
	}
}

/**
 * Callback to confirm overwriting existing extensions.
 * Shows a VS Code dialog for each extension that already exists.
 *
 * @param extensions - Extensions that already exist in the project.
 * @returns Extensions to overwrite, or null to cancel.
 */
async function showExtensionOverwriteConfirmation(
	extensions: DiscoveredExtension[],
): Promise<DiscoveredExtension[] | null> {
	if (extensions.length === 0) {
		return [];
	}

	const extNames = extensions.map((ext) => formatExtensionId(ext.id)).join(", ");

	const message =
		extensions.length === 1
			? `Extension "${extNames}" already exists. Overwrite?`
			: `${extensions.length} extensions already exist: ${extNames}. Overwrite all?`;

	const action = await vscode.window.showWarningMessage(message, { modal: true }, "Overwrite", "Skip");

	if (action === "Overwrite") {
		return extensions;
	} else if (action === "Skip") {
		return [];
	}
	// User cancelled (dismissed the dialog)
	return null;
}

/**
 * Uses a Quarto template extension: installs it and copies template files to the project.
 *
 * The flow is:
 * 1. File selection dialog (which files to copy from template).
 * 2. Extension selection dialog (if source contains multiple extensions).
 * 3. Overwrite confirmation (for extensions that already exist).
 * 4. Install selected extensions and copy selected files.
 *
 * @param extension - The name of the extension to use (e.g., "owner/repo" or "owner/repo@version").
 * @param workspaceFolder - The workspace folder path.
 * @param options - Optional use parameters.
 * @returns What the template use did. The function shows no result message; the caller reports the status.
 */
export async function useQuartoExtension(
	extension: string,
	workspaceFolder: string,
	options: UseOptions = {},
): Promise<UseStatus> {
	const {
		selectFiles,
		selectTargetSubdir,
		auth,
		sourceDisplay,
		cancellationToken,
		sourceType,
		context,
		offerSessionOnNotFound,
	} = options;
	const prefix = `[${sourceDisplay ?? extension}]`;
	logMessage(`${prefix} Using template ...`, "info");

	if (!workspaceFolder) {
		logMessage(`${prefix} No workspace folder specified.`, "error");
		return { status: "failed" };
	}

	const doUse = async (
		source: ParsedInstallSource,
		signal: AbortSignal,
		authConfig?: AuthConfig,
	): Promise<UseStatus> => {
		const result = await use(source, {
			signal,
			projectDir: workspaceFolder,
			selectFiles: selectFiles ? wrapWithCancellation(selectFiles, cancellationToken, null) : undefined,
			selectTargetSubdir: selectTargetSubdir
				? wrapWithCancellation(selectTargetSubdir, cancellationToken, undefined)
				: undefined,
			selectFilesFirst: true,
			selectExtension: wrapWithCancellation(showExtensionSelectionQuickPick, cancellationToken, null),
			confirmExtensionOverwrite: showExtensionOverwriteConfirmation,
			confirmLocalEdits: createConfirmLocalEditsCallback(prefix, cancellationToken),
			validateQuartoVersion: createValidateQuartoVersionCallback(prefix),
			auth: authConfig,
			sourceType,
			track: configuredInstallTrack(workspaceFolder),
			onProgress: (progress) => {
				if (progress.file) {
					logMessage(`${prefix} [${progress.phase}] ${progress.message} (${progress.file})`, "debug");
				} else {
					logMessage(`${prefix} [${progress.phase}] ${progress.message}`, "debug");
				}
			},
		});

		if (result.cancelled) {
			logMessage(`${prefix} Template usage cancelled by user.`, "info");
			return { status: "cancelled" };
		}

		if (result.install.success) {
			logMessage(`${prefix} Successfully installed template.`, "info");

			if (result.templateFiles.length > 0) {
				logMessage(`${prefix} Copied ${pluralise(result.templateFiles.length, "template file")}:`, "info");
				result.templateFiles.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
			}

			if (result.skippedFiles.length > 0) {
				logMessage(`${prefix} Skipped ${pluralise(result.skippedFiles.length, "existing file")}:`, "info");
				result.skippedFiles.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
			}

			void vscode.commands.executeCommand("quartoWizard.extensionsInstalled.refresh");
			return { status: "used", result };
		} else {
			logMessage(`${prefix} Failed to use template.`, "error");
			return { status: "failed" };
		}
	};

	return withAbortSignal(cancellationToken, (signal) =>
		runWithParsedSourceAndAuthRetry<UseStatus>(
			extension,
			auth,
			prefix,
			cancellationToken,
			(source, authConfig) => doUse(source, signal, authConfig),
			{ status: "failed" },
			{ status: "cancelled" },
			{ context, offerSessionOnNotFound },
		),
	);
}

/**
 * Downloads and applies a Quarto brand to the project's _brand/ directory.
 *
 * @param source - Brand source (e.g., "owner/repo" or local path).
 * @param workspaceFolder - The workspace folder path.
 * @param options - Optional parameters.
 * @returns Brand result, or null on failure.
 */
export async function useQuartoBrand(
	source: string,
	workspaceFolder: string,
	options: BrandOptions = {},
): Promise<UseBrandResult | null> {
	const { auth, sourceDisplay, cancellationToken, context } = options;
	const prefix = `[${sourceDisplay ?? source}]`;
	logMessage(`${prefix} Applying brand ...`, "info");

	if (!workspaceFolder) {
		logMessage(`${prefix} No workspace folder specified.`, "error");
		return null;
	}

	// Interactive callbacks (confirmOverwrite, cleanupExtra) throw CancellationError
	// when the token fires so that useBrand aborts cleanly before any destructive
	// action. The onProgress callback only logs; throwing from it could interrupt a
	// file copy mid-write and leave _brand/ in a partially-written state.
	const brandOptions: UseBrandOptions = {
		projectDir: workspaceFolder,
		auth,
		confirmOverwrite: async (files: string[]) => {
			if (cancellationToken?.isCancellationRequested) {
				throw new CancellationError();
			}
			const fileList = files.join(", ");
			const message =
				files.length === 1
					? `File "${fileList}" already exists in _brand/. Overwrite?`
					: `${files.length} files already exist in _brand/: ${fileList}. Overwrite all?`;
			const action = await vscode.window.showWarningMessage(message, { modal: true }, "Overwrite");
			return action === "Overwrite";
		},
		cleanupExtra: async (files: string[]) => {
			if (cancellationToken?.isCancellationRequested) {
				throw new CancellationError();
			}
			const fileList = files.map((f) => `  - ${f}`).join("\n");
			const message = `${pluralise(files.length, "extra file")} in _brand/ not present in the brand source:\n${fileList}\n\nRemove ${files.length === 1 ? "it" : "them"}?`;
			const action = await vscode.window.showWarningMessage(message, { modal: true }, "Remove", "Keep");
			return action === "Remove";
		},
		onProgress: (progress) => {
			if (cancellationToken?.isCancellationRequested) {
				return;
			}
			if (progress.file) {
				logMessage(`${prefix} [${progress.phase}] ${progress.message} (${progress.file})`, "debug");
			} else {
				logMessage(`${prefix} [${progress.phase}] ${progress.message}`, "debug");
			}
		},
	};

	function logBrandResult(result: UseBrandResult): void {
		logMessage(`${prefix} Brand applied successfully.`, "info");
		if (result.created.length > 0) {
			logMessage(`${prefix} Created ${pluralise(result.created.length, "file")}:`, "info");
			result.created.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
		}
		if (result.overwritten.length > 0) {
			logMessage(`${prefix} Overwritten ${pluralise(result.overwritten.length, "file")}:`, "info");
			result.overwritten.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
		}
		if (result.skipped.length > 0) {
			logMessage(`${prefix} Skipped ${pluralise(result.skipped.length, "file")}:`, "info");
			result.skipped.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
		}
		if (result.cleaned.length > 0) {
			logMessage(`${prefix} Removed ${pluralise(result.cleaned.length, "extra file")}:`, "info");
			result.cleaned.forEach((file) => logMessage(`${prefix}   - ${file}`, "info"));
		}
	}

	const doBrand = async (signal: AbortSignal, authConfig?: AuthConfig): Promise<UseBrandResult | null> => {
		try {
			const result = await useBrand(source, { ...brandOptions, auth: authConfig, signal });
			logBrandResult(result);
			return result;
		} catch (error) {
			if (isCancellationError(error)) {
				logMessage(`${prefix} ${error.message}`, "info");
				return null;
			}
			throw error;
		}
	};

	if (cancellationToken?.isCancellationRequested) {
		logMessage(`${prefix} Operation cancelled by the user.`, "info");
		return null;
	}

	return withAbortSignal(cancellationToken, async (signal) => {
		try {
			return await doBrand(signal, auth);
		} catch (error) {
			if (isCancellationError(error)) {
				logMessage(`${prefix} ${error.message}`, "info");
				return null;
			}
			logMessage(`${prefix} Error: ${getErrorMessage(error)}.`, "error");
			return retryWithFreshAuth(
				prefix,
				error,
				{ context, hadAuth: Boolean(auth?.githubToken), environmentToken: usesEnvironmentToken(auth) },
				cancellationToken,
				(freshAuth) => doBrand(signal, freshAuth),
				null,
				null,
			);
		}
	});
}
