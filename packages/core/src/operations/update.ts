/**
 * @title Extension Update Module
 * @description Extension update operations.
 *
 * Handles checking for and applying updates to installed extensions.
 *
 * @module operations
 */

import * as semver from "semver";
import type { AuthConfig } from "../types/auth.js";
import type { ExtensionId, VersionSpec } from "../types/extension.js";
import { formatExtensionId } from "../types/extension.js";
import {
	formatGitHubLocator,
	getEffectiveSourceType,
	normaliseCommit,
	recordedCommit,
	recordedTrack,
	shortCommit,
	splitSourceRef,
	tryParseGitHubLocator,
	type InstallTrack,
} from "../types/manifest.js";
import {
	discoverInstalledExtensions,
	findInstalledExtension,
	type InstalledExtension,
} from "../filesystem/discovery.js";
import type { LocalEdit } from "../filesystem/sourceRecord.js";
import type { Registry, RegistryEntry } from "../types/registry.js";
import { fetchRegistry, type RegistryOptions } from "../registry/fetcher.js";
import { lookupRegistryEntry } from "../registry/search.js";
import { isEmbeddedInInstalledParent } from "../filesystem/projects.js";
import { compareCommits, fetchDefaultBranchHead, fetchLatestCommit, type GitHubOptions } from "../github/releases.js";
import { fetchRawFile } from "../github/raw.js";
import { normaliseVersion, resolveLatestTag, type LatestTag } from "../github/latest.js";
import { createLimiter } from "../concurrency.js";
import { install, type ValidateQuartoVersionCallback } from "./install.js";
import { githubInstallSource, type InstallTarget } from "./source.js";
import { installedVersionFloor, readSubdirectoryVersion, recordedRefVersion } from "./versions.js";
import {
	AuthenticationError,
	CancellationError,
	ExtensionError,
	LocalEditsError,
	NetworkError,
	RateLimitError,
	RepositoryNotFoundError,
	SamlSsoError,
	getErrorMessage,
	isCancellationError,
} from "../errors.js";

/**
 * Where an update check looked for the latest version.
 */
export type UpdateCheckSource = "github" | "registry";

/**
 * Information about an available update.
 */
export interface UpdateInfo {
	/** Extension with update available. */
	extension: InstalledExtension;
	/** Project directory the extension is installed in. */
	projectDir: string;
	/** Current installed version, or the installed commit for a commit comparison. */
	currentVersion: string;
	/** Latest available version, or the latest commit for a commit comparison. */
	latestVersion: string;
	/** Tag or seven-character commit to show for the update. */
	latestRef: string;
	/** Whether `latestRef` is a tag or a commit. */
	refKind: "tag" | "commit";
	/** Where the latest version was found. */
	checkedOn: UpdateCheckSource;
	/** URL to the release, or to the repository when there is no release. */
	releaseUrl: string | null;
	/**
	 * What the update installs and records. Its source names the tag, or the full commit so that
	 * the install downloads exactly the commit the check saw. It keeps the update mode of the
	 * installed extension, and a commit update sets `recordSource`: the recorded source in branch
	 * mode, and the source without a ref in tag mode.
	 */
	target: InstallTarget;
}

/**
 * A repository that could not be checked.
 */
export interface RepositoryFailure {
	/** Repository as `owner/repo`. */
	repository: string;
	/** Reason of the failure. */
	message: string;
	/**
	 * Projects that hold an extension of the repository.
	 * They follow the order of `UpdateCheckOptions.projectDirs`, without duplicates.
	 */
	projectDirs: string[];
}

/**
 * An extension that could not be checked before any repository was looked up:
 * its manifest cannot be read, or the target names no single installed extension.
 */
export interface ExtensionFailure {
	/** Extension id, or the target as given when it matches several owners. */
	extension: string;
	/** Project directory where the failure happened. */
	projectDir: string;
	/** Folder of an extension whose manifest cannot be read. Set only then. */
	directory?: string;
	/** Reason of the failure. */
	message: string;
}

/**
 * A failure that stops the update check as a whole.
 */
export interface UpdateCheckFailure {
	/** Kind of failure. */
	kind: "rate-limited" | "unauthorised" | "network";
	/** Reason of the failure. */
	message: string;
	/** When the rate limit resets, set only on a `"rate-limited"` failure that GitHub gave a reset time for. */
	resetAt?: Date;
	/**
	 * Projects that the failure concerns, in the order of `UpdateCheckOptions.projectDirs`.
	 * On `UpdateCheckResult.checkFailure`, the projects whose check it stopped.
	 * On `UpdateCheckResult.fallbackReason`, the projects that fell back to the registry.
	 * The other projects were checked on GitHub in full.
	 */
	projectDirs?: string[];
}

