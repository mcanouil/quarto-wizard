/**
 * @title GitHub Download Module
 * @description GitHub archive download functionality.
 *
 * Handles downloading release archives from GitHub repositories.
 *
 * @module github
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { AuthConfig } from "../types/auth.js";
import type { VersionSpec } from "../types/extension.js";
import { USER_AGENT } from "../constants.js";
import { getAuthHeaders } from "../types/auth.js";
import {
	CancellationError,
	ExtensionError,
	NetworkError,
	SecurityError,
	connectionError,
	isAbortError,
} from "../errors.js";
import { detectSamlSsoError } from "../samlSso.js";
import { formatSize, validateUrlProtocol } from "../archive/security.js";
import { detectRateLimitError } from "../registry/http.js";
import { resolveVersion, type ResolveVersionOptions } from "./resolve.js";

/**
 * Progress callback for downloads.
 */
export type DownloadProgressCallback = (progress: {
	phase: "resolving" | "downloading";
	message: string;
	bytesDownloaded?: number;
	totalBytes?: number;
	percentage?: number;
}) => void;

/**
 * Options for downloading archives.
 */
export interface DownloadOptions extends ResolveVersionOptions {
	/** Preferred archive format. */
	format?: "zip" | "tarball";
	/** Progress callback. */
	onProgress?: DownloadProgressCallback;
	/** Custom download directory (uses temp by default). */
	downloadDir?: string;
}

/**
 * Result of a download operation.
 */
export interface DownloadResult {
	/** Path to the downloaded archive. */
	archivePath: string;
	/** Resolved tag/version name. */
	tagName: string;
	/** Archive format. */
	format: "zip" | "tarball";
	/** Full commit SHA in lower case, if resolved to a commit. */
	commitSha?: string;
	/** Whether the archive is that of a release or a tag. */
	fromTag: boolean;
}

/**
 * Download an archive from GitHub.
 *
 * @param owner - Repository owner
 * @param repo - Repository name
 * @param version - Version specification
 * @param options - Download options
 * @returns Download result
 */
export async function downloadGitHubArchive(
	owner: string,
	repo: string,
	version: VersionSpec,
	options: DownloadOptions = {},
): Promise<DownloadResult> {
	const { auth, timeout = 60000, format = "zip", onProgress, downloadDir, path: subdirectory, track, signal } = options;

	onProgress?.({
		phase: "resolving",
		message: `Resolving version for ${owner}/${repo}...`,
	});

	const resolved = await resolveVersion(owner, repo, version, {
		auth,
		timeout,
		path: subdirectory,
		track,
		signal,
	});

	const downloadUrl = format === "zip" ? resolved.zipballUrl : resolved.tarballUrl;

	onProgress?.({
		phase: "downloading",
		message: `Downloading ${owner}/${repo}@${resolved.tagName}...`,
	});

	const archivePath = await downloadArchive(downloadUrl, {
		auth,
		timeout,
		downloadDir,
		onProgress,
		signal,
	});

	return {
		archivePath,
		tagName: resolved.tagName,
		format,
		commitSha: resolved.commitSha,
		fromTag: resolved.fromTag,
	};
}

/** Default maximum download size: 200 MB, twice the default maximum extraction size. */
export const DEFAULT_MAX_DOWNLOAD_SIZE = 200 * 1024 * 1024;

/** Number of leading bytes needed to recognise an archive: the TAR magic ends at offset 262. */
const SIGNATURE_LENGTH = 262;

/**
 * Recognise an archive from its first bytes.
 *
 * @param head - First bytes of the file
 * @returns File extension for the format, or `null` when the bytes are not a ZIP, a gzip or a TAR file
 */
function archiveExtensionOf(head: Buffer): ".zip" | ".tar.gz" | ".tar" | null {
	if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) {
		return ".zip";
	}
	if (head[0] === 0x1f && head[1] === 0x8b) {
		return ".tar.gz";
	}
	if (head.subarray(257, 262).toString("latin1") === "ustar") {
		return ".tar";
	}
	return null;
}

/**
 * Download an archive from a URL.
 *
 * The file is named after the format its content shows (`.zip`, `.tar.gz` or `.tar`).
 * Content that is not an archive, such as an HTML page, is refused.
 *
 * @param url - URL to download
 * @param options - Download options
 * @returns Path to downloaded file
 * @throws SecurityError when the archive is larger than `maxSize`
 * @throws ExtensionError when the content is not a ZIP or TAR archive
 */
