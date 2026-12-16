/**
 * @title Update Policy Module
 * @description Decides which available updates a project policy applies.
 *
 * @module config
 */

import * as semver from "semver";
import type { InstalledExtension } from "../filesystem/discovery.js";
import type { UpdateInfo } from "../operations/update.js";
import { formatExtensionId } from "../types/extension.js";
import {
	type GitHubLocator,
	formatGitHubLocator,
	getEffectiveSourceType,
	splitSourceRef,
	tryParseGitHubLocator,
} from "../types/manifest.js";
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
 * `patch` allows a change that keeps the major and minor numbers, and `minor` one that keeps the major number.
 * A prerelease counts by its numbers, so `1.0.0-rc.1` to `1.0.0` is a patch change.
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

	const sameMajor = semver.major(from) === semver.major(to);
	if (strategy === "minor") {
		return sameMajor;
	}
	return sameMajor && semver.minor(from) === semver.minor(to);
}

interface PolicyEntry {
	value: string;
	hasOwner: boolean;
}

function trimTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value[end - 1] === "/") {
		end -= 1;
	}
	return value.slice(0, end);
}

function toPolicyEntries(entries: readonly string[]): PolicyEntry[] {
	return entries.map((entry) => {
		const value = trimTrailingSlashes(splitSourceRef(entry.trim()).base).toLowerCase();
		return { value, hasOwner: value.includes("/") };
	});
}

/** Installed id, and `owner/repo`, full base and repository name of the source, in lower case. */
interface UpdateNames {
	id: string;
	repository: string | null;
	sourceBase: string | null;
	repositoryName: string | null;
}

/**
 * The GitHub repository an installed extension came from, in lower case.
 * A `@version` suffix is dropped.
 *
 * @param extension - The installed extension.
 * @returns The locator, or `null` when the extension has no source or its source is not GitHub or the registry.
 */
export function installedSourceLocator(extension: InstalledExtension): GitHubLocator | null {
	const { manifest } = extension;
	const sourceType = getEffectiveSourceType(manifest);
	if (!manifest.source || (sourceType !== "github" && sourceType !== "registry")) {
		return null;
	}
	return tryParseGitHubLocator(splitSourceRef(manifest.source).base.toLowerCase());
}

function updateNames(update: UpdateInfo): UpdateNames {
	const locator = installedSourceLocator(update.extension);
	return {
		id: formatExtensionId(update.extension.id).toLowerCase(),
		repository: locator && `${locator.owner}/${locator.repo}`,
		sourceBase: locator && formatGitHubLocator(locator),
		repositoryName: locator && locator.repo,
	};
}

function matchesAny(names: UpdateNames, entries: readonly PolicyEntry[]): boolean {
	return entries.some(({ value, hasOwner }) =>
		hasOwner
			? value === names.id || value === names.repository || value === names.sourceBase
			: value === names.repositoryName,
	);
}

/**
 * Split updates into the ones a policy applies and the ones it skips.
 *
 * `include` and `exclude` entries match, ignoring case, the installed id (`owner/name`),
 * the repository of the recorded source (`owner/repo`), or its full base (`owner/repo/subdirectory`).
 * An entry without a slash matches the repository name under any owner, as `--source` does, and not the
 * installed extension name: `quarto-iconify` matches `mcanouil/iconify` installed from `mcanouil/quarto-iconify`,
 * and `iconify` does not.
 * `exclude` wins over `include`. A commit is not semver, so a commit update passes the strategy only under `all`.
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

	const include = toPolicyEntries(policy.include);
	const exclude = toPolicyEntries(policy.exclude);

	for (const update of updates) {
		const names = updateNames(update);
		if (matchesAny(names, exclude)) {
			skipped.push({ update, reason: "excluded" });
		} else if (include.length > 0 && !matchesAny(names, include)) {
			skipped.push({ update, reason: "not-included" });
		} else if (!shouldApplyUpdate(update.currentVersion, update.latestVersion, policy.strategy)) {
			skipped.push({ update, reason: "strategy" });
		} else {
			kept.push(update);
		}
	}

	return { kept, skipped };
}