/**
 * Result of an update check.
 */
export interface UpdateCheckResult {
	/** Where the check as a whole looked for the latest versions: `"registry"` when at least one extension fell back to it. */
	checkedOn: UpdateCheckSource;
	/** Available updates, in the order of the project directories. */
	updates: UpdateInfo[];
	/** Repositories that could not be checked, one entry each. */
	repositoryFailures: RepositoryFailure[];
	/** Extensions that could not be checked, one entry for each project and extension. */
	extensionFailures: ExtensionFailure[];
	/** Set when the check could not complete. */
	checkFailure?: UpdateCheckFailure;
	/** Why GitHub refused, set when at least one extension fell back to the registry. */
	fallbackReason?: UpdateCheckFailure;
}

/**
 * Options for checking updates.
 */
export interface UpdateCheckOptions extends RegistryOptions {
	/** Project directories to check. */
	projectDirs: string[];
	/** Specific extension to check (all if omitted). */
	extension?: ExtensionId;
	/**
	 * Keeps only the installed extensions for which it returns true.
	 * It runs in every project, after the embedded extensions are left out.
	 * An unreadable manifest is reported only when the filter keeps it.
	 */
	filter?: (extension: InstalledExtension) => boolean;
	/**
	 * Where to look for the latest versions.
	 *
	 * Both modes check every extension on GitHub, with or without a token.
	 * `"auto"` (default) falls back to the registry when GitHub refuses the
	 * check: a rate limit, a rejected token or a network failure. Only the
	 * refused extensions that the registry lists fall back.
	 * `"github"` never falls back.
	 */
	source?: "auto" | "github";
	/** Authentication configuration for the GitHub lookups. */
	auth?: AuthConfig;
}

/**
 * Options for applying updates.
 */
export interface UpdateOptions extends UpdateCheckOptions {
	/** Progress callback. */
	onProgress?: (info: { extension: string; phase: string; message: string }) => void;
	/**
	 * Asked before an update is written when the new manifest has `quarto-required`.
	 * A refusal skips that update with the reason `quarto-version`, and the other updates continue.
	 * Without it, the requirements are not checked.
	 */
	validateQuartoVersion?: ValidateQuartoVersionCallback;
}

/**
 * Result of update operation.
 */
export interface UpdateResult {
	/** Successfully updated extensions. */
	updated: {
		extension: InstalledExtension;
		previousVersion: string;
		newVersion: string;
	}[];
	/**
	 * Skipped extensions with reasons.
	 * An extension with local changes has the reason `local-edits` and lists its edits.
	 * An update that `validateQuartoVersion` refused has the reason `quarto-version`.
	 */
	skipped: {
		extension: InstalledExtension;
		reason: string;
		edits?: LocalEdit[];
	}[];
	/** Failed updates with errors. */
	failed: {
		extension: InstalledExtension;
		error: string;
	}[];
}

/**
 * An installed extension whose source points to a GitHub repository.
 */
interface UpdateCandidate {
	extension: InstalledExtension;
	projectDir: string;
	/** Source without its ref, as recorded in the manifest. */
	base: string;
	owner: string;
	repo: string;
	/** Repository as `owner/repo`, or the extension name when it matches several owners. */
	fullName: string;
	/** Seven-character installed commit, from the record or from a commit ref of the source. */
	currentCommit: string | null;
	/** Repository subdirectory the extension was installed from, absent for the repository root. */
	subdirectory?: string;
	/** Update mode of the install record. */
	track: InstallTrack;
	/** Branch that a branch-mode source names, absent for the default branch and in tag mode. */
	branch?: string;
	/** Ref that a tag-mode source names, when its record also names a commit. */
	tagRef?: string;
}

/**
 * GitHub lookups shared by every extension of one check, so that each
 * repository is resolved once.
 */
interface GitHubLookups {
	latestTag(candidate: UpdateCandidate): Promise<LatestTag | null>;
	latestCommit(candidate: UpdateCandidate): Promise<string | null>;
	/**
	 * Normalised version in the manifest of the candidate subdirectory at a ref,
	 * or null when there is none or when it cannot be read.
	 */
	subdirectoryVersion(candidate: UpdateCandidate, ref: string): Promise<string | null>;
	/** Whether the installed commit is behind or diverged from a later commit, or false when the comparison fails. */
	isBehind(candidate: UpdateCandidate, installedCommit: string, latestCommit: string): Promise<boolean>;
}

