/**
 * @title GitHub Version Resolution Module
 * @description Resolution of a version specification to a downloadable reference.
 *
 * @module github
 */

import type { VersionSpec } from "../types/extension.js";
import { normaliseCommit, shortCommit, type InstallTrack } from "../types/manifest.js";
import { SamlSsoError, VersionError, isCancellationError } from "../errors.js";
import {
	constructArchiveUrl,
	fetchDefaultBranchHead,
	fetchLatestCommit,
	fetchReleases,
	fetchTags,
	validateBranch,
	validateCommit,
	validateTag,
	type GitHubOptions,
} from "./releases.js";
import { resolveLatestTag } from "./latest.js";

/**
 * Options for version resolution.
 */
export interface ResolveVersionOptions extends GitHubOptions {
	/**
	 * Repository subdirectory that is installed. Without a tag, the commit
	 * recorded is the latest commit that changes this path.
	 */
	path?: string;
	/**
	 * What a `latest` version follows: the latest tag (default), or the head of
	 * the default branch. The other version types ignore it.
	 */
	track?: InstallTrack;
}

/**
 * Result of version resolution.
 */
export interface ResolvedVersion {
	/** Resolved tag/version name. */
	tagName: string;
	/** URL to download the zipball. */
	zipballUrl: string;
	/** URL to download the tarball. */
	tarballUrl: string;
	/** Full commit SHA in lower case, if resolved to a commit. */
	commitSha?: string;
	/** Whether the archive is that of a release or a tag. */
	fromTag: boolean;
}

/**
 * Resolve a version specification to a release or tag.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param version - Version specification
 * @param options - Resolution options
 * @returns Resolved release/tag info with download URL
 */
export async function resolveVersion(
	owner: string,
	repo: string,
	version: VersionSpec,
	options: ResolveVersionOptions = {},
): Promise<ResolvedVersion> {
	const { track = "tag" } = options;

	switch (version.type) {
		case "latest": {
			const latest = track === "tag" ? await resolveLatestTag(owner, repo, options) : null;
			if (latest) {
				return {
					tagName: latest.tagName,
					zipballUrl: latest.zipballUrl,
					tarballUrl: latest.tarballUrl,
					fromTag: true,
				};
			}
			return resolveBranchHead(owner, repo, undefined, options);
		}

		case "tag":
		case "exact": {
			const tagName = version.type === "tag" ? version.tag : `v${version.version}`;

			const releases = await fetchReleases(owner, repo, options);
			const release = releases.find((r) => r.tagName === tagName);
			if (release) {
				return {
					tagName: release.tagName,
					zipballUrl: release.zipballUrl,
					tarballUrl: release.tarballUrl,
					fromTag: true,
				};
			}

			const tags = await fetchTags(owner, repo, options);
			const tag = tags.find((t) => t.name === tagName);
			if (tag) {
				return {
					tagName: tag.name,
					zipballUrl: tag.zipballUrl,
					tarballUrl: tag.tarballUrl,
					fromTag: true,
				};
			}

			const missing = new VersionError(`Version "${tagName}" not found for ${owner}/${repo}`, {
				suggestion: `Check available releases at: https://github.com/${owner}/${repo}/releases`,
			});
			// The lists stop after a number of pages, and a ref shaped like a version can name a branch.
			if (await refExists(() => validateTag(owner, repo, tagName, options))) {
				return tagArchive(owner, repo, tagName);
			}
			if (version.type === "tag" && (await refExists(() => validateBranch(owner, repo, tagName, options)))) {
				return resolveBranchHead(owner, repo, tagName, options);
			}
			throw missing;
		}

		case "commit": {
			const commitRef = version.commit;
			// Validate commit exists before constructing URL
			await validateCommit(owner, repo, commitRef, options);
			return {
				tagName: shortCommit(commitRef),
				...commitArchive(owner, repo, commitRef),
				commitSha: normaliseCommit(commitRef),
				fromTag: false,
			};
		}

		case "branch": {
			try {
				await validateBranch(owner, repo, version.branch, options);
			} catch (error) {
				// A ref that is not shaped like a version can still name a tag.
				if (
					error instanceof VersionError &&
					(await refExists(() => validateTag(owner, repo, version.branch, options)))
				) {
					return tagArchive(owner, repo, version.branch);
				}
				throw error;
			}
			return resolveBranchHead(owner, repo, version.branch, options);
		}
	}
}

