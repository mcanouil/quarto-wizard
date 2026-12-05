import * as vscode from "vscode";
import { pluralise, type ExtensionId } from "@quarto-wizard/core";
import { STORAGE_KEY_RECENTLY_INSTALLED, STORAGE_KEY_RECENTLY_USED } from "../constants";
import { getShowLogsLink, logMessage, showMessageWithLogs } from "../utils/log";
import { checkInternetConnection } from "../utils/network";
import {
	installQuartoExtension,
	useQuartoExtension,
	type InstallStatus,
	type UseStatus,
} from "../utils/coreOperations";
import { notifyInstallStatus, succeeded, untrackedNote } from "../utils/installStatus";
import { confirmTrustAuthors, confirmInstall, createTargetSubdirCallback } from "../utils/ask";
import { createFileSelectionCallback } from "../ui/fileSelectionPicker";
import { getExtensionsDetails } from "../utils/extensionDetails";
import {
	ExtensionQuickPickItem,
	showExtensionQuickPick,
	showSourcePicker,
	showTypeFilterQuickPick,
} from "../ui/extensionsQuickPick";
import { selectWorkspaceFolder } from "../utils/workspace";
import { ExtensionTreeItem, WorkspaceFolderTreeItem } from "../ui/extensionTreeItems";
import { getAuthConfig, logAuthStatus } from "../utils/auth";
import {
	isAbsolutePathForAnyPlatform,
	promptForGitHubReference,
	promptForURL,
	promptForLocalPath,
	resolveSourcePath,
} from "../utils/sourcePrompts";

const INTERNET_CHECK_URL = "https://github.com/";

async function ensureInternetConnection(): Promise<boolean> {
	return checkInternetConnection(INTERNET_CHECK_URL);
}

async function updateRecentSelections(
	context: vscode.ExtensionContext,
	recentKey: string,
	recentExtensions: string[],
	selectedItems: readonly ExtensionQuickPickItem[],
): Promise<void> {
	const selectedIDs = selectedItems.map((ext) => ext.id).filter(Boolean) as string[];
	const updatedRecentExtensions = [...selectedIDs, ...recentExtensions.filter((ext) => !selectedIDs.includes(ext))];
	await context.globalState.update(recentKey, updatedRecentExtensions.slice(0, 5));
}

async function runRegistryFlow(
	context: vscode.ExtensionContext,
	workspaceFolder: string,
	template: boolean,
	includeTypeFilter = true,
): Promise<void> {
	let extensionsList = await getExtensionsDetails(context);
	if (template) {
		extensionsList = extensionsList.filter((ext) => ext.template);
	}

	let typeFilter: string | null = null;
	if (includeTypeFilter && !template) {
		const filterResult = await showTypeFilterQuickPick(extensionsList);
		if (filterResult.type === "cancelled") {
			return;
		}
		typeFilter = filterResult.value;
	}

	const recentKey = template ? STORAGE_KEY_RECENTLY_USED : STORAGE_KEY_RECENTLY_INSTALLED;
	const recentExtensions: string[] = context.globalState.get(recentKey, []);
	const result = await showExtensionQuickPick(extensionsList, recentExtensions, template, typeFilter);

	if (result.type === "cancelled" || result.items.length === 0) {
		return;
	}

	await installQuartoExtensions(context, result.items, workspaceFolder, template);
	await updateRecentSelections(context, recentKey, recentExtensions, result.items);
}

async function installFromPromptedRemoteSource(
	context: vscode.ExtensionContext,
	promptForSource: () => Promise<string | undefined>,
	offerSessionOnNotFound = false,
): Promise<void> {
	const workspaceFolder = await selectWorkspaceFolder();
	if (!workspaceFolder) {
		return;
	}
	if (!(await ensureInternetConnection())) {
		return;
	}
	const source = await promptForSource();
	if (!source) {
		return;
	}
	await installFromSource(context, source, workspaceFolder, false, offerSessionOnNotFound);
}

/**
 * Installs or uses the selected Quarto extensions.
 *
 * @param context - The extension context for accessing authentication.
 * @param selectedExtensions - The extensions selected by the user for installation.
 * @param workspaceFolder - The workspace folder where the extensions will be installed.
 * @param template - Whether to use the template functionality (copy template files).
 */
