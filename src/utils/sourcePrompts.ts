import * as vscode from "vscode";
import * as path from "node:path";
import { parseInstallSource } from "@quarto-wizard/core";

/**
 * Source type display names for logging.
 */
const SOURCE_TYPE_NAMES: Record<string, string> = {
	url: "URL",
	local: "local path",
	github: "GitHub",
};

// A segment of "." or ".." names no owner, repository or folder, and a ref with ".." climbs out of the repository.
const GITHUB_SEGMENT = String.raw`(?!\.{1,2}(?:[/@]|$))[\w.-]+`;
const GITHUB_REF = String.raw`(?!.*\.\.)[\w.-]+(?:\/[\w.-]+)*`;
const GITHUB_REFERENCE = new RegExp(`^${GITHUB_SEGMENT}\\/${GITHUB_SEGMENT}(\\/${GITHUB_SEGMENT})*(@${GITHUB_REF})?$`);

/**
 * Validates whether a string is a valid GitHub reference (owner/repo, owner/repo/subdirectory, or either with @version).
 *
 * @param value - The string to validate.
 * @returns True if the string is a valid GitHub reference, false otherwise.
 */
export function isValidGitHubReference(value: string): boolean {
	return GITHUB_REFERENCE.test(value);
}

export function isAbsolutePathForAnyPlatform(filePath: string): boolean {
	return path.isAbsolute(filePath) || /^[A-Za-z]:[/\\]/.test(filePath) || filePath.startsWith("\\\\");
}

/**
 * Options for customising the source prompt labels.
 */
interface SourcePromptOptions {
	/** Title prefix for the input box (e.g., "Brand" or empty). */
	titlePrefix?: string;
	/** Context label for input descriptions (e.g., "brand archive" or "extension archive"). */
	archiveLabel?: string;
	/** Label for the file picker dialog title. */
	selectTitle?: string;
	/** Label for the file picker open button. */
	openLabel?: string;
}

/**
 * Prompts the user to enter a GitHub reference.
 *
 * @param options - Optional customisation for prompt labels.
 * @returns The entered reference or undefined if cancelled.
 */
export async function promptForGitHubReference(options?: SourcePromptOptions): Promise<string | undefined> {
	const titlePrefix = options?.titlePrefix ? `${options.titlePrefix} ` : "";
	return vscode.window.showInputBox({
		title: `${titlePrefix}GitHub Reference`,
		prompt: `Enter a GitHub reference${titlePrefix ? ` for the ${titlePrefix.toLowerCase().trim()}` : ""}`,
		placeHolder: "owner/repo, owner/repo/subdirectory, or either with @version",
		ignoreFocusOut: true,
		validateInput: (value) => {
			if (!value?.trim()) {
				return "GitHub reference is required.";
			}
			if (!isValidGitHubReference(value.trim())) {
				return "Use format: owner/repo or owner/repo/subdirectory, with an optional @version";
			}
			return null;
		},
	});
}

/**
 * Prompts the user to enter a URL.
 *
 * @param options - Optional customisation for prompt labels.
 * @returns The entered URL or undefined if cancelled.
 */
export async function promptForURL(options?: SourcePromptOptions): Promise<string | undefined> {
	const archiveLabel = options?.archiveLabel ?? "extension archive";
	return vscode.window.showInputBox({
		title: options?.titlePrefix ? `${options.titlePrefix} URL` : "URL",
		prompt: `Enter URL to ${archiveLabel}`,
		placeHolder: "https://example.com/extension.zip",
		ignoreFocusOut: true,
		validateInput: (value) => {
			if (!value?.trim()) {
				return "URL is required.";
			}
			if (!value.startsWith("https://")) {
				return "URL must start with https://";
			}
			return null;
		},
	});
}

/**
 * Prompts the user to select a local file or folder.
 *
 * @param options - Optional customisation for prompt labels.
 * @returns The selected path or undefined if cancelled.
 */
export async function promptForLocalPath(options?: SourcePromptOptions): Promise<string | undefined> {
	const uris = await vscode.window.showOpenDialog({
		canSelectFiles: true,
		canSelectFolders: true,
		canSelectMany: false,
		title: options?.selectTitle ?? "Select Extension",
		openLabel: options?.openLabel ?? "Install",
		filters: {
			"Archive files": ["zip", "gz", "tgz"],
			"All files": ["*"],
		},
	});

	if (!uris || uris.length === 0) {
		return undefined;
	}

	return uris[0].fsPath;
}

/**
 * Resolve a source path relative to the workspace folder if needed.
 *
 * @param source - The source string (might be relative path).
 * @param workspaceFolder - The workspace folder for resolving relative paths.
 * @returns Object with resolved source path, original source for display, and type name.
 */
export function resolveSourcePath(
	source: string,
	workspaceFolder: string,
): { resolved: string; display: string | undefined; type: string } {
	try {
		const parsed = parseInstallSource(source);
		const type = SOURCE_TYPE_NAMES[parsed.type] ?? "unknown";

		if (parsed.type === "local" && !isAbsolutePathForAnyPlatform(parsed.path)) {
			const resolved = vscode.Uri.joinPath(vscode.Uri.file(workspaceFolder), parsed.path).fsPath;
			return { resolved, display: source, type };
		}

		return { resolved: source, display: undefined, type };
	} catch {
		return { resolved: source, display: undefined, type: "unknown" };
	}
}
