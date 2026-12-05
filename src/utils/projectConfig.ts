import {
	DEFAULT_UPDATE_POLICY,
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
		config = {
			path: null,
			update: { ...DEFAULT_UPDATE_POLICY, include: [], exclude: [] },
			directories: [],
			warnings: [],
			policyInvalid: true,
		};
	}
	cache.set(projectDir, config);
	return config;
}

/**
 * Keeps the updates that the policy of their project applies, and logs the ones it skips.
 *
 * @param updates - Updates found by a check, each with its project directory.
 * @returns The updates to apply, in input order.
 */
export function applyProjectPolicies(updates: UpdateInfo[]): UpdateInfo[] {
	const byProject = Map.groupBy(updates, (update) => update.projectDir);
	const kept = new Set<UpdateInfo>();
	for (const [projectDir, projectUpdates] of byProject) {
		const result = applyUpdatePolicy(projectUpdates, getProjectConfig(projectDir).update);
		for (const update of result.kept) {
			kept.add(update);
		}
		for (const { update, reason } of result.skipped) {
			logMessage(
				`Skipped the update of ${formatExtensionId(update.extension.id)} to ${update.latestVersion}: ${SKIP_REASONS[reason]}.`,
				"debug",
			);
		}
	}
	return updates.filter((update) => kept.has(update));
}

/**
 * Clears the cached configurations, so that the next read loads each file again.
 */
export function clearProjectConfigCache(): void {
	cache.clear();
	reported.clear();
}