export async function downloadArchive(
	url: string,
	options: {
		auth?: AuthConfig;
		/** Time in milliseconds to wait for the response and for each part of the body (default 60000). */
		timeout?: number;
		/** Maximum size of the archive in bytes (default 200 MB). */
		maxSize?: number;
		downloadDir?: string;
		onProgress?: DownloadProgressCallback;
		signal?: AbortSignal;
		/** Send the custom `auth.httpHeaders` to the origin of `url`, as for a URL source. */
		sendHttpHeaders?: boolean;
	} = {},
): Promise<string> {
	const {
		auth,
		timeout = 60000,
		maxSize = DEFAULT_MAX_DOWNLOAD_SIZE,
		downloadDir,
		onProgress,
		signal,
		sendHttpHeaders = false,
	} = options;

	if (signal?.aborted) {
		throw new CancellationError();
	}

	validateUrlProtocol(url);

	let githubLikeHost: boolean;
	try {
		const parsedUrl = new URL(url);
		const hostname = parsedUrl.hostname.toLowerCase();
		githubLikeHost = hostname === "github.com" || hostname === "api.github.com";
	} catch {
		// If the URL is invalid, fall back to treating it as a non-GitHub host.
		githubLikeHost = false;
	}

	const originHeaders = getAuthHeaders(auth, githubLikeHost, sendHttpHeaders);

	// The timeout is an idle timeout: it starts again each time data arrives,
	// so a large archive on a slow link is not cut off while it still flows.
	const controller = new AbortController();
	let timeoutId = setTimeout(() => controller.abort(), timeout);
	const restartTimeout = () => {
		clearTimeout(timeoutId);
		timeoutId = setTimeout(() => controller.abort(), timeout);
	};
	const onExternalAbort = () => controller.abort();
	signal?.addEventListener("abort", onExternalAbort, { once: true });

	const dir = downloadDir ?? os.tmpdir();
	const basePath = path.join(dir, `quarto-ext-${crypto.randomUUID()}`);
	// The file gets its extension once its content shows the format.
	const partPath = `${basePath}.part`;
	let openedStream: fs.WriteStream | undefined;

	try {
		const response = await fetchFollowingRedirects(url, originHeaders, controller.signal);

		if (!response.ok) {
			const samlError = detectSamlSsoError(response, `Failed to download: HTTP ${response.status}`);
			if (samlError) {
				throw samlError;
			}
			const rateLimitError = await detectRateLimitError(response);
			if (rateLimitError) {
				throw rateLimitError;
			}
			throw new NetworkError(`Failed to download: HTTP ${response.status}`, { statusCode: response.status });
		}

		const contentLength = response.headers.get("content-length");
		const totalBytes = contentLength ? parseInt(contentLength, 10) : undefined;
		if (totalBytes !== undefined && totalBytes > maxSize) {
			throw new SecurityError(`Download exceeds maximum size: ${formatSize(totalBytes)} > ${formatSize(maxSize)}`);
		}

		// Owner-only mode: the archive of a private repository lands in a shared temporary folder.
		const fileStream = fs.createWriteStream(partPath, { flags: "wx", mode: 0o600 });
		openedStream = fileStream;

		// Capture stream errors that occur during the write loop so they
		// can be rethrown after the loop finishes.
		let streamError: Error | undefined;
		fileStream.on("error", (err) => {
			streamError = err;
		});

		if (!response.body) {
			fileStream.destroy();
			throw new NetworkError("No response body received");
		}

		const reader = response.body.getReader();
		let bytesDownloaded = 0;
		let head = Buffer.alloc(0);

		try {
			while (true) {
				if (streamError) {
					break;
				}

				const { done, value } = await reader.read().catch((error: unknown) => {
					throw isAbortError(error) ? error : connectionError(error, url);
				});

				if (done) {
					break;
				}
				restartTimeout();

				bytesDownloaded += value.length;
				if (bytesDownloaded > maxSize) {
					throw new SecurityError(`Download exceeds maximum size: more than ${formatSize(maxSize)}`);
				}
				if (head.length < SIGNATURE_LENGTH) {
					head = Buffer.concat([head, value.subarray(0, SIGNATURE_LENGTH - head.length)]);
				}

				const canContinue = fileStream.write(Buffer.from(value));

				// Respect backpressure: wait for drain before writing more data.
				// Also listen for stream errors to avoid hanging if the stream
				// fails while waiting (e.g., disk full).
				if (!canContinue) {
					await new Promise<void>((resolve, reject) => {
						const onDrain = () => {
							fileStream.off("error", onError);
							resolve();
						};
						const onError = (err: Error) => {
							fileStream.off("drain", onDrain);
							reject(err);
						};
						fileStream.once("drain", onDrain);
						fileStream.once("error", onError);
					});
				}

				if (onProgress) {
					const percentage = totalBytes ? Math.round((bytesDownloaded / totalBytes) * 100) : undefined;

					onProgress({
						phase: "downloading",
						message: `Downloading... ${formatSize(bytesDownloaded)}`,
						bytesDownloaded,
						totalBytes,
						percentage,
					});
				}
			}
		} finally {
			fileStream.end();
		}

		if (streamError) {
			throw new NetworkError(`Write error during download: ${streamError.message}`, { cause: streamError });
		}

		await new Promise<void>((resolve, reject) => {
			fileStream.on("finish", resolve);
			fileStream.on("error", reject);
		}).catch((error: Error) => {
			throw new NetworkError(`Write error during download: ${error.message}`, { cause: error });
		});

		const extension = archiveExtensionOf(head);
		if (!extension) {
			const html = /\btext\/html\b/i.test(response.headers.get("content-type") ?? "");
			throw new ExtensionError(
				`The download from ${new URL(url).host} is not a ZIP or TAR archive${html ? ", but an HTML page" : ""}.`,
				{ suggestion: "Use the URL of the archive file itself, not of a web page about it" },
			);
		}
		const archivePath = `${basePath}${extension}`;
		await fs.promises.rename(partPath, archivePath);
		return archivePath;
	} catch (error) {
		// Clean up partial download on failure.
		if (openedStream && !openedStream.closed) {
			const stream = openedStream;
			const closing = new Promise<void>((resolve) => stream.once("close", () => resolve()));
			stream.destroy();
			await closing;
		}
		// Release the connection when the body was not read to the end.
		controller.abort();
		try {
			await fs.promises.unlink(partPath);
		} catch {
			// Best-effort cleanup.
		}
		if (isAbortError(error)) {
			if (signal?.aborted) {
				throw new CancellationError();
			}
			throw new NetworkError(`Download timed out: no data received for ${timeout}ms`, { cause: error });
		}
		throw error;
	} finally {
		clearTimeout(timeoutId);
		signal?.removeEventListener("abort", onExternalAbort);
	}
}