/**
 * Check for available updates.
 *
 * The update mode of the install record picks the comparison. Branch mode
 * compares the installed commit with the head of the tracked branch, the
 * default branch unless the source names one. Tag mode compares the installed
 * version with the latest tag, and an update never goes to a lower version.
 * While the repository has no version tag, tag mode compares commits on the
 * default branch, when the install recorded a commit.
 *
 * Every extension is checked on GitHub first. See `UpdateCheckOptions.source`
 * for the registry fallback. A refused extension that cannot fall back is
 * reported in `repositoryFailures`, and the check fails as a whole only when no
 * refused extension could fall back.
 *
 * A source with a repository subdirectory is never looked up in the registry. Its
 * installed version is compared with the version in the subdirectory manifest
 * at the latest tag, because the tags of a repository that holds several
 * extensions need not follow the version of any one of them.
 *
 * An extension embedded in an installed parent is not checked, because it
 * changes only when its parent is updated.
 *
 * An aborted `signal` stops the requests and rejects with a
 * `CancellationError`.
 *
 * @param options - Check options
 * @returns Available updates and the failures met on the way
 */
export async function checkForUpdates(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
	const { projectDirs, extension: targetExtension, filter, source = "auto", auth, ...registryOptions } = options;

	if (registryOptions.signal?.aborted) {
		throw new CancellationError();
	}
	const { candidates, extensionFailures } = await collectCandidates(projectDirs, targetExtension, filter);
	const repositoryFailures = new Map<string, { repository: string; message: string; dirs: Set<string> }>();
	if (candidates.length === 0) {
		return { checkedOn: "github", updates: [], repositoryFailures: [], extensionFailures };
	}

	const lookups = createGitHubLookups({
		auth,
		timeout: registryOptions.timeout,
		signal: registryOptions.signal,
	});
	const addRepositoryFailure = (candidate: UpdateCandidate, message: string): void => {
		const key = candidate.fullName.toLowerCase();
		const failure = repositoryFailures.get(key);
		if (failure) {
			failure.dirs.add(candidate.projectDir);
		} else {
			repositoryFailures.set(key, { repository: candidate.fullName, message, dirs: new Set([candidate.projectDir]) });
		}
	};
	// Fetched once, on the first refusal that can fall back. An unavailable registry gives no fallback.
	let registry: Promise<Registry | null> | undefined;
	let registryError: string | undefined;
	const loadRegistry = (): Promise<Registry | null> =>
		(registry ??= fetchRegistry(registryOptions).catch((error: unknown) => {
			if (isCancellationError(error)) {
				throw error;
			}
			registryError = getErrorMessage(error);
			return null;
		}));

	const outcomes = await Promise.all(
		candidates.map(async (candidate): Promise<CheckOutcome> => {
			try {
				return { update: await buildGitHubUpdate(candidate, lookups) };
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				const message = getErrorMessage(error);
				const kind = checkFailureKind(error);
				if (!kind) {
					addRepositoryFailure(candidate, message);
					return { update: null };
				}
				const fallback = source === "auto" && checksInRegistry(candidate) ? await loadRegistry() : null;
				const entry = fallback ? lookupRegistryEntry(fallback, candidate.base) : null;
				const resetAt = error instanceof RateLimitError ? error.resetAt : undefined;
				const refusal = { candidate, failure: { kind, message, ...(resetAt && { resetAt }) } };
				return entry
					? { update: buildRegistryUpdate(candidate, entry), refusal, fellBack: true }
					: { update: null, refusal };
			}
		}),
	);

	const result: UpdateCheckResult = {
		checkedOn: outcomes.some((outcome) => outcome.fellBack) ? "registry" : "github",
		updates: outcomes.flatMap((outcome) => (outcome.update ? [outcome.update] : [])),
		repositoryFailures: [],
		extensionFailures,
	};
	const refusals = outcomes.flatMap(({ refusal }) => (refusal ? [refusal] : []));
	const firstRefusal = refusals.find(({ failure }) => failure.kind !== "network") ?? refusals[0];
	if (result.checkedOn === "registry") {
		const fallbackFailure = outcomes.find((outcome) => outcome.fellBack)?.refusal?.failure;
		const fellBackDirs = new Set(
			outcomes.flatMap(({ refusal, fellBack }) => (refusal && fellBack ? [refusal.candidate.projectDir] : [])),
		);
		result.fallbackReason = fallbackFailure && {
			...fallbackFailure,
			projectDirs: projectDirs.filter((dir) => fellBackDirs.has(dir)),
		};
		for (const { refusal, fellBack } of outcomes) {
			if (refusal && !fellBack) {
				addRepositoryFailure(refusal.candidate, refusal.failure.message);
			}
		}
	} else if (firstRefusal) {
		const { message } = firstRefusal.failure;
		const refusedDirs = new Set(outcomes.flatMap(({ refusal }) => (refusal ? [refusal.candidate.projectDir] : [])));
		result.checkFailure = {
			...firstRefusal.failure,
			...(registryError && { message: `${message} (registry unavailable: ${registryError})` }),
			projectDirs: projectDirs.filter((dir) => refusedDirs.has(dir)),
		};
	}
	// Outcomes settle in any order, so the projects follow the order of the options.
	result.repositoryFailures = [...repositoryFailures.values()].map(({ repository, message, dirs }) => ({
		repository,
		message,
		projectDirs: projectDirs.filter((dir) => dirs.has(dir)),
	}));
	return result;
}

