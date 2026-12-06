/**
 * @title HTTP Utilities Module
 * @description HTTP utilities with timeout and retry support.
 *
 * Provides robust fetch operations with configurable timeouts and retries.
 *
 * @module registry
 */

import { CancellationError, NetworkError, RateLimitError, connectionError, isAbortError } from "../errors.js";
import { USER_AGENT } from "../constants.js";
import { detectSamlSsoError } from "../samlSso.js";

/**
 * Options for HTTP requests.
 */
export interface HttpOptions {
	/** Request timeout in milliseconds (default: 30000). */
	timeout?: number;
	/** Number of retry attempts (default: 3). */
	retries?: number;
	/** Base delay for exponential backoff in ms (default: 1000). */
	retryDelay?: number;
	/** Custom headers to include. */
	headers?: Record<string, string>;
	/** AbortSignal for cancellation. */
	signal?: AbortSignal;
}

const DEFAULT_TIMEOUT = 30000;
const DEFAULT_RETRIES = 3;
const DEFAULT_RETRY_DELAY = 1000;

/**
 * Fetch with timeout support, and read the response within the same timeout.
 *
 * The timer and the link to the external signal stay in place until `use` settles,
 * so a body that stalls after the headers times out, and a cancel stops the read.
 *
 * @param url - URL to fetch
 * @param options - Fetch options
 * @param timeout - Timeout in milliseconds, for the headers and the body together
 * @param externalSignal - Signal that cancels the request
 * @param use - Callback that reads the response
 * @returns Value returned by `use`
 */
async function fetchWithTimeout<T>(
	url: string,
	options: RequestInit,
	timeout: number,
	externalSignal: AbortSignal | undefined,
	use: (response: Response) => Promise<T>,
): Promise<T> {
	if (externalSignal?.aborted) {
		throw new CancellationError();
	}

	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), timeout);

	// Link external signal to internal controller so callers can cancel
	const onExternalAbort = () => controller.abort();
	externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

	try {
		const response = await fetchOrConnectionError(url, { ...options, signal: controller.signal });
		return await use(response);
	} catch (error) {
		if (isAbortError(error)) {
			// Distinguish user cancellation from timeout
			if (externalSignal?.aborted) {
				throw new CancellationError();
			}
			throw new NetworkError(`Request timed out after ${timeout}ms`, { cause: error });
		}
		throw error;
	} finally {
		clearTimeout(timeoutId);
		externalSignal?.removeEventListener("abort", onExternalAbort);
	}
}

/**
 * Fetch a URL, and convert a connection fault into a NetworkError.
 *
 * An abort is rethrown as it is, so the caller can tell a timeout from a cancel.
 *
 * @param url - URL to fetch
 * @param init - Fetch options
 * @returns Response
 */
export async function fetchOrConnectionError(url: string, init: RequestInit): Promise<Response> {
	return fetch(url, init).catch((error: unknown) => {
		throw isAbortError(error) ? error : connectionError(error, url);
	});
}

/**
 * Build the error for a response that is not ok.
 *
 * A SAML SSO refusal gives a SamlSsoError, a rate limit a RateLimitError, and any other status a NetworkError
 * whose message is the prefix and the status text.
 *
 * @param response - The failing HTTP response
 * @param prefix - Start of the message, such as `HTTP 404`
 * @returns The error to throw
 */
export async function responseError(response: Response, prefix: string): Promise<NetworkError> {
	return (
		detectSamlSsoError(response, prefix) ??
		(await detectRateLimitError(response)) ??
		new NetworkError(response.statusText ? `${prefix}: ${response.statusText}` : prefix, {
			statusCode: response.status,
		})
	);
}

/**
 * Detect a GitHub rate limit from a non-ok HTTP response.
 *
 * A 429 is always a rate limit. A 403 is a rate limit when no request is
 * left (`x-ratelimit-remaining: 0`), when the response asks to retry later
 * (`retry-after`), or when its message names a rate limit, as a secondary
 * rate limit can come without either header. Any other 403 is denied access.
 *
 * @param response - The failing HTTP response
 * @returns RateLimitError, or undefined when the response is not a rate limit
 */
