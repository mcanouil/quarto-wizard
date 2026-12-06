/**
 * @title GitHub Releases Module
 * @description GitHub releases API client.
 *
 * Provides functions to query and resolve GitHub release versions.
 *
 * @module github
 */

import type { AuthConfig } from "../types/auth.js";
import { getAuthHeaders } from "../types/auth.js";
import { USER_AGENT } from "../constants.js";
import {
	AuthenticationError,
	NetworkError,
	RateLimitError,
	RepositoryNotFoundError,
	SamlSsoError,
	VersionError,
	isCancellationError,
} from "../errors.js";
import { fetchJson, fetchJsonPages, fetchRedirectLocation } from "../registry/http.js";
import { normaliseCommit } from "../types/manifest.js";

const GITHUB_API_BASE = "https://api.github.com";

/** Items per page for list endpoints, the GitHub maximum. */
const PER_PAGE = 100;

/** Pages read per list endpoint, which bounds the anonymous rate limit cost. */
const MAX_PAGES = 3;

/**
 * GitHub release information.
 */
export interface GitHubRelease {
	/** Release tag name (e.g., "v1.0.0"). */
	tagName: string;
	/** Release name/title. */
	name: string;
	/** URL to download the zipball. */
	zipballUrl: string;
	/** URL to download the tarball. */
	tarballUrl: string;
	/** URL to the release page. */
	htmlUrl: string;
	/** ISO timestamp when published. */
	publishedAt: string;
	/** Whether this is a prerelease. */
	prerelease: boolean;
	/** Whether this is a draft. */
	draft: boolean;
}

/**
 * GitHub tag information.
 */
export interface GitHubTag {
	/** Tag name. */
	name: string;
	/** Commit SHA. */
	sha: string;
	/** URL to download the zipball. */
	zipballUrl: string;
	/** URL to download the tarball. */
	tarballUrl: string;
}

/**
 * Raw release response from GitHub API.
 */
interface RawRelease {
	tag_name: string;
	name: string;
	zipball_url: string;
	tarball_url: string;
	html_url: string;
	published_at: string;
	prerelease: boolean;
	draft: boolean;
}

/**
 * Raw commit response from GitHub API.
 */
interface RawCommit {
	sha: string;
}

/**
 * Raw comparison response from GitHub API.
 */
interface RawComparison {
	status: CommitComparison;
}

/**
 * Raw tag response from GitHub API.
 */
interface RawTag {
	name: string;
	commit: { sha: string };
	zipball_url: string;
	tarball_url: string;
}

/**
 * Options for GitHub API requests.
 */
export interface GitHubOptions {
	/** Authentication configuration. */
	auth?: AuthConfig;
	/** Request timeout in milliseconds. */
	timeout?: number;
	/** Include prereleases when resolving versions. */
	includePrereleases?: boolean;
	/** AbortSignal for cancellation. */
	signal?: AbortSignal;
}

/**
 * Position of a head commit against a base commit.
 */
export type CommitComparison = "identical" | "ahead" | "behind" | "diverged";

/**
 * Get GitHub API headers.
 */
function getGitHubHeaders(auth?: AuthConfig): Record<string, string> {
	return {
		Accept: "application/vnd.github.v3+json",
		"User-Agent": USER_AGENT,
		...getAuthHeaders(auth, true),
	};
}

/**
 * Build a GitHub API URL with encoded path segments.
 */
function repoApiUrl(owner: string, repo: string, ...segments: string[]): string {
	const base = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
	return [base, ...segments.map(encodeURIComponent)].join("/");
}

/**
 * Construct a GitHub archive URL.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param ref - Git reference (tag, branch, or commit)
 * @param refType - Type of reference
 * @param format - Archive format
 * @returns Archive URL
 */