/**
 * Result of checking one extension: its update, the reason when GitHub
 * refused it, and whether the registry then gave the result.
 */
interface CheckOutcome {
	update: UpdateInfo | null;
	refusal?: { candidate: UpdateCandidate; failure: UpdateCheckFailure };
	fellBack?: boolean;
}

/** Largest number of project directories that are read at the same time. */
const DISCOVERY_CONCURRENCY = 16;

/**
 * Discover the installed extensions that can be checked, in the order of the
 * project directories.
 */
async function collectCandidates(
	projectDirs: string[],
	target?: ExtensionId,
	filter?: (extension: InstalledExtension) => boolean,
): Promise<{ candidates: UpdateCandidate[]; extensionFailures: ExtensionFailure[] }> {
	const limit = createLimiter(DISCOVERY_CONCURRENCY);
	const failures = new Map<string, ExtensionFailure>();
	const installedParents = new Map<string, boolean>();
	const perDirectory = await Promise.all(
		projectDirs.map((projectDir) =>
			limit(async () => {
				let extensions: InstalledExtension[];
				if (target) {
					try {
						const ext = await findInstalledExtension(projectDir, target, { includeInvalid: true });
						extensions = ext ? [ext] : [];
					} catch (error) {
						if (!(error instanceof ExtensionError)) {
							throw error;
						}
						const extension = formatExtensionId(target);
						failures.set(`target:${projectDir}:${extension.toLowerCase()}`, {
							extension,
							projectDir,
							message: error.message,
						});
						extensions = [];
					}
				} else {
					extensions = await discoverInstalledExtensions(projectDir, { includeInvalid: true });
				}
				// An embedded extension of an installed parent changes only when its parent is updated.
				return extensions
					.filter((ext) => !isEmbeddedInInstalledParent(ext.directory, installedParents))
					.filter((ext) => !filter || filter(ext))
					.filter((ext) => {
						if (!ext.invalid) {
							return true;
						}
						// A folder without a manifest is not an extension, and Quarto ignores it.
						// Without a readable manifest there is no source to check, and no update can be offered.
						// Each folder is reported once, so two projects with the same id give two entries.
						if (ext.invalid === "unparseable") {
							failures.set(`invalid:${ext.directory}`, {
								extension: formatExtensionId(ext.id),
								projectDir,
								directory: ext.directory,
								message: `The manifest in ${ext.directory} cannot be read.`,
							});
						}
						return false;
					})
					.map((ext) => toCandidate(ext, projectDir))
					.filter((c): c is UpdateCandidate => c !== null);
			}),
		),
	);
	return { candidates: perDirectory.flat(), extensionFailures: [...failures.values()] };
}

function toCandidate(extension: InstalledExtension, projectDir: string): UpdateCandidate | null {
	const source = extension.manifest.source;
	if (!source) {
		return null;
	}
	// url and local sources have no repository to resolve against.
	const sourceType = getEffectiveSourceType(extension.manifest);
	if (sourceType !== "github" && sourceType !== "registry") {
		return null;
	}

	const { base, ref } = splitSourceRef(source);
	const locator = tryParseGitHubLocator(base);
	if (!locator) {
		return null;
	}

	const track = recordedTrack(extension.record);
	if (track === "commit") {
		return null;
	}
	const commit = extension.record?.commit;
	// A branch ref is never a commit, even when its name looks like one.
	const branchCommit = commit ? shortCommit(commit) : null;
	return {
		extension,
		projectDir,
		base,
		...locator,
		fullName: `${locator.owner}/${locator.repo}`,
		currentCommit: track === "branch" ? branchCommit : recordedCommit({ source, commit }),
		track,
		...(track === "branch" && ref !== undefined && { branch: ref }),
		...(track === "tag" && ref !== undefined && commit && { tagRef: ref }),
	};
}

/**
 * Whether the registry can check a candidate. The registry holds the latest
 * commit of the default branch of the whole repository only, and no entry
 * matches a subdirectory source.
 */
