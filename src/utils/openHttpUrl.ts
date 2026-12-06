import * as vscode from "vscode";
import { getErrorMessage } from "@quarto-wizard/core";
import { logMessage, showMessageWithLogs } from "./log";

/**
 * Opens an HTTP or HTTPS address outside VS Code.
 * Any other scheme, such as `file:`, is refused with a warning, so a registry or a manifest cannot open a local file.
 *
 * @param url - The address to open.
 * @param label - The name of the extension, for the messages.
 */
export async function openHttpUrl(url: string, label: string): Promise<void> {
	let uri: vscode.Uri;
	try {
		uri = vscode.Uri.parse(url, true);
	} catch (error) {
		logMessage(`Failed to parse source URL for "${label}": ${getErrorMessage(error)}.`, "error");
		void showMessageWithLogs(`Failed to open source for "${label}".`, "error");
		return;
	}
	const scheme = uri.scheme.toLowerCase();
	if (scheme !== "http" && scheme !== "https") {
		void showMessageWithLogs(`Failed to open source for "${label}". Only HTTP(S) URLs are supported.`, "warning");
		return;
	}
	if (!(await vscode.env.openExternal(uri))) {
		void showMessageWithLogs(`Failed to open source for "${label}".`, "error");
	}
}
