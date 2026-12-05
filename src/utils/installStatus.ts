import * as vscode from "vscode";
import { pluralise, type ExtensionId } from "@quarto-wizard/core";
import type { InstallStatus, UseStatus } from "./coreOperations";
import { formatExtensionId } from "./extensions";
import { showMessageWithLogs } from "./log";

/**
 * Messages that a command shows for the result of one install or template use.
 */
export interface StatusMessages {
	/** Shown after a write. A command with no success message shows nothing then. */
	success?: string;
	/** Shown as an error, with a link to the logs. */
	failure: string;
}

/**
 * Shows the messages of a command that installs or uses one extension.
 * A cancel shows nothing. A local edits status shows nothing either, because only a caller that skips local edits gets one.
 *
 * @param status - What the install or the template use did.
 * @param messages - The success and failure messages of the command.
 */
export function notifyInstallStatus(status: InstallStatus | UseStatus, messages: StatusMessages): void {
	switch (status.status) {
		case "installed":
			if (messages.success) {
				void vscode.window.showInformationMessage(messages.success);
			}
			if (status.replacedUntracked) {
				void vscode.window.showInformationMessage(
					`${formatExtensionId(status.id)} had no install record, so Quarto Wizard could not check it for local changes.`,
				);
			}
			return;
		case "unchanged":
			void vscode.window.showInformationMessage(alreadyAtVersionNote(status.id, status.version));
			if (messages.success && status.additionalInstalled.length > 0) {
				void vscode.window.showInformationMessage(messages.success);
			}
			return;
		case "used":
			if (messages.success) {
				void vscode.window.showInformationMessage(messages.success);
			}
			return;
		case "failed":
			void showMessageWithLogs(messages.failure, "error");
			return;
		case "cancelled":
		case "local-edits":
			return;
		default: {
			const unknown: never = status;
			throw new Error(`Unknown install status: ${JSON.stringify(unknown)}.`);
		}
	}
}

/**
 * The note for an install that found the extension already at the version it would write.
 *
 * @param id - The extension that was left as it was.
 * @param version - The installed version.
 * @returns One sentence that names the extension and its version.
 */
export function alreadyAtVersionNote(id: ExtensionId, version: string): string {
	return `${formatExtensionId(id)} is already at version ${version}.`;
}

/**
 * Whether the install or the template use left the extension in place, so the caller refreshes its views.
 *
 * @param status - What the install or the template use did.
 * @returns True for `installed`, `unchanged` and `used`.
 */
export function succeeded(
	status: InstallStatus | UseStatus,
): status is Extract<InstallStatus | UseStatus, { status: "installed" | "unchanged" | "used" }> {
	return status.status === "installed" || status.status === "unchanged" || status.status === "used";
}

/**
 * The note for extensions whose replaced copy had no install record, so no check for local changes ran.
 *
 * @param ids - The extensions whose copy had no install record.
 * @returns One sentence that names every extension.
 */
export function untrackedNote(ids: readonly ExtensionId[]): string {
	const names = ids.map(formatExtensionId).join(", ");
	return `${pluralise(ids.length, "extension")} had no install record, so Quarto Wizard could not check ${ids.length === 1 ? "it" : "them"} for local changes: ${names}.`;
}