function checksInRegistry(candidate: UpdateCandidate): boolean {
	return !candidate.subdirectory && candidate.branch === undefined;
}

/**
 * Largest number of GitHub lookups that one check runs at the same time.
 * A latest-tag lookup asks for the releases and the tags together, so it sends up to two requests.
 */
const GITHUB_CONCURRENCY = 8;

/**
 * Lookups of one check, each run once per key.
 * Each request waits for a free slot of the check.
 * After GitHub refuses a request for a rate limit or a rejected token,
 * every request that has not started yet rejects with that refusal and is not sent.
 * Raw file reads take a slot too, but a refusal never stops them and they never store one,
 * because the API rate limit does not cover raw.githubusercontent.com.
 */
function createGitHubLookups(options: GitHubOptions): GitHubLookups {
	const pending = new Map<string, Promise<unknown>>();
	// One limiter per check. Only the requests take a slot, so a lookup that waits on another never holds one.
	const limit = createLimiter(GITHUB_CONCURRENCY);
	let refusal: unknown;

	function request<T>(run: () => Promise<T>): Promise<T> {
		return limit(async () => {
			if (refusal !== undefined) {
				throw refusal;
			}
			try {
				return await run();
			} catch (error) {
				const kind = checkFailureKind(error);
				if (refusal === undefined && (kind === "rate-limited" || kind === "unauthorised")) {
					refusal = error;
				}
				throw error;
			}
		});
	}

	function once<T>(key: string, run: () => Promise<T>): Promise<T> {
		let promise = pending.get(key) as Promise<T> | undefined;
		if (!promise) {
			promise = run();
			pending.set(key, promise);
		}
		return promise;
	}

	return {
		latestTag(candidate) {
			const currentVersion = candidate.extension.manifest.version;
			const key = `${candidate.fullName.toLowerCase()}#tag#${followsPrereleases(candidate)}`;
			return once(key, () =>
				request(() => resolveLatestTag(candidate.owner, candidate.repo, { ...options, currentVersion })),
			);
		},
		latestCommit(candidate) {
			const { subdirectory, branch } = candidate;
			const key = `${candidate.fullName.toLowerCase()}#commit@${branch ?? ""}:${subdirectory ?? ""}`;
			// The head of the default branch comes from its archive redirect, without the GitHub API.
			return once(key, () =>
				request(() =>
					branch === undefined && !subdirectory
						? fetchDefaultBranchHead(candidate.owner, candidate.repo, options)
						: fetchLatestCommit(candidate.owner, candidate.repo, { ...options, path: subdirectory, ref: branch }),
				),
			);
		},
		subdirectoryVersion(candidate, ref) {
			const repository = candidate.fullName.toLowerCase();
			const extensionId = formatExtensionId(candidate.extension.id);
			return once(`${repository}@${ref}:${candidate.subdirectory}#${extensionId}`, async () => {
				// Two extensions of one subdirectory share the paths of the subdirectory itself, so each file is asked once.
				return readSubdirectoryVersion(candidate.subdirectory as string, candidate.extension.id, (filePath) =>
					once(`${repository}#raw@${ref}:${filePath}`, () =>
						limit(() => fetchRawFile(candidate.owner, candidate.repo, ref, filePath, options)),
					),
				);
			});
		},
		isBehind(candidate, installedCommit, latestCommit) {
			const repository = candidate.fullName.toLowerCase();
			return once(`${repository}#compare#${latestCommit}...${installedCommit}`, async () => {
				try {
					const status = await request(() =>
						compareCommits(candidate.owner, candidate.repo, latestCommit, installedCommit, options),
					);
					return status === "behind" || status === "diverged";
				} catch (error) {
					// A failure that makes the whole check unreliable, such as a rate limit, is reported.
					// Any other failure, such as a commit that no longer exists, offers no update,
					// so the check never downgrades.
					if (isCancellationError(error) || checkFailureKind(error) !== null) {
						throw error;
					}
					return false;
				}
			});
		},
	};
}

/**
 * Classify an error as a failure of the whole check, or return null when it
 * only concerns one repository.
 */
function checkFailureKind(error: unknown): UpdateCheckFailure["kind"] | null {
	if (error instanceof SamlSsoError) {
		return null;
	}
	if (error instanceof RateLimitError) {
		return "rate-limited";
	}
	// handleGitHubError turns a 401 or a denied 403 into an AuthenticationError
	// and keeps the original NetworkError as its cause.
	const networkError =
		error instanceof NetworkError
			? error
			: error instanceof AuthenticationError && error.cause instanceof NetworkError
				? error.cause
				: null;
	const status = networkError?.statusCode;
	if (status === 429) {
		return "rate-limited";
	}
	// A rejected token fails every request, so the whole check is unreliable.
	if (status === 401) {
		return "unauthorised";
	}
	if (networkError && (status === undefined || status >= 500)) {
		return "network";
	}
	// fetch rejects with a TypeError when the connection itself fails.
	if (error instanceof TypeError) {
		return "network";
	}
	return null;
}

