/**
 * @title Update Policy Module
 * @description Decides which available updates a project policy applies.
 *
 * @module config
 */

import * as semver from "semver";
import type { UpdateInfo } from "../operations/update.js";
import { formatExtensionId } from "../types/extension.js";
import { splitSourceRef } from "../types/manifest.js";
import type { UpdatePolicy, UpdateStrategy } from "./projectConfig.js";

/**
 * An update that the policy does not apply.
 */
export interface SkippedUpdate {
	/** The update that is not applied. */
	update: UpdateInfo;
	/** Why: the strategy refuses the version change, `exclude` lists it, or `include` does not list it. */
	reason: "strategy" | "excluded" | "not-included";
}

function stripVersionPrefix(version: string): string {
	return version.trim().replace(/^v/i, "");
}

/**
 * Whether a strategy allows the change from one version to another.
 *
 * A version that is not valid semver, such as `1.0` or a commit, is allowed only under `all`.
 *
 * @param current - Installed version, with or without a `v` prefix
 * @param latest - Available version, with or without a `v` prefix
 * @param strategy - Update strategy
 * @returns True when the strategy allows the update
 */
export function shouldApplyUpdate(current: string, latest: string, strategy: UpdateStrategy): boolean {
	if (strategy === "all") {
		return true;
	}

	const from = semver.valid(stripVersionPrefix(current));
	const to = semver.valid(stripVersionPrefix(latest));
	if (from === null || to === null) {
		return false;
	}

	const diff = semver.diff(from, to);
	if (strategy === "patch") {
		return diff === "patch" || diff === "prepatch";
	}
	return diff === "minor" || diff === "preminor" || diff === "patch" || diff === "prepatch";
}

function normaliseEntry(entry: string): string {
	return splitSourceRef(entry.trim()).base.replace(/\/+$/, "").toLowerCase();
}

/** Installed id and source repository of an update, in lower case. The repository is undefined without a source. */
function updateNames(update: UpdateInfo): {
	id: string;
	repository: string | undefined;
	repositoryName: string | undefined;
} {
	const id = formatExtensionId(update.extension.id).toLowerCase();
	const source = update.extension.manifest.source;
	if (!source) {
		return { id, repository: undefined, repositoryName: undefined };
	}
	const [owner, repositoryName] = splitSourceRef(source).base.toLowerCase().split("/");
	return {
		id,
		repository: repositoryName === undefined ? undefined : `${owner}/${repositoryName}`,
		repositoryName,
	};
}

function matchesAny(update: UpdateInfo, entries: readonly string[]): boolean {
	const names = updateNames(update);
	return entries.some((entry) => {
		const wanted = normaliseEntry(entry);
		if (wanted.includes("/")) {
			return wanted === names.id || wanted === names.repository;
		}
		return wanted === names.repositoryName;
	});
}

/**
 * Split updates into the ones a policy applies and the ones it skips.
 *
 * `include` and `exclude` entries match, ignoring case, the installed id (`owner/name`) or
 * the repository of the recorded source (`owner/repo`).
 * An entry without a slash matches the repository name under any owner.
 * `exclude` wins over `include`, and a commit update passes the strategy only under `all`.
 *
 * @param updates - Available updates
 * @param policy - Update policy of the project
 * @returns Updates to apply, and skipped updates with their reason, each in input order
 */
export function applyUpdatePolicy(
	updates: UpdateInfo[],
	policy: UpdatePolicy,
): { kept: UpdateInfo[]; skipped: SkippedUpdate[] } {
	const kept: UpdateInfo[] = [];
	const skipped: SkippedUpdate[] = [];

	for (const update of updates) {
		if (matchesAny(update, policy.exclude)) {
			skipped.push({ update, reason: "excluded" });
		} else if (policy.include.length > 0 && !matchesAny(update, policy.include)) {
			skipped.push({ update, reason: "not-included" });
		} else if (
			update.refKind === "commit"
				? policy.strategy !== "all"
				: !shouldApplyUpdate(update.currentVersion, update.latestVersion, policy.strategy)
		) {
			skipped.push({ update, reason: "strategy" });
		} else {
			kept.push(update);
		}
	}

	return { kept, skipped };
}
