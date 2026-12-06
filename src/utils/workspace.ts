import * as vscode from "vscode";
import type { QuartoProjectRoot } from "./quartoProjectDiscovery";
import { ensureProjectRoots } from "./projectRootsRegistry";
import { logMessage, showMessageWithLogs } from "./log";

/**
 * Quick pick item used when prompting the user to choose between detected Quarto project roots.
 */
interface ProjectRootQuickPickItem extends vscode.QuickPickItem {
	root: QuartoProjectRoot;
}

/**
 * Resolves the Quarto project root the user wants to act on.
 *
 * The candidate list comes from {@link ensureProjectRoots}, so the returned path is
 * either a workspace folder root or a detected sub-folder that holds `_quarto.{yml,yaml}`
 * or installed extensions. Extensions that embed other extensions are never offered.
 * The registry keeps the snapshot current, so a command does not start a scan of its own.
 *
 * @returns The selected project root path, or `undefined` if no workspace folder is open or the
 *          user dismissed the picker. With no workspace folder open, it also shows an error.
 */
export async function selectWorkspaceFolder(): Promise<string | undefined> {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders || workspaceFolders.length === 0) {
		const message = "Open a folder or a workspace to use Quarto Wizard.";
		logMessage(message, "warn");
		void showMessageWithLogs(message, "error");
		return undefined;
	}

	const roots = await ensureProjectRoots();
	if (roots.length === 0) {
		return undefined;
	}

	if (roots.length === 1) {
		return roots[0].fsPath;
	}

	const items: ProjectRootQuickPickItem[] = roots.map((root) => ({
		label: root.label,
		description: root.fsPath,
		root,
	}));

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: "Select a Quarto project folder",
		ignoreFocusOut: true,
		matchOnDescription: true,
	});

	return picked?.root.fsPath;
}