function buildRegistryUpdate(candidate: UpdateCandidate, entry: RegistryEntry): UpdateInfo | null {
	if (candidate.track === "branch") {
		return buildCommitUpdate(candidate, entry.latestCommit, entry.htmlUrl, "registry");
	}
	if (entry.latestTag && isUsableTag(candidate, entry.latestTag)) {
		return buildTagUpdate(candidate, entry.latestTag, entry.latestReleaseUrl, "registry");
	}
	return buildDefaultBranchUpdate(candidate, entry.latestCommit, entry.htmlUrl, "registry");
}

async function buildGitHubUpdate(candidate: UpdateCandidate, lookups: GitHubLookups): Promise<UpdateInfo | null> {
	const htmlUrl = `https://github.com/${candidate.fullName}`;
	if (candidate.track === "branch") {
		return buildBranchUpdate(candidate, lookups, htmlUrl);
	}
	const latest = await lookups.latestTag(candidate);
	if (candidate.subdirectory) {
		return buildSubdirectoryUpdate(candidate, latest, lookups, htmlUrl);
	}
	if (latest) {
		return buildTagUpdate(candidate, latest.tagName, latest.releaseUrl ?? htmlUrl, "github");
	}
	const latestCommit = followsDefaultBranchWithoutTag(candidate) ? await lookups.latestCommit(candidate) : null;
	return buildDefaultBranchUpdate(candidate, latestCommit, htmlUrl, "github");
}

/**
 * Whether a tag-mode install with no usable version tag follows the default branch.
 * It does when the install recorded a commit and its source names no ref: an install
 * of an explicit ref, with a commit in its record, stays on tags.
 */
function followsDefaultBranchWithoutTag(candidate: UpdateCandidate): boolean {
	return candidate.currentCommit !== null && candidate.tagRef === undefined;
}

/**
 * Update of a tag-mode install whose repository has no usable version tag.
 * It follows the default branch, as a first install does, when
 * `followsDefaultBranchWithoutTag` holds.
 */
function buildDefaultBranchUpdate(
	candidate: UpdateCandidate,
	latestCommit: string | null,
	releaseUrl: string,
	checkedOn: UpdateCheckSource,
): UpdateInfo | null {
	return followsDefaultBranchWithoutTag(candidate)
		? buildCommitUpdate(candidate, latestCommit, releaseUrl, checkedOn)
		: null;
}

/**
 * Compare the installed commit with the head of the tracked branch on GitHub.
 */
async function buildBranchUpdate(
	candidate: UpdateCandidate,
	lookups: GitHubLookups,
	htmlUrl: string,
): Promise<UpdateInfo | null> {
	const latestCommit = await lookups.latestCommit(candidate).catch((error: unknown) => {
		// The head lookup of a named branch fails with the repository error when the branch is gone.
		if (candidate.branch !== undefined && error instanceof RepositoryNotFoundError) {
			throw new ExtensionError(`Branch "${candidate.branch}" or its repository not found: ${candidate.fullName}`);
		}
		throw error;
	});
	const update = buildCommitUpdate(candidate, latestCommit, htmlUrl, "github");
	// The latest commit of a path can be older than an installed commit of the
	// whole repository, so a different commit is only an update when it is newer.
	if (update && candidate.subdirectory && candidate.currentCommit && latestCommit) {
		return (await lookups.isBehind(candidate, candidate.currentCommit, latestCommit)) ? update : null;
	}
	return update;
}

/**
 * Compare a subdirectory source with the version in its manifest at the
 * latest tag, or at the default branch when the repository has no version
 * tag. When that manifest gives no version, the latest tag is compared with
 * the ref recorded in the source instead.
 */