async function installQuartoExtensions(
	context: vscode.ExtensionContext,
	selectedExtensions: readonly ExtensionQuickPickItem[],
	workspaceFolder: string,
	template = false,
) {
	const mutableSelectedExtensions: ExtensionQuickPickItem[] = [...selectedExtensions];

	if (!(await confirmTrustAuthors())) return;
	if (!(await confirmInstall())) return;

	const auth = await getAuthConfig(context);

	const actionWord = template ? "Using" : "Installing";
	const actionPast = template ? "used" : "installed";

	// Log source and extensions
	logMessage("Source: registry.", "info");
	logMessage(
		`Extension(s) to ${template ? "use" : "install"}: ${mutableSelectedExtensions.map((ext) => ext.id).join(", ")}.`,
		"info",
	);
	logAuthStatus(auth);

	await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `${actionWord} selected extension(s) (${getShowLogsLink()})`,
			cancellable: true,
		},
		async (progress, token) => {
			let completed = false;
			const cancelDisposable = token.onCancellationRequested(() => {
				if (completed) {
					return;
				}
				const message = "Operation cancelled by the user.";
				logMessage(message, "info");
				showMessageWithLogs(message, "info");
			});

			const installedExtensions: string[] = [];
			const failedExtensions: string[] = [];
			const untracked: ExtensionId[] = [];
			const totalExtensions = mutableSelectedExtensions.length;
			let installedCount = 0;

			for (const selectedExtension of mutableSelectedExtensions) {
				// Check if user cancelled the operation
				if (token.isCancellationRequested) {
					break;
				}

				if (!selectedExtension.id) {
					continue;
				}

				// Update progress indicator with current extension being processed
				progress.report({
					message: `(${installedCount} / ${totalExtensions}) ${selectedExtension.label} ...`,
					increment: (1 / (totalExtensions + 1)) * 100,
				});

				// Build extension source with optional version tag
				let extensionSource = selectedExtension.id;
				if (selectedExtension.tag) {
					extensionSource = `${selectedExtension.id}@${selectedExtension.tag}`;
				}

				let status: InstallStatus | UseStatus;
				if (template) {
					// Use template: install extension and copy template files
					const selectFiles = createFileSelectionCallback();
					const selectTargetSubdir = createTargetSubdirCallback();
					const useResult = await useQuartoExtension(extensionSource, workspaceFolder, {
						selectFiles,
						selectTargetSubdir,
						auth,
						cancellationToken: token,
						sourceType: "registry",
					});
					status = useResult !== null ? { status: "used", result: useResult } : { status: "cancelled" };
				} else {
					// Regular install: just install the extension
					status = await installQuartoExtension(extensionSource, workspaceFolder, {
						auth,
						cancellationToken: token,
						sourceType: "registry",
					});
				}

				// If user cancelled (e.g., extension selection dialog), stop processing
				if (status.status === "cancelled") {
					break;
				}

				// Track installation results for user feedback
				if (succeeded(status)) {
					installedExtensions.push(selectedExtension.id);
					if (status.status === "installed" && status.replacedUntracked) {
						untracked.push(status.id);
					}
				} else {
					failedExtensions.push(selectedExtension.id);
				}

				installedCount++;
			}
			progress.report({
				message: `(${totalExtensions} / ${totalExtensions}) extensions processed.`,
				increment: (1 / (totalExtensions + 1)) * 100,
			});

			if (installedExtensions.length > 0) {
				logMessage(`Successfully ${actionPast} ${pluralise(installedExtensions.length, "extension")}:`, "info");
				for (const ext of installedExtensions) {
					logMessage(` - ${ext}`, "info");
				}
			}

			if (failedExtensions.length > 0) {
				logMessage(
					`Failed to ${template ? "use" : "install"} ${pluralise(failedExtensions.length, "extension")}:`,
					"error",
				);
				for (const ext of failedExtensions) {
					logMessage(` - ${ext}`, "error");
				}
				const message = [
					"The following extension",
					failedExtensions.length === 1 ? " was" : "s were",
					` not ${actionPast}, try ${template ? "using" : "installing"} `,
					failedExtensions.length === 1 ? "it" : "them",
					` manually with \`quarto ${template ? "use" : "add"} <extension>\`:`,
				].join("");
				showMessageWithLogs(`${message} ${failedExtensions.join(", ")}.`, "error");
			} else if (installedCount > 0) {
				// Only show success message if at least one extension was processed
				const message = `${pluralise(installedCount, "extension")} ${actionPast} successfully.`;
				logMessage(message, "info");
				showMessageWithLogs(message, "info");
			}
			// If installedCount === 0 and failedExtensions.length === 0, the operation was cancelled - no message needed
			if (untracked.length > 0) {
				const note = untrackedNote(untracked);
				logMessage(note, "info");
				void vscode.window.showInformationMessage(note);
			}
			completed = true;
			cancelDisposable.dispose();
		},
	);
}

/**
 * Command to install Quarto extensions in a specified workspace folder.
 * Shows source picker first, then proceeds based on selection.
 *
 * @param context - The extension context.
 * @param workspaceFolder - The target workspace folder for extension installation.
 * @param template - Whether to filter for and handle template extensions.
 */
