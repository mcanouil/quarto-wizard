import * as vscode from "vscode";
import { parseInstallSource, type AuthConfig } from "@quarto-wizard/core";
import { installQuartoExtension, useQuartoExtension, type InstallStatus, type UseStatus } from "./coreOperations";
import { notifyInstallStatus } from "./installStatus";
import { isValidGitHubReference } from "./sourcePrompts";
import { logMessage, showMessageWithLogs } from "../utils/log";
import { selectWorkspaceFolder } from "../utils/workspace";
import { withProgressNotification } from "../utils/withProgressNotification";
import { createTargetSubdirCallback } from "../utils/ask";
import { createFileSelectionCallback } from "../ui/fileSelectionPicker";
import { getAuthConfig, logAuthStatus } from "../utils/auth";

/**
 * Configuration for a URI action handler.
 */
interface UriActionConfig {
	/** Function to generate the confirmation message from the repo name. */
	confirmMessage: (repo: string) => string;
	/** Function to generate the progress message from the repo name. */
	progressMessage: (repo: string) => string;
	/** Function to generate the failure message from the repo name. */
	failureMessage: (repo: string) => string;
	/** The executor function that performs the action and returns what it did. */
	executor: (
		repo: string,
		workspaceFolder: string,
		auth: AuthConfig,
		token: vscode.CancellationToken,
	) => Promise<InstallStatus | UseStatus>;
}

/**
 * Prompts the user with a modal confirmation for a URI-triggered action.
 *
 * A URI can be triggered from any web page, so this dialog is the only consent
 * gate before an extension is downloaded into the workspace. VS Code adds its
 * own Cancel button to modal dialogs, so only an explicit "Yes" confirms;
 * Cancel and Esc both resolve to `undefined` and abort.
 *
 * @param message - The confirmation message to display.
 * @param workspaceFolder - The folder the action would write to.
 * @returns A Promise that resolves to true only when the user confirms.
 */
export async function confirmUriAction(message: string, workspaceFolder: string): Promise<boolean> {
	const response = await vscode.window.showWarningMessage(
		message,
		{ modal: true, detail: `Destination: ${workspaceFolder}` },
		"Yes",
	);
	return response === "Yes";
}

/**
 * Whether the installer reads a value as a GitHub source and not as a local path or a URL.
 */
function isGitHubSource(value: string): boolean {
	try {
		return parseInstallSource(value).type === "github";
	} catch {
		return false;
	}
}

/**
 * Common handler for URI-based actions.
 * Extracts repo from URI, prompts for workspace folder, confirms action, and executes.
 *
 * @param uri - The VS Code URI containing query parameters.
 * @param context - The extension context for authentication.
 * @param config - Configuration for the action.
 * @returns What the action did, or undefined when it stopped before it ran.
 */
async function handleUriAction(
	uri: vscode.Uri,
	context: vscode.ExtensionContext,
	config: UriActionConfig,
): Promise<InstallStatus | UseStatus | undefined> {
	const repo = new URLSearchParams(uri.query).get("repo");
	if (!repo || !isValidGitHubReference(repo) || !isGitHubSource(repo)) {
		const message = repo
			? `The link names an invalid repository: "${repo}". Use owner/repo.`
			: "The link names no repository. Use ?repo=owner/repo.";
		logMessage(message, "warn");
		void showMessageWithLogs(message, "error");
		return;
	}
	const workspaceFolder = await selectWorkspaceFolder();
	if (!workspaceFolder) {
		return;
	}

	if (!(await confirmUriAction(config.confirmMessage(repo), workspaceFolder))) {
		const message = "Operation cancelled by the user.";
		logMessage(message, "info");
		showMessageWithLogs(message, "info");
		return;
	}

	const auth = await getAuthConfig(context);

	// Log source and extension
	logMessage("Source: URI handler (GitHub).", "info");
	logMessage(`Extension: ${repo}.`, "info");
	logAuthStatus(auth);

	const status = await withProgressNotification(
		config.progressMessage(repo),
		async (token): Promise<InstallStatus | UseStatus> => {
			// Check if already cancelled before starting
			if (token.isCancellationRequested) {
				return { status: "cancelled" };
			}
			return config.executor(repo, workspaceFolder, auth, token);
		},
	);
	notifyInstallStatus(status, { failure: config.failureMessage(repo) });
	return status;
}

/**
 * Handle the URI passed to the extension.
 *
 * @param uri - The URI passed to the extension.
 * @param context - The extension context used for accessing extension resources and state.
 *
 * Supported URI formats:
 * vscode://mcanouil.quarto-wizard/install?repo=<owner>/<repository>
 * vscode://mcanouil.quarto-wizard/use?repo=<owner>/<repository>
 */
export async function handleUri(uri: vscode.Uri, context: vscode.ExtensionContext) {
	switch (uri.path) {
		case "/install":
			await handleUriInstall(uri, context);
			break;
		case "/use":
			await handleUriUse(uri, context);
			break;
		default:
			logMessage(`Unsupported path: ${uri.path}.`, "warn");
			break;
	}
}

/**
 * Handles the installation of a Quarto extension from a repository URI.
 *
 * @param uri - The VS Code URI containing query parameters, expected to have a "repo" parameter
 * specifying the repository to install.
 * @param context - The extension context for authentication.
 *
 * @returns A Promise that resolves when the installation is complete or cancelled.
 * The function doesn't return any value but may show information messages to the user
 * and perform the extension installation if confirmed.
 */
export async function handleUriInstall(uri: vscode.Uri, context: vscode.ExtensionContext) {
	return handleUriAction(uri, context, {
		confirmMessage: (repo) => `Do you confirm the installation of "${repo}" extension?`,
		progressMessage: (repo) => `Installing Quarto extension from ${repo} ...`,
		failureMessage: (repo) => `Failed to install extension from ${repo}.`,
		executor: (repo, workspaceFolder, auth, token) =>
			installQuartoExtension(repo, workspaceFolder, { auth, cancellationToken: token, context }),
	});
}

/**
 * Handles the installation and immediate use of a Quarto extension from a repository URI.
 *
 * @param uri - The VS Code URI containing query parameters, expected to have a "repo" parameter
 * specifying the repository to install and use.
 * @param context - The extension context for authentication.
 *
 * @returns A Promise that resolves when the installation and template copying is complete or cancelled.
 * The function installs the specified extension and copies template files to the workspace.
 */
export async function handleUriUse(uri: vscode.Uri, context: vscode.ExtensionContext) {
	return handleUriAction(uri, context, {
		confirmMessage: (repo) =>
			`Do you confirm using the "${repo}" template extension? This will install the extension and copy template files to your project.`,
		progressMessage: (repo) => `Using Quarto template from ${repo} ...`,
		failureMessage: (repo) => `Failed to use template from ${repo}.`,
		executor: async (repo, workspaceFolder, auth, token) => {
			const selectFiles = createFileSelectionCallback();
			const selectTargetSubdir = createTargetSubdirCallback();
			return useQuartoExtension(repo, workspaceFolder, {
				selectFiles,
				selectTargetSubdir,
				auth,
				cancellationToken: token,
				context,
			});
		},
	});
}