async function buildSubdirectoryUpdate(
	candidate: UpdateCandidate,
	latest: LatestTag | null,
	lookups: GitHubLookups,
	htmlUrl: string,
): Promise<UpdateInfo | null> {
	const installedVersion = candidate.extension.manifest.version;
	const currentVersion = normaliseVersion(installedVersion);
	const latestVersion = await lookups.subdirectoryVersion(candidate, latest?.tagName ?? "HEAD");
	// Prereleases qualify only for a prerelease install, as in buildTagUpdate.
	if (latestVersion !== null && semver.prerelease(latestVersion) !== null && !followsPrereleases(candidate)) {
		return null;
	}
	const comparable = currentVersion !== null && latestVersion !== null;
	if (comparable && !semver.gt(latestVersion, currentVersion)) {
		return null;
	}
	// An installed version that is not a version is compared on the floor it gives, as in buildTagUpdate.
	if (currentVersion === null && latestVersion !== null) {
		const floor = installedVersionFloor(installedVersion, recordedRef(candidate));
		if (floor && !semver.gt(latestVersion, floor)) {
			return null;
		}
	}

	if (!latest) {
		if (!comparable) {
			return null;
		}
		// The default branch is installed pinned to its latest commit, as a first install would.
		const latestCommit = await lookups.latestCommit(candidate);
		if (!latestCommit) {
			return null;
		}
		return makeUpdate(
			candidate,
			{ type: "commit", commit: normaliseCommit(latestCommit) },
			{ currentVersion, latestVersion, checkedOn: "github", releaseUrl: htmlUrl },
		);
	}

	if (isInstalledTag(candidate, latest.tagName) || (!comparable && !isNewerThanRecordedRef(candidate, latest))) {
		return null;
	}
	return makeUpdate(
		candidate,
		{ type: "tag", tag: latest.tagName },
		{
			currentVersion: currentVersion ?? installedVersion,
			latestVersion: latestVersion ?? latest.version,
			checkedOn: "github",
			releaseUrl: latest.releaseUrl ?? htmlUrl,
		},
	);
}

/** Whether the latest tag is newer than the ref recorded in the manifest source. */
function isNewerThanRecordedRef(candidate: UpdateCandidate, latest: Pick<LatestTag, "tagName" | "version">): boolean {
	const recordedVersion = recordedRefVersion(recordedRef(candidate));
	return recordedVersion ? semver.gt(latest.version, recordedVersion) : !isInstalledTag(candidate, latest.tagName);
}

function buildTagUpdate(
	candidate: UpdateCandidate,
	latestTag: string,
	releaseUrl: string | null,
	checkedOn: UpdateCheckSource,
): UpdateInfo | null {
	const installedVersion = candidate.extension.manifest.version;
	const currentVersion = normaliseVersion(installedVersion);
	const latestVersion = normaliseVersion(latestTag);
	if (!latestVersion) {
		return null;
	}
	// Prereleases qualify only for a prerelease install, as in resolveLatestTag.
	if (semver.prerelease(latestVersion) !== null && !followsPrereleases(candidate)) {
		return null;
	}
	// An installed version that is not a version is compared on the floor it
	// gives, and an install that gives no floor is offered the latest stable tag.
	const floor = currentVersion ?? installedVersionFloor(installedVersion, recordedRef(candidate));
	const isUpdate = floor ? semver.gt(latestVersion, floor) : !isInstalledTag(candidate, latestTag);
	// A manifest version can lag its tag, so the recorded tag has the last word.
	if (!isUpdate || !isNewerThanRecordedRef(candidate, { tagName: latestTag, version: latestVersion })) {
		return null;
	}
	return makeUpdate(
		candidate,
		{ type: "tag", tag: latestTag },
		{ currentVersion: currentVersion ?? installedVersion, latestVersion, checkedOn, releaseUrl },
	);
}

/**
 * Whether a tag is a version tag that the install can follow, as in
 * resolveLatestTag: a prerelease qualifies only for a prerelease install.
 */
function isUsableTag(candidate: UpdateCandidate, tag: string): boolean {
	const version = normaliseVersion(tag);
	return version !== null && (semver.prerelease(version) === null || followsPrereleases(candidate));
}

/** Whether the installed version is a prerelease, so that the install follows prereleases too. */
function followsPrereleases(candidate: UpdateCandidate): boolean {
	const installed = normaliseVersion(candidate.extension.manifest.version);
	return installed !== null && semver.prerelease(installed) !== null;
}

/**
 * Whether the ref recorded in the manifest source is the given tag, ignoring
 * case and one leading "v".
 */
function isInstalledTag(candidate: UpdateCandidate, tag: string): boolean {
	const ref = recordedRef(candidate);
	const comparable = (value: string) => value.toLowerCase().replace(/^v/, "");
	return ref !== null && comparable(ref) === comparable(tag);
}

/** Ref recorded in the manifest source, or null when the source has none. */
function recordedRef(candidate: UpdateCandidate): string | null {
	return splitSourceRef(candidate.extension.manifest.source ?? "").ref ?? null;
}

/**
 * Compare the installed commit with the latest commit. A branch install whose
 * commit lookup failed recorded no commit, so it is offered the latest commit.
 */
