/**
 * @title Install Source Module
 * @description Targets of Reinstall and Change Update Source.
 *
 * Computes what a reinstall and a change of update source install, and what
 * they write in the install record. The VS Code layer installs the result.
 *
 * @module operations
 */

import * as semver from "semver";
import type { InstalledExtension } from "../filesystem/discovery.js";
import {
	getEffectiveSourceType,
	recordedTrack,
	shortCommit,
	splitSourceRef,
	tryParseGitHubLocator,
	type GitHubLocator,
	type InstallTrack,
} from "../types/manifest.js";
import { parseVersionSpec, type VersionSpec } from "../types/extension.js";
import type { InstallSource } from "./install.js";
import { normaliseVersion, resolveLatestTag, type LatestTag } from "../github/latest.js";
import { fetchRawFile } from "../github/raw.js";
import { installedVersionFloor, readSubdirectoryVersion } from "./versions.js";
import type { GitHubOptions } from "../github/releases.js";
import { resolveDefaultBranchCommit } from "../github/resolve.js";
import { NoVersionTagError } from "../errors.js";

/**
 * What an install of a GitHub extension downloads and what it records.
 */
export interface InstallTarget {
	/**
	 * Source to download. Its version says whether the ref is a tag, a commit or a
	 * branch, so a tag such as `2` installs as a tag.
	 */
	source: InstallSource;
	/** Source to write in the record, in place of the typed form of `source`. */
	recordSource?: string;
	/** What updates of the install follow. */
	track: InstallTrack;
}

/**
 * GitHub install source of a repository, or of one of its subdirectories, at a version.
 */
export function githubInstallSource(locator: GitHubLocator, version: VersionSpec): InstallSource {
	const { owner, repo, subdirectory } = locator;
	return { type: "github", owner, repo, ...(subdirectory && { subdirectory }), version };
}

/**
 * Target of a change of update source.
 */
export interface SourceChange extends InstallTarget {
	/** Display of the target: the tag, or "<branch> @ <7-char commit>". */
	targetLabel: string;
	/** Installed manifest version, as shown in "(now ...)". */
	currentVersion: string | null;
	/** Whether the target tag is below the installed version. */
	isDowngrade: boolean;
}

interface GitHubSource {
	locator: GitHubLocator;
	base: string;
}

function parseGitHubSource(extension: InstalledExtension): GitHubSource | null {
	const source = extension.manifest.source;
	if (!source) {
		return null;
	}
	// url and local sources have no repository to install from.
	const sourceType = getEffectiveSourceType(extension.manifest);
	if (sourceType !== "github" && sourceType !== "registry") {
		return null;
	}
	const { base } = splitSourceRef(source);
	const locator = tryParseGitHubLocator(base);
	return locator ? { locator, base } : null;
}

/**
 * Compute the target of a reinstall, which keeps the update mode and the files.
 *
 * In tag mode it installs the recorded ref, or the latest tag when the record
 * names none. A commit ref in tag mode is installed at that commit and
 * recorded without it. In branch mode and for a pinned install it installs
 * the recorded commit.
 *
 * @param extension - Installed extension
 * @returns Target to install, or null when the source is not on GitHub
 */
export function reinstallTarget(extension: InstalledExtension): InstallTarget | null {
	const parsed = parseGitHubSource(extension);
	if (!parsed) {
		return null;
	}
	const source = extension.manifest.source as string;
	const { locator } = parsed;
	const track = recordedTrack(extension.record);
	const commit = extension.record?.commit;
	const atCommit = (commitRef: string) => githubInstallSource(locator, { type: "commit", commit: commitRef });

	if (track === "commit") {
		if (commit) {
			return { source: atCommit(commit), recordSource: source, track };
		}
		const { ref } = splitSourceRef(source);
		return ref === undefined ? null : { source: atCommit(ref), track };
	}
	if (track === "branch") {
		if (commit) {
			return { source: atCommit(commit), recordSource: source, track };
		}
		// A branch ref is never a commit or a tag, even when its name looks like one.
		const { ref } = splitSourceRef(source);
		const version: VersionSpec = ref === undefined ? { type: "latest" } : { type: "branch", branch: ref };
		return { source: githubInstallSource(locator, version), track };
	}
	const version = recordedVersion(source);
	if (version.type === "commit") {
		// Quarto Wizard 3 named a commit for a repository without a release. The record keeps the
		// source without that ref, so the install goes on following tags.
		return { source: githubInstallSource(locator, version), recordSource: parsed.base, track: "tag" };
	}
	return { source: githubInstallSource(locator, version), track: "tag" };
}