export function constructArchiveUrl(
	owner: string,
	repo: string,
	ref: string,
	refType: "tag" | "branch" | "commit",
	format: "zip" | "tarball" = "zip",
): string {
	const ext = format === "zip" ? ".zip" : ".tar.gz";
	const encodedOwner = encodeURIComponent(owner);
	const encodedRepo = encodeURIComponent(repo);
	const encodedRef = encodeURIComponent(ref);
	const baseUrl = `https://github.com/${encodedOwner}/${encodedRepo}/archive`;

	switch (refType) {
		case "tag":
			return `${baseUrl}/refs/tags/${encodedRef}${ext}`;
		case "branch":
			return `${baseUrl}/refs/heads/${encodedRef}${ext}`;
		case "commit":
			return `${baseUrl}/${encodedRef}${ext}`;
	}
}

/**
 * Handle GitHub API errors.
 *
 * A caller can give `context`: `notFoundSuggestion` replaces the suggestion of
 * a 404, and `wrapNetworkError` replaces a network error that no case below
 * maps, such as a 5xx, so that the caller can name what it was doing.
 */
function handleGitHubError(
	error: unknown,
	owner: string,
	repo: string,
	context: { notFoundSuggestion?: string; wrapNetworkError?: (error: NetworkError) => NetworkError } = {},
): never {
	if (error instanceof SamlSsoError || error instanceof RateLimitError) {
		throw error;
	}
	if (error instanceof NetworkError) {
		const status = error.statusCode;

		if (status === 401) {
			throw new AuthenticationError(
				`Authentication failed for ${owner}/${repo}. Status: 401. The GitHub token may be invalid or expired.`,
				{ cause: error },
			);
		}

		if (status === 403) {
			throw new AuthenticationError(
				`Access denied to ${owner}/${repo}. Status: 403. The GitHub token may not have access to this repository.`,
				{ cause: error },
			);
		}

		if (status === 404) {
			throw new RepositoryNotFoundError(`Repository not found: ${owner}/${repo}`, {
				suggestion: context.notFoundSuggestion ?? "Check if the repository exists and you have access to it",
			});
		}

		if (context.wrapNetworkError) {
			throw context.wrapNetworkError(error);
		}
	}

	throw error;
}

/**
 * Validate that a branch exists in a repository.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param branch - Branch name
 * @param options - GitHub options
 * @throws VersionError if branch does not exist
 */
export async function validateBranch(
	owner: string,
	repo: string,
	branch: string,
	options: GitHubOptions = {},
): Promise<void> {
	const { auth, timeout, signal } = options;
	const url = repoApiUrl(owner, repo, "branches", branch);

	try {
		await fetchJson(url, {
			headers: getGitHubHeaders(auth),
			timeout,
			retries: 1,
			signal,
		});
	} catch (error) {
		if (error instanceof NetworkError && error.statusCode === 404) {
			throw new VersionError(`Branch "${branch}" not found for ${owner}/${repo}`, {
				suggestion: `Check available branches at: https://github.com/${owner}/${repo}/branches`,
			});
		}
		handleGitHubError(error, owner, repo);
	}
}

/**
 * Validate that a tag exists in a repository.
 *
 * It asks for the tag itself, so it finds a tag that the tag list does not reach.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param tag - Tag name
 * @param options - GitHub options
 * @throws VersionError if tag does not exist
 */
export async function validateTag(
	owner: string,
	repo: string,
	tag: string,
	options: GitHubOptions = {},
): Promise<void> {
	const { auth, timeout, signal } = options;
	const url = repoApiUrl(owner, repo, "git", "ref", "tags", tag);

	try {
		await fetchJson(url, {
			headers: getGitHubHeaders(auth),
			timeout,
			retries: 1,
			signal,
		});
	} catch (error) {
		if (error instanceof NetworkError && error.statusCode === 404) {
			throw new VersionError(`Tag "${tag}" not found for ${owner}/${repo}`, {
				suggestion: `Check available tags at: https://github.com/${owner}/${repo}/tags`,
			});
		}
		handleGitHubError(error, owner, repo);
	}
}

/**
 * Validate that a commit exists in a repository.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param commit - Commit SHA
 * @param options - GitHub options
 * @throws VersionError if commit does not exist
 */