function buildCommitUpdate(
	candidate: UpdateCandidate,
	latestCommit: string | null,
	releaseUrl: string,
	checkedOn: UpdateCheckSource,
): UpdateInfo | null {
	if (!latestCommit) {
		return null;
	}
	const { currentCommit } = candidate;
	const latestRef = shortCommit(latestCommit);
	if (latestRef === currentCommit) {
		return null;
	}
	return makeUpdate(
		candidate,
		{ type: "commit", commit: normaliseCommit(latestCommit) },
		{
			currentVersion: currentCommit ?? candidate.extension.manifest.version,
			latestVersion: latestRef,
			checkedOn,
			releaseUrl,
		},
	);
}

/** Tag or full commit that an update installs. */
type UpdateRef = Extract<VersionSpec, { type: "tag" } | { type: "commit" }>;

/**
 * Update of a candidate to a tag or a full commit, installed from the same
 * repository and subdirectory and with the same update mode.
 */
function makeUpdate(
	candidate: UpdateCandidate,
	ref: UpdateRef,
	details: Pick<UpdateInfo, "currentVersion" | "latestVersion" | "checkedOn" | "releaseUrl">,
): UpdateInfo {
	const isCommit = ref.type === "commit";
	// A commit update keeps the source it follows in the record, so the next check follows it too.
	let recordSource: string | undefined;
	if (isCommit) {
		recordSource = candidate.track === "branch" ? candidate.extension.manifest.source : formatGitHubLocator(candidate);
	}
	return {
		extension: candidate.extension,
		projectDir: candidate.projectDir,
		...details,
		latestRef: isCommit ? shortCommit(ref.commit) : ref.tag,
		refKind: isCommit ? "commit" : "tag",
		target: {
			source: githubInstallSource(candidate, ref),
			track: candidate.track,
			...(recordSource !== undefined && { recordSource }),
		},
	};
}

/**
 * Apply updates to extensions.
 *
 * An update never replaces an extension with local changes: that extension goes
 * to `skipped` with the reason `local-edits`, and the other updates continue.
 * An update replaces a copy at the same version too, because a new tag or
 * commit can keep the manifest version.
 *
 * An aborted `signal` stops the running install. That update and every
 * update after it go to `skipped`, and the result keeps the updates that
 * were already installed.
 *
 * @param updates - Updates to apply
 * @param options - Update options
 * @returns Update result
 */
export async function applyUpdates(updates: UpdateInfo[], options: UpdateOptions): Promise<UpdateResult> {
	const { auth, onProgress, signal, validateQuartoVersion } = options;

	const result: UpdateResult = {
		updated: [],
		skipped: [],
		failed: [],
	};

	for (const [index, update] of updates.entries()) {
		const extName = formatExtensionId(update.extension.id);

		try {
			onProgress?.({
				extension: extName,
				phase: "updating",
				message: `Updating to ${update.latestVersion}...`,
			});

			const { source, ...record } = update.target;
			const installResult = await install(source, {
				...record,
				projectDir: update.projectDir,
				auth,
				sourceType: update.extension.manifest.sourceType,
				replaceSameVersion: true,
				signal,
				expectedExtensionId: update.extension.id,
				validateQuartoVersion,
				onProgress: (p) => {
					onProgress?.({
						extension: extName,
						phase: p.phase,
						message: p.message,
					});
				},
			});

			if (installResult.cancelled) {
				result.skipped.push({ extension: update.extension, reason: "quarto-version" });
				continue;
			}

			result.updated.push({
				extension: installResult.extension,
				previousVersion: update.currentVersion,
				newVersion: update.latestVersion,
			});
		} catch (error) {
			if (error instanceof LocalEditsError) {
				result.skipped.push({ extension: update.extension, reason: "local-edits", edits: error.edits });
				continue;
			}
			if (isCancellationError(error)) {
				result.skipped.push(...updates.slice(index).map((u) => ({ extension: u.extension, reason: error.message })));
				break;
			}
			result.failed.push({
				extension: update.extension,
				error: getErrorMessage(error),
			});
		}
	}

	return result;
}

/**
 * Check and apply updates in one operation.
 *
 * @param options - Update options
 * @returns Update result
 * @throws ExtensionError when the check could not complete
 */
export async function update(options: UpdateOptions): Promise<UpdateResult> {
	const { updates, checkFailure } = await checkForUpdates(options);

	if (checkFailure) {
		throw new ExtensionError(`Update check failed: ${checkFailure.message}`);
	}

	if (updates.length === 0) {
		return { updated: [], skipped: [], failed: [] };
	}

	return applyUpdates(updates, options);
}