export async function installQuartoExtensionFolderCommand(
	context: vscode.ExtensionContext,
	workspaceFolder: string,
	template = false,
) {
	// Step 1: Show source picker
	const sourceResult = await showSourcePicker();
	if (sourceResult.type === "cancelled") {
		return;
	}

	// Network sources require an internet connection; local installs do not.
	if (sourceResult.type !== "local" && !(await ensureInternetConnection())) {
		return;
	}

	// Step 2: Handle based on source type
	switch (sourceResult.type) {
		case "registry": {
			await runRegistryFlow(context, workspaceFolder, template, true);
			break;
		}

		case "github": {
			const ref = await promptForGitHubReference();
			if (ref) {
				await installFromSource(context, ref, workspaceFolder, template, true);
			}
			break;
		}

		case "url": {
			const url = await promptForURL();
			if (url) {
				await installFromSource(context, url, workspaceFolder, template);
			}
			break;
		}

		case "local": {
			const localPath = await promptForLocalPath();
			if (localPath) {
				await installFromSource(context, localPath, workspaceFolder, template);
			}
			break;
		}
	}
}

/**
 * Install extension from an alternative source (GitHub, URL, or local path).
 *
 * @param context - The extension context for authentication.
 * @param source - The source string (GitHub repo, URL, or local path).
 * @param workspaceFolder - The workspace folder where the extension will be installed.
 * @param template - Whether to use the template functionality.
 */
async function installFromSource(
	context: vscode.ExtensionContext,
	source: string,
	workspaceFolder: string,
	template: boolean,
	offerSessionOnNotFound = false,
) {
	if (!(await confirmTrustAuthors())) return;
	if (!(await confirmInstall())) return;

	// Resolve local paths relative to workspace folder
	const { resolved, display, type } = resolveSourcePath(source, workspaceFolder);

	const auth = await getAuthConfig(context);
	const actionWord = template ? "Using" : "Installing";

	// Log source and extension (use original source for display)
	logMessage(`Source: ${type}.`, "info");
	logMessage(`Extension: ${source}.`, "info");
	logAuthStatus(auth);

	await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `${actionWord} extension from ${source} (${getShowLogsLink()})`,
			cancellable: true,
		},
		async (_progress, token) => {
			let completed = false;
			const cancelDisposable = token.onCancellationRequested(() => {
				if (completed) {
					return;
				}
				const message = "Operation cancelled by the user.";
				logMessage(message, "info");
				showMessageWithLogs(message, "info");
			});

			// Check if already cancelled before starting
			if (token.isCancellationRequested) {
				cancelDisposable.dispose();
				return;
			}

			let status: InstallStatus | UseStatus;
			if (template) {
				const selectFiles = createFileSelectionCallback();
				const selectTargetSubdir = createTargetSubdirCallback();
				const useResult = await useQuartoExtension(resolved, workspaceFolder, {
					selectFiles,
					selectTargetSubdir,
					auth,
					sourceDisplay: display,
					cancellationToken: token,
					context,
					offerSessionOnNotFound,
				});
				status = useResult !== null ? { status: "used", result: useResult } : { status: "cancelled" };
			} else {
				status = await installQuartoExtension(resolved, workspaceFolder, {
					auth,
					sourceDisplay: display,
					cancellationToken: token,
					context,
					offerSessionOnNotFound,
				});
			}

			const success = template ? "Template used successfully." : "Extension installed successfully.";
			if (succeeded(status)) {
				logMessage(success, "info");
			}
			notifyInstallStatus(status, {
				success,
				failure: template ? `Failed to use template from ${source}.` : `Failed to install extension from ${source}.`,
			});
			completed = true;
			cancelDisposable.dispose();
		},
	);
}

/**
 * A tree item that names the folder a command installs into.
 */
export type InstallTarget = ExtensionTreeItem | WorkspaceFolderTreeItem;

/**
 * Resolve the folder that a command installs into.
 * A tree item names its own folder; without one, the user picks a project folder.
 *
 * @param target - The tree item that the command was run from, if any.
 * @returns The folder path, or undefined when the user cancels the selection.
 */
async function resolveTargetFolder(target?: InstallTarget): Promise<string | undefined> {
	if (target instanceof ExtensionTreeItem || target instanceof WorkspaceFolderTreeItem) {
		return target.workspaceFolder;
	}
	return selectWorkspaceFolder();
}

/**
 * Command handler for installing Quarto extensions.
 * Installs into the folder of the given tree item, or prompts the user to select a workspace folder.
 *
 * @param context - The extension context.
 * @param target - The tree item that the command was run from, if any.
 * @returns The folder that was targeted, or undefined when the user cancels the folder selection.
 */
export async function installQuartoExtensionCommand(
	context: vscode.ExtensionContext,
	target?: InstallTarget,
): Promise<string | undefined> {
	const workspaceFolder = await resolveTargetFolder(target);
	if (!workspaceFolder) {
		return undefined;
	}
	await installQuartoExtensionFolderCommand(context, workspaceFolder, false);
	return workspaceFolder;
}