export async function validateCommit(
	owner: string,
	repo: string,
	commit: string,
	options: GitHubOptions = {},
): Promise<void> {
	const { auth, timeout, signal } = options;
	const url = repoApiUrl(owner, repo, "commits", commit);

	try {
		await fetchJson(url, {
			headers: getGitHubHeaders(auth),
			timeout,
			retries: 1,
			signal,
		});
	} catch (error) {
		if (error instanceof NetworkError && error.statusCode === 404) {
			const shortCommit = commit.substring(0, 7);
			throw new VersionError(`Commit "${shortCommit}" not found for ${owner}/${repo}`, {
				suggestion: `Check commits at: https://github.com/${owner}/${repo}/commits`,
			});
		}
		handleGitHubError(error, owner, repo);
	}
}

/**
 * Fetch releases for a repository.
 *
 * At most the first 300 releases (three pages of 100) are read.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param options - GitHub options
 * @returns Array of releases
 */
export async function fetchReleases(
	owner: string,
	repo: string,
	options: GitHubOptions = {},
): Promise<GitHubRelease[]> {
	const { auth, timeout, includePrereleases = false, signal } = options;
	const url = `${repoApiUrl(owner, repo, "releases")}?per_page=${PER_PAGE}`;

	try {
		const raw = await fetchJsonPages<RawRelease>(
			url,
			{ headers: getGitHubHeaders(auth), timeout, retries: 2, signal },
			MAX_PAGES,
		);

		return raw
			.filter((r) => !r.draft && (includePrereleases || !r.prerelease))
			.map((r) => ({
				tagName: r.tag_name,
				name: r.name,
				zipballUrl: r.zipball_url,
				tarballUrl: r.tarball_url,
				htmlUrl: r.html_url,
				publishedAt: r.published_at,
				prerelease: r.prerelease,
				draft: r.draft,
			}));
	} catch (error) {
		handleGitHubError(error, owner, repo);
	}
}

/**
 * Fetch tags for a repository.
 *
 * At most the first 300 tags (three pages of 100) are read.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param options - GitHub options
 * @returns Array of tags
 */
export async function fetchTags(owner: string, repo: string, options: GitHubOptions = {}): Promise<GitHubTag[]> {
	const { auth, timeout, signal } = options;
	const url = `${repoApiUrl(owner, repo, "tags")}?per_page=${PER_PAGE}`;

	try {
		const raw = await fetchJsonPages<RawTag>(
			url,
			{ headers: getGitHubHeaders(auth), timeout, retries: 2, signal },
			MAX_PAGES,
		);

		return raw.map((t) => ({
			name: t.name,
			sha: t.commit.sha,
			zipballUrl: t.zipball_url,
			tarballUrl: t.tarball_url,
		}));
	} catch (error) {
		handleGitHubError(error, owner, repo);
	}
}

/**
 * Fetch the latest commit of a branch of a repository, the default branch unless `ref` is set.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param options - GitHub options, an optional `ref` (branch, tag or commit), and an optional `path` to keep only the commits that change it
 * @returns Full commit SHA, or null when the branch has no commit
 */
export async function fetchLatestCommit(
	owner: string,
	repo: string,
	options: GitHubOptions & { path?: string; ref?: string } = {},
): Promise<string | null> {
	const { auth, timeout, signal, path, ref } = options;
	const refQuery = ref ? `&sha=${encodeURIComponent(ref)}` : "";
	const pathQuery = path ? `&path=${encodeURIComponent(path)}` : "";
	const url = `${repoApiUrl(owner, repo, "commits")}?per_page=1${refQuery}${pathQuery}`;

	try {
		const raw = await fetchJson<RawCommit[]>(url, {
			headers: getGitHubHeaders(auth),
			timeout,
			retries: 2,
			signal,
		});
		return raw[0]?.sha ?? null;
	} catch (error) {
		handleGitHubError(error, owner, repo);
	}
}

/** Archive of the default branch on `codeload.github.com`, which names its commit. */
const CODELOAD_COMMIT_PATH = /^\/[^/]+\/[^/]+\/(?:tar\.gz|zip)\/([0-9a-f]{40})$/i;