/**
 * Whether a ref check passes: true when it resolves, false when it throws `VersionError`.
 * Any other error, such as a rate limit, propagates.
 */
async function refExists(check: () => Promise<void>): Promise<boolean> {
	try {
		await check();
		return true;
	} catch (error) {
		if (error instanceof VersionError) {
			return false;
		}
		throw error;
	}
}

/** Archive of a tag that the release and tag lists did not give. */
function tagArchive(owner: string, repo: string, tag: string): ResolvedVersion {
	return {
		tagName: tag,
		zipballUrl: constructArchiveUrl(owner, repo, tag, "tag", "zip"),
		tarballUrl: constructArchiveUrl(owner, repo, tag, "tag", "tarball"),
		fromTag: true,
	};
}

/**
 * Resolve the head of a branch, the default branch when `branch` is not set.
 *
 * The head is downloaded by its commit, so the files match the commit that is
 * recorded even when the branch moves during the install. The default branch
 * is never named: its head comes from the `archive/HEAD` redirect, and a
 * subdirectory records the latest commit of its path at that head. An explicit
 * branch without a commit falls back to the branch archive.
 */
async function resolveBranchHead(
	owner: string,
	repo: string,
	branch: string | undefined,
	options: ResolveVersionOptions,
): Promise<ResolvedVersion> {
	if (branch === undefined) {
		const { head, commit: commitSha } = await resolveDefaultBranchCommit(owner, repo, options);
		return {
			tagName: shortCommit(commitSha),
			...commitArchive(owner, repo, head),
			commitSha,
			fromTag: false,
		};
	}
	const commit = await lookUpLatestCommit(owner, repo, { ...options, ref: branch });
	if (commit) {
		const commitSha = normaliseCommit(commit);
		return {
			tagName: branch,
			...commitArchive(owner, repo, commitSha),
			commitSha,
			fromTag: false,
		};
	}
	return {
		tagName: branch,
		zipballUrl: constructArchiveUrl(owner, repo, branch, "branch", "zip"),
		tarballUrl: constructArchiveUrl(owner, repo, branch, "branch", "tarball"),
		fromTag: false,
	};
}

/**
 * Resolve the commit that an install of the default branch records.
 *
 * `head` is the head of the default branch, read from its `archive/HEAD`
 * redirect, and is the commit to download. `commit` is the latest commit of
 * `path` at that head, or `head` itself for the repository root or when the
 * path lookup fails.
 */
export async function resolveDefaultBranchCommit(
	owner: string,
	repo: string,
	options: GitHubOptions & { path?: string },
): Promise<{ head: string; commit: string }> {
	const head = await fetchDefaultBranchHead(owner, repo, options);
	const pathCommit = options.path ? await lookUpLatestCommit(owner, repo, { ...options, ref: head }) : undefined;
	return { head, commit: normaliseCommit(pathCommit ?? head) };
}

/**
 * Archive URLs of a commit.
 */
function commitArchive(owner: string, repo: string, commit: string): { zipballUrl: string; tarballUrl: string } {
	return {
		zipballUrl: constructArchiveUrl(owner, repo, commit, "commit", "zip"),
		tarballUrl: constructArchiveUrl(owner, repo, commit, "commit", "tarball"),
	};
}

/**
 * Look up the latest commit of a ref, so that an install records the commit
 * it installed. A failed lookup returns `undefined`, so the install still goes
 * ahead: from the branch archive without a commit for an explicit branch, or
 * with the head commit for a subdirectory of the default branch. A SAML SSO
 * error and a cancellation are rethrown, because the user must act on them.
 */
async function lookUpLatestCommit(
	owner: string,
	repo: string,
	options: GitHubOptions & { path?: string; ref?: string },
): Promise<string | undefined> {
	try {
		return (await fetchLatestCommit(owner, repo, options)) ?? undefined;
	} catch (error) {
		if (error instanceof SamlSsoError || isCancellationError(error)) {
			throw error;
		}
		return undefined;
	}
}