/**
 * Version that the ref of a tag-mode source names. A ref that is
 * a version, such as `2` or `20240101`, is a tag even when it reads as a branch
 * or a commit.
 */
function recordedVersion(source: string): VersionSpec {
	const { ref } = splitSourceRef(source);
	if (ref === undefined) {
		return { type: "latest" };
	}
	const version = parseVersionSpec(ref);
	const readsAsTag = version.type === "branch" || version.type === "commit";
	return readsAsTag && normaliseVersion(ref) !== null ? { type: "tag", tag: ref } : version;
}

/**
 * Compute the target of a change of update source.
 *
 * Branch mode targets the head of the default branch. Tag mode targets the
 * latest version tag, which can be below the installed version, and drops an
 * explicit branch or a pinned commit.
 *
 * @param extension - Installed extension
 * @param options - GitHub options, and the update mode to change to
 * @returns Target to install, or null when the source is not on GitHub
 * @throws NoVersionTagError when tag mode finds no version tag in the repository
 * @throws RepositoryNotFoundError or NetworkError when the head of the default branch cannot be read
 */
export async function planSourceChange(
	extension: InstalledExtension,
	options: GitHubOptions & { to: "tag" | "branch" },
): Promise<SourceChange | null> {
	const parsed = parseGitHubSource(extension);
	if (!parsed) {
		return null;
	}
	const installed = extension.manifest.version;
	const currentVersion = installed || null;

	const { to, ...githubOptions } = options;
	if (to === "branch") {
		return headTarget(parsed, currentVersion, githubOptions);
	}

	const { locator } = parsed;
	const latest = await resolveLatestTag(locator.owner, locator.repo, { ...githubOptions, currentVersion: installed });
	if (!latest) {
		throw new NoVersionTagError(`${locator.owner}/${locator.repo}`);
	}
	return {
		source: githubInstallSource(locator, { type: "tag", tag: latest.tagName }),
		track: "tag",
		targetLabel: latest.tagName,
		currentVersion,
		isDowngrade: await isBelowInstalled(extension, parsed, latest, githubOptions),
	};
}

/**
 * Target of a change of update source to the head of the default branch.
 *
 * @throws RepositoryNotFoundError or NetworkError when the head of the default branch cannot be read
 */
async function headTarget(
	{ locator, base }: GitHubSource,
	currentVersion: string | null,
	options: GitHubOptions,
): Promise<SourceChange> {
	const { commit } = await resolveDefaultBranchCommit(locator.owner, locator.repo, {
		...options,
		path: locator.subdirectory,
	});
	return {
		source: githubInstallSource(locator, { type: "commit", commit }),
		recordSource: base,
		track: "branch",
		targetLabel: `default branch @ ${shortCommit(commit)}`,
		currentVersion,
		isDowngrade: false,
	};
}

/**
 * Whether the target tag holds a version below the installed one.
 *
 * A subdirectory source compares the version in its manifest at the tag,
 * because the version of the tag belongs to the whole repository. A version
 * that cannot be read is not a downgrade.
 */
async function isBelowInstalled(
	extension: InstalledExtension,
	{ locator }: GitHubSource,
	tag: LatestTag,
	options: GitHubOptions,
): Promise<boolean> {
	const installed = extension.manifest.version;
	const targetVersion = locator.subdirectory
		? await readSubdirectoryVersion(locator.subdirectory, extension.id, (filePath) =>
				fetchRawFile(locator.owner, locator.repo, tag.tagName, filePath, options),
			)
		: tag.version;
	if (targetVersion === null) {
		return false;
	}
	const installedVersion = normaliseVersion(installed);
	if (installedVersion !== null) {
		return semver.lt(targetVersion, installedVersion);
	}
	// A development build such as "1.0.0.9000" is ahead of the tag equal to its first parts.
	const floor = installedVersionFloor(installed, null);
	return floor !== null && semver.lte(targetVersion, floor);
}