async function detectRateLimitError(response: Response): Promise<RateLimitError | undefined> {
	const { status, headers } = response;
	if (status !== 403 && status !== 429) {
		return undefined;
	}
	const rateLimited =
		status === 429 ||
		headers.get("x-ratelimit-remaining") === "0" ||
		headers.has("retry-after") ||
		/rate limit/i.test(await readBodyStart(response, RATE_LIMIT_SNIFF_BYTES));
	return rateLimited
		? new RateLimitError(`HTTP ${status}: rate limit exceeded`, { statusCode: status, resetAt: readResetAt(headers) })
		: undefined;
}

/** Bytes of an error body read to look for a rate limit message. */
const RATE_LIMIT_SNIFF_BYTES = 4096;

/**
 * Read the start of a response body as text, and release the rest.
 *
 * An error body can come from any host, so only its first bytes are read.
 *
 * @param response - Response whose body is read
 * @param limit - Maximum number of bytes to read
 * @returns The text of the first bytes, or an empty string when the body cannot be read
 */
async function readBodyStart(response: Response, limit: number): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) {
		return "";
	}
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (length < limit) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			chunks.push(value);
			length += value.length;
		}
	} catch {
		// A body that fails to read holds no message to match.
	} finally {
		// eslint-disable-next-line @typescript-eslint/no-empty-function -- releasing the rest is best effort
		await reader.cancel().catch(() => {});
	}
	return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit));
}

/**
 * Read when a rate limit resets: `x-ratelimit-reset` (Unix seconds) first,
 * then `retry-after` (seconds from now). Undefined when neither is a number.
 */
function readResetAt(headers: Headers): Date | undefined {
	const reset = Number(headers.get("x-ratelimit-reset"));
	if (headers.has("x-ratelimit-reset") && Number.isFinite(reset)) {
		return new Date(reset * 1000);
	}
	const retryAfter = Number(headers.get("retry-after"));
	if (headers.has("retry-after") && Number.isFinite(retryAfter)) {
		return new Date(Date.now() + retryAfter * 1000);
	}
	return undefined;
}

/**
 * Check if an error is retryable.
 */
function isRetryableError(error: unknown): boolean {
	if (error instanceof RateLimitError) {
		return false;
	}
	if (error instanceof NetworkError) {
		const statusCode = error.statusCode;
		if (statusCode) {
			return statusCode >= 500;
		}
		return true;
	}
	return isAbortError(error);
}

/**
 * Check if an error is a failed read of a response body.
 *
 * The global fetch rejects a body that the connection cuts with `TypeError: terminated`,
 * with the socket error as `cause`. A body that does not parse is a `SyntaxError`.
 */
function isBodyReadFault(error: unknown): boolean {
	return error instanceof TypeError && error.cause instanceof Error;
}

/**
 * Sleep for a given number of milliseconds.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(new CancellationError());
	}

	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timeoutId);
			reject(new CancellationError());
		};

		const timeoutId = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);

		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Fetch with retry support and a response processor.
 *
 * @param url - URL to fetch
 * @param requestHeaders - Headers to send
 * @param processResponse - Callback to extract the desired value from the response
 * @param options - HTTP options
 * @param redirect - Redirect mode; with `manual`, a 3xx answer goes to `processResponse`
 * @returns Processed response value
 */
