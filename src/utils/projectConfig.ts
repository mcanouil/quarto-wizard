import * as vscode from "vscode";
import {
	DEFAULT_UPDATE_POLICY,
	PROJECT_CONFIG_FILENAME,
	applyUpdatePolicy,
	formatExtensionId,
	getErrorMessage,
	type ProjectConfig,
	type SkippedUpdate,
	type UpdateInfo,
	loadProjectConfig,
} from "@quarto-wizard/core";
import { logMessage, showMessageWithLogs } from "./log";

const SKIP_REASONS: Record<SkippedUpdate["reason"], string> = {
	strategy: "the update strategy of the project does not allow it",
	excluded: "the project excludes it",
	"not-included": "the project does not include it",
};

const cache = new Map<string, ProjectConfig>();
const reported = new Set<string>();
const changeEmitter = new vscode.EventEmitter<string>();

/**
 * Fires with the path of a `.quarto-wizard.yml` file that was created, changed or deleted.
 */
export const onDidChangeProjectConfig: vscode.Event<string> = changeEmitter.event;

function reportOnce(message: string, notify: boolean): void {
	if (reported.has(message)) {
		return;
	}
	reported.add(message);
	logMessage(message, "warn");
	if (notify) {
		void showMessageWithLogs(message, "warning");
	}
}

function defaultConfig(): ProjectConfig {
	return { path: null, update: { ...DEFAULT_UPDATE_POLICY }, directories: [], warnings: [] };
}

/**
 * Gets the configuration that applies to a project, from the nearest `.quarto-wizard.yml`.
 * A file that cannot be read gives the defaults, with one warning for each distinct error.
 *
 * @param projectDir - Absolute path of the project directory.
 * @returns The project configuration.
 */
export function getProjectConfig(projectDir: string): ProjectConfig {
	const cached = cache.get(projectDir);
	if (cached) {
		return cached;
	}
	let config: ProjectConfig;
	try {
		config = loadProjectConfig(projectDir);
		for (const warning of config.warnings) {
			reportOnce(warning, false);
		}
	} catch (error) {
		reportOnce(`${getErrorMessage(error)}. The default update policy applies.`, true);
		config = defaultConfig();
	}
	cache.set(projectDir, config);
	return config;
}

/**
 * Splits updates into the ones that the policy of their project applies and the ones it skips.
 *
 * @param updates - Updates found by a check, each with its project directory.
 * @returns Updates to apply and skipped updates, each in input order.
 */
export function applyProjectPolicies(updates: UpdateInfo[]): { kept: UpdateInfo[]; skipped: SkippedUpdate[] } {
	const kept: UpdateInfo[] = [];
	const skipped: SkippedUpdate[] = [];
	for (const update of updates) {
		const result = applyUpdatePolicy([update], getProjectConfig(update.projectDir).update);
		kept.push(...result.kept);
		skipped.push(...result.skipped);
	}
	for (const { update, reason } of skipped) {
		logMessage(
			`Skipped the update of ${formatExtensionId(update.extension.id)} to ${update.latestVersion}: ${SKIP_REASONS[reason]}.`,
			"debug",
		);
	}
	return { kept, skipped };
}

/**
 * Clears the cached configurations after a change to a `.quarto-wizard.yml` file.
 *
 * @param uri - The file that changed.
 */
export function handleProjectConfigChange(uri: vscode.Uri): void {
	cache.clear();
	reported.clear();
	changeEmitter.fire(uri.fsPath);
}

/**
 * Watches the `.quarto-wizard.yml` files of the workspace.
 *
 * @param context - The extension context.
 */
export function registerProjectConfigWatcher(context: vscode.ExtensionContext): void {
	const watcher = vscode.workspace.createFileSystemWatcher(`**/${PROJECT_CONFIG_FILENAME}`);
	context.subscriptions.push(
		watcher,
		watcher.onDidCreate(handleProjectConfigChange),
		watcher.onDidChange(handleProjectConfigChange),
		watcher.onDidDelete(handleProjectConfigChange),
	);
}