/** Archive of the default branch of a renamed repository, on `github.com`. */
const RENAMED_ARCHIVE_PATH = /^\/[^/]+\/[^/]+\/archive\/HEAD\.tar\.gz$/;

const DEFAULT_BRANCH_HEAD_SUGGESTION =
	"Check your internet connection and try again. If a proxy sits between you and github.com, check that it passes redirects through unchanged";

/**
 * Fetch the head commit of the default branch of a repository.
 *
 * GitHub serves the default branch at `archive/HEAD` and redirects it to an
 * archive named by its commit, so the default branch is never named and no
 * GitHub API request is made. The redirect of a renamed repository is
 * followed once.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param options - GitHub options
 * @returns Full commit SHA in lower case
 * @throws NetworkError when the redirect does not name a commit
 */
export async function fetchDefaultBranchHead(
	owner: string,
	repo: string,
	options: GitHubOptions = {},
): Promise<string> {
	const { auth, timeout, signal } = options;
	const httpOptions = { headers: getAuthHeaders(auth, true), timeout, retries: 2, signal };
	const archiveUrl = constructArchiveUrl(owner, repo, "HEAD", "commit", "tarball");

	try {
		let location = new URL(await fetchRedirectLocation(archiveUrl, httpOptions));
		// The token goes with this request, so only the github.com origin is followed, and without a query.
		if (location.origin === "https://github.com" && RENAMED_ARCHIVE_PATH.test(location.pathname)) {
			location = new URL(await fetchRedirectLocation(`${location.origin}${location.pathname}`, httpOptions));
		}
		const commit = location.hostname === "codeload.github.com" ? CODELOAD_COMMIT_PATH.exec(location.pathname) : null;
		if (!commit) {
			throw new NetworkError(`unexpected redirect to ${location.origin}${location.pathname}`);
		}
		return normaliseCommit(commit[1]);
	} catch (error) {
		if (auth?.githubToken && error instanceof NetworkError && error.statusCode === 404) {
			await throwSamlSsoError(owner, repo, options);
		}
		handleGitHubError(error, owner, repo, {
			// GitHub also answers 404 for the archive of a repository without a commit.
			notFoundSuggestion:
				"Check that the repository exists, that you have access to it, and that it has at least one commit",
			wrapNetworkError: (cause) =>
				new NetworkError(`Cannot read the default branch head of ${owner}/${repo} from GitHub: ${cause.message}`, {
					statusCode: cause.statusCode,
					cause,
					suggestion: DEFAULT_BRANCH_HEAD_SUGGESTION,
				}),
		});
	}
}

/**
 * Throw the SAML SSO error of a repository, if the API reports one.
 *
 * Only the API sends the `X-GitHub-SSO` header. `github.com` answers 404 to a
 * token that SAML SSO blocks, so one API request tells that case apart from a
 * missing repository. Any other answer returns, and the caller keeps its own
 * error.
 */
async function throwSamlSsoError(owner: string, repo: string, options: GitHubOptions): Promise<void> {
	const { auth, timeout, signal } = options;
	try {
		await fetchJson(repoApiUrl(owner, repo), { headers: getGitHubHeaders(auth), timeout, retries: 0, signal });
	} catch (error) {
		if (error instanceof SamlSsoError || isCancellationError(error)) {
			throw error;
		}
	}
}

/**
 * Compare two commits of a repository.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param base - Base commit
 * @param head - Head commit
 * @param options - GitHub options
 * @returns Position of `head` against `base`
 */
export async function compareCommits(
	owner: string,
	repo: string,
	base: string,
	head: string,
	options: GitHubOptions = {},
): Promise<CommitComparison> {
	const { auth, timeout, signal } = options;
	const url = `${repoApiUrl(owner, repo, "compare", `${base}...${head}`)}?per_page=1`;

	try {
		const raw = await fetchJson<RawComparison>(url, {
			headers: getGitHubHeaders(auth),
			timeout,
			retries: 2,
			signal,
		});
		return raw.status;
	} catch (error) {
		handleGitHubError(error, owner, repo);
	}
}