async function fetchWithRetry<T>(
	url: string,
	requestHeaders: Record<string, string>,
	processResponse: (response: Response) => Promise<T>,
	options: HttpOptions = {},
	redirect: "follow" | "manual" = "follow",
): Promise<T> {
	const {
		timeout = DEFAULT_TIMEOUT,
		retries = DEFAULT_RETRIES,
		retryDelay = DEFAULT_RETRY_DELAY,
		headers = {},
		signal,
	} = options;

	const { protocol } = new URL(url);
	if (protocol !== "https:" && protocol !== "http:") {
		throw new TypeError(`Unsupported URL protocol "${protocol}" in "${url}"`);
	}

	let lastError: Error | undefined;

	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			return await fetchWithTimeout(
				url,
				{
					method: "GET",
					headers: {
						...requestHeaders,
						...headers,
					},
					redirect,
				},
				timeout,
				signal,
				async (response) => {
					if (!response.ok && !(redirect === "manual" && isRedirect(response.status))) {
						throw await responseError(response, `HTTP ${response.status}`);
					}

					return await processResponse(response).catch((error: unknown) => {
						throw isBodyReadFault(error) ? connectionError(error, url) : error;
					});
				},
			);
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(String(error));

			if (attempt < retries && isRetryableError(error)) {
				const delay = retryDelay * Math.pow(2, attempt);
				await sleep(delay, signal);
				continue;
			}

			throw lastError;
		}
	}

	throw lastError ?? new NetworkError("Request failed after all retries");
}

/**
 * Fetch JSON with timeout and retry support.
 *
 * @param url - URL to fetch
 * @param options - HTTP options
 * @returns Parsed JSON response
 */
export async function fetchJson<T>(url: string, options: HttpOptions = {}): Promise<T> {
	return fetchWithRetry<T>(
		url,
		{ Accept: "application/json", "User-Agent": USER_AGENT },
		(response) => response.json() as Promise<T>,
		options,
	);
}

/**
 * Read the URL of the next page from a `Link` header.
 *
 * A relative link is resolved against the page it came from. A next page on
 * another origin is ignored, so that the request headers, which can hold a
 * token, go only to the origin of the first page.
 */
function nextPageUrl(response: Response, pageUrl: string, origin: string): string | null {
	const match = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "");
	if (!match) {
		return null;
	}
	const next = new URL(match[1], pageUrl);
	return next.origin === origin ? next.href : null;
}

/**
 * Fetch a JSON list that spans several pages, with timeout and retry support.
 *
 * The pages are read in order by following `rel="next"` in the `Link` header.
 * At most `maxPages` pages are read. When there are more, the items of the pages
 * read are returned and the rest are ignored, with no error.
 *
 * @param url - URL of the first page
 * @param options - HTTP options, used for each page
 * @param maxPages - Maximum number of pages to read
 * @returns Items of every page read, in order
 */
export async function fetchJsonPages<T>(url: string, options: HttpOptions, maxPages: number): Promise<T[]> {
	const origin = new URL(url).origin;
	const items: T[] = [];
	let next: string | null = url;

	for (let page = 0; next && page < maxPages; page++) {
		const pageUrl: string = next;
		const result: { data: T[]; next: string | null } = await fetchWithRetry(
			pageUrl,
			{ Accept: "application/json", "User-Agent": USER_AGENT },
			async (response) => ({ data: (await response.json()) as T[], next: nextPageUrl(response, pageUrl, origin) }),
			options,
		);
		items.push(...result.data);
		next = result.next;
	}

	return items;
}

/**
 * Fetch text with timeout and retry support.
 *
 * @param url - URL to fetch
 * @param options - HTTP options
 * @returns Response text
 */
export async function fetchText(url: string, options: HttpOptions = {}): Promise<string> {
	return fetchWithRetry<string>(url, { "User-Agent": USER_AGENT }, (response) => response.text(), options);
}

/**
 * Read where a URL redirects to, without following the redirect.
 *
 * @param url - URL that answers with a redirect
 * @param options - HTTP options
 * @returns Absolute URL of the `Location` header
 * @throws NetworkError when the answer is not a redirect or has no `Location`
 */
export async function fetchRedirectLocation(url: string, options: HttpOptions = {}): Promise<string> {
	return fetchWithRetry<string>(
		url,
		{ "User-Agent": USER_AGENT },
		async (response) => {
			// Only the header is read, so the body is released at once and the connection can be reused.
			await response.body?.cancel();
			const location = response.headers.get("location");
			if (!isRedirect(response.status) || !location) {
				throw new NetworkError(`HTTP ${response.status}: expected a redirect from ${url}`, {
					statusCode: response.status,
				});
			}
			return new URL(location, url).href;
		},
		options,
		"manual",
	);
}

function isRedirect(status: number): boolean {
	return status >= 300 && status < 400;
}