/** Maximum number of redirects a download follows. */
const MAX_REDIRECTS = 10;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch a URL and follow its redirects one by one, so that each target is checked.
 *
 * Each redirect target must use https.
 * The headers that carry credentials go only to the origin of the first URL.
 * Once a redirect leaves that origin, they are dropped for the rest of the chain.
 *
 * @param url - URL to fetch
 * @param originHeaders - Headers for the origin of `url` only
 * @param signal - Signal that aborts the request
 * @returns The first response that is not a redirect
 * @throws SecurityError when a redirect leads to a URL that is not https
 * @throws NetworkError on a connection fault, a redirect without a target, or too many redirects
 */
async function fetchFollowingRedirects(
	url: string,
	originHeaders: Record<string, string>,
	signal: AbortSignal,
): Promise<Response> {
	const origin = new URL(url).origin;
	let currentUrl = url;
	let credentials = originHeaders;
	for (let redirects = 0; ; redirects++) {
		const response = await fetch(currentUrl, {
			headers: { "User-Agent": USER_AGENT, ...credentials },
			redirect: "manual",
			signal,
		}).catch((error: unknown) => {
			throw isAbortError(error) ? error : connectionError(error, currentUrl);
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}

		await response.body?.cancel();
		const location = response.headers.get("location");
		if (!location) {
			throw new NetworkError(`Failed to download: HTTP ${response.status} without a redirect target`, {
				statusCode: response.status,
			});
		}
		if (redirects >= MAX_REDIRECTS) {
			throw new NetworkError(`Failed to download: more than ${MAX_REDIRECTS} redirects from ${url}`);
		}
		const nextUrl = new URL(location, currentUrl).href;
		validateUrlProtocol(nextUrl);
		if (new URL(nextUrl).origin !== origin) {
			credentials = {};
		}
		currentUrl = nextUrl;
	}
}

/**
 * Download from a custom URL (non-GitHub).
 *
 * @param url - URL to download
 * @param options - Download options
 * @returns Path to downloaded file
 */
export async function downloadFromUrl(
	url: string,
	options: {
		auth?: AuthConfig;
		timeout?: number;
		downloadDir?: string;
		onProgress?: DownloadProgressCallback;
		signal?: AbortSignal;
	} = {},
): Promise<string> {
	return downloadArchive(url, {
		...options,
		sendHttpHeaders: true,
	});
}