/**
 * Executes the command to use a Quarto template.
 * Installs into the folder of the given tree item, or prompts the user to select a workspace folder,
 * then installs a Quarto extension configured as a template.
 *
 * @param context - The VS Code extension context
 * @param target - The tree item that the command was run from, if any.
 * @returns The folder that was targeted, or undefined when the user cancels the folder selection.
 */
export async function useQuartoTemplateCommand(
	context: vscode.ExtensionContext,
	target?: InstallTarget,
): Promise<string | undefined> {
	const workspaceFolder = await resolveTargetFolder(target);
	if (!workspaceFolder) {
		return undefined;
	}
	await installQuartoExtensionFolderCommand(context, workspaceFolder, true);
	return workspaceFolder;
}

/**
 * Register the main install and template commands.
 * A command run from a tree item reports the folder it installed into, so that the view can refresh.
 *
 * @param context - The extension context.
 * @param onInstalledFromItem - Called with the target folder after a command run from a tree item.
 */
export function registerInstallCommands(
	context: vscode.ExtensionContext,
	onInstalledFromItem: (folder: string) => void,
): void {
	const register = (
		command: string,
		run: (context: vscode.ExtensionContext, target?: InstallTarget) => Promise<string | undefined>,
	) =>
		context.subscriptions.push(
			vscode.commands.registerCommand(command, async (target?: InstallTarget) => {
				const folder = await run(context, target);
				if (target && folder) {
					onInstalledFromItem(folder);
				}
			}),
		);
	register("quartoWizard.installExtension", installQuartoExtensionCommand);
	register("quartoWizard.useTemplate", useQuartoTemplateCommand);
}

/**
 * Command to install Quarto extensions directly from the registry.
 * Skips the source picker and type filter picker, goes directly to the extension picker.
 *
 * @param context - The extension context.
 */
export async function installExtensionFromRegistryCommand(context: vscode.ExtensionContext) {
	const workspaceFolder = await selectWorkspaceFolder();
	if (!workspaceFolder) {
		return;
	}

	if (!(await ensureInternetConnection())) {
		return;
	}

	await runRegistryFlow(context, workspaceFolder, false, false);
}

/**
 * Command to install a Quarto extension from a URL.
 * Prompts the user to enter a URL and installs the extension.
 *
 * @param context - The extension context.
 */
export async function installExtensionFromURLCommand(context: vscode.ExtensionContext) {
	await installFromPromptedRemoteSource(context, promptForURL);
}

/**
 * Command to install a Quarto extension from GitHub.
 * Prompts the user to enter a GitHub reference and installs the extension.
 *
 * @param context - The extension context.
 */
export async function installExtensionFromGitHubCommand(context: vscode.ExtensionContext) {
	await installFromPromptedRemoteSource(context, promptForGitHubReference, true);
}

/**
 * Command to install a Quarto extension from a local path.
 * Opens a file picker dialog to select a local directory, zip file, or tar.gz file.
 * Can also be invoked from context menu with a pre-selected resource.
 *
 * @param context - The extension context.
 * @param resource - Optional URI from context menu selection.
 */
export async function installExtensionFromLocalCommand(context: vscode.ExtensionContext, resource?: vscode.Uri) {
	let localPath: string;

	if (resource) {
		// Called from context menu with a resource
		localPath = resource.fsPath;
	} else {
		// Called from command palette - show file picker
		const uris = await vscode.window.showOpenDialog({
			canSelectFiles: true,
			canSelectFolders: true,
			canSelectMany: false,
			openLabel: "Select Extension",
			filters: {
				"Archive files": ["zip", "gz", "tgz"],
				"All files": ["*"],
			},
		});

		if (!uris || uris.length === 0) {
			return;
		}

		localPath = uris[0].fsPath;
	}

	const workspaceFolder = await selectWorkspaceFolder();
	if (!workspaceFolder) {
		return;
	}

	const workspaceFolderUri = vscode.Uri.file(workspaceFolder);
	const absoluteUri = isAbsolutePathForAnyPlatform(localPath)
		? vscode.Uri.file(localPath)
		: vscode.Uri.joinPath(workspaceFolderUri, localPath);
	const absolutePath = absoluteUri.fsPath;

	// Convert to relative path if within workspace folder (use URI paths for cross-platform comparison)
	let sourcePath = absolutePath;
	const workspaceUriPrefix = workspaceFolderUri.path + "/";
	if (absoluteUri.path.startsWith(workspaceUriPrefix)) {
		const relativePath = absoluteUri.path.slice(workspaceUriPrefix.length);
		// Ensure relative path starts with ./ for proper source detection
		sourcePath = relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
	}

	logMessage(`Installing extension from local source: ${sourcePath}.`, "info");

	await installFromSource(context, sourcePath, workspaceFolder, false);
}
