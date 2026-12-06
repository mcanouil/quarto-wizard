/**
 * @title Errors
 * @description Error types for @quarto-wizard/core.
 *
 * Provides typed error classes for handling various failure scenarios.
 *
 * @module errors
 */

import type { ExtensionId } from "./types/extension.js";
import { formatExtensionId } from "./types/extension.js";
import { formatLocalEdit, type LocalEdit } from "./types/localEdit.js";

/**
 * Options for constructing a QuartoWizardError.
 */
export interface QuartoWizardErrorOptions {
	/** Suggestion for how to resolve the error. */
	suggestion?: string;
	/** Original error that caused this error. */
	cause?: unknown;
}

/**
 * Base error class for all Quarto Wizard errors.
 */
export class QuartoWizardError extends Error {
	/** Error code for programmatic handling. */
	readonly code: string;
	/** Suggestion for how to resolve the error. */
	readonly suggestion?: string;

	constructor(message: string, code: string, options?: QuartoWizardErrorOptions) {
		super(message, { cause: options?.cause });
		this.name = "QuartoWizardError";
		this.code = code;
		this.suggestion = options?.suggestion;

		// Maintain proper stack trace in V8 environments
		if (Error.captureStackTrace) {
			Error.captureStackTrace(this, this.constructor);
		}
	}

	/**
	 * Format the error for display.
	 */
	format(): string {
		let result = `${this.name}: ${this.message}`;
		if (this.suggestion) {
			result += `\n  Suggestion: ${this.suggestion}`;
		}
		return result;
	}
}

/**
 * Error related to extension operations (install, update, remove).
 */
export class ExtensionError extends QuartoWizardError {
	constructor(message: string, options?: QuartoWizardErrorOptions & { code?: string }) {
		super(message, options?.code ?? "EXTENSION_ERROR", options);
		this.name = "ExtensionError";
	}
}

/**
 * Error thrown when an install would replace an extension that was edited after it was installed.
 */
export class LocalEditsError extends ExtensionError {
	/** Extension that has local changes. */
	readonly extensionId: ExtensionId;
	/** Differences between the installed extension and its install record. */
	readonly edits: LocalEdit[];

	constructor(extensionId: ExtensionId, edits: LocalEdit[]) {
		const changes = edits.map(formatLocalEdit).join(", ");
		super(`${formatExtensionId(extensionId)} has local changes: ${changes}`, {
			code: "LOCAL_EDITS",
			suggestion: "Use the force option to replace the extension and discard the local changes",
		});
		this.name = "LocalEditsError";
		this.extensionId = extensionId;
		this.edits = edits;
	}
}

/**
 * Error thrown when a change to tag mode finds no version tag in the repository.
 */
export class NoVersionTagError extends ExtensionError {
	/** Repository, as "owner/repo". */
	readonly repository: string;

	constructor(repository: string) {
		super(`${repository} has no version tag that this install can follow.`, {
			code: "NO_VERSION_TAG",
			suggestion:
				"Keep the current update source until the repository publishes a version tag. A stable install does not follow prerelease tags.",
		});
		this.name = "NoVersionTagError";
		this.repository = repository;
	}
}

/**
 * Error when authentication is required or failed.
 */
export class AuthenticationError extends QuartoWizardError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, "AUTH_ERROR", {
			suggestion:
				"Provide a GitHub token via the QUARTO_WIZARD_TOKEN, GH_TOKEN or GITHUB_TOKEN environment variable or auth option",
			cause: options?.cause,
		});
		this.name = "AuthenticationError";
	}
}

/**
 * Error when a repository or resource is not found.
 */
export class RepositoryNotFoundError extends QuartoWizardError {
	constructor(message: string, options?: { suggestion?: string; cause?: unknown }) {
		super(message, "NOT_FOUND", {
			suggestion: options?.suggestion ?? "Check if the repository exists and you have access to it",
			cause: options?.cause,
		});
		this.name = "RepositoryNotFoundError";
	}
}

/**
 * Error related to network operations.
 */
export class NetworkError extends QuartoWizardError {
	/** HTTP status code if available. */
	readonly statusCode?: number;

	constructor(message: string, options?: { statusCode?: number; cause?: unknown; suggestion?: string }) {
		super(message, "NETWORK_ERROR", {
			suggestion: options?.suggestion ?? "Check your internet connection and try again",
			cause: options?.cause,
		});
		this.name = "NetworkError";
		this.statusCode = options?.statusCode;
	}
}

/**
 * Error thrown when a GitHub organisation enforces SAML SSO and the token has
 * not been authorised for that organisation.
 *
 * GitHub signals this with HTTP 403 and an `X-GitHub-SSO` response header
 * containing the URL the user must visit to authorise their token.
 */
export class SamlSsoError extends NetworkError {
	/** URL provided by GitHub to authorise the token for SAML SSO. */
	readonly authorizationUrl: string;

	constructor(message: string, options: { authorizationUrl: string; cause?: unknown }) {
		super(message, { statusCode: 403, cause: options.cause });
		this.name = "SamlSsoError";
		this.authorizationUrl = options.authorizationUrl;
	}
}

/**
 * Error thrown when GitHub refuses a request because of a rate limit.
 *
 * GitHub signals a primary or a secondary rate limit with HTTP 403 or 429.
 * A 403 for any other reason means denied access and stays a plain
 * {@link NetworkError}.
 */
export class RateLimitError extends NetworkError {
	/** When the limit resets, if GitHub said so in `x-ratelimit-reset` or `retry-after`. */
	readonly resetAt?: Date;

	constructor(message: string, options: { statusCode: number; resetAt?: Date; cause?: unknown }) {
		super(message, options);
		this.name = "RateLimitError";
		this.resetAt = options.resetAt;
	}
}

/**
 * Check if an error is a SamlSsoError.
 */
export function isSamlSsoError(error: unknown): error is SamlSsoError {
	return error instanceof SamlSsoError;
}

/**
 * Error related to security issues (path traversal, zip bombs, etc.).
 */
export class SecurityError extends QuartoWizardError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, "SECURITY_ERROR", { cause: options?.cause });
		this.name = "SecurityError";
	}
}

/**
 * Error when parsing a manifest file fails.
 */
export class ManifestError extends QuartoWizardError {
	/** Path to the manifest file. */
	readonly manifestPath?: string;

	constructor(message: string, options?: { manifestPath?: string; cause?: unknown }) {
		super(message, "MANIFEST_ERROR", {
			suggestion: options?.manifestPath ? `Check the manifest file at: ${options.manifestPath}` : undefined,
			cause: options?.cause,
		});
		this.name = "ManifestError";
		this.manifestPath = options?.manifestPath;
	}
}

/**
 * Error when a version cannot be resolved.
 */
export class VersionError extends QuartoWizardError {
	constructor(message: string, options?: QuartoWizardErrorOptions) {
		super(message, "VERSION_ERROR", options);
		this.name = "VersionError";
	}
}

/**
 * Error thrown when an operation is cancelled by the user.
 *
 * Use this instead of throwing a generic Error with a cancellation message,
 * so callers can reliably detect cancellation via instanceof rather than
 * fragile string matching.
 */
export class CancellationError extends QuartoWizardError {
	constructor(message = "Operation cancelled by the user.") {
		super(message, "CANCELLED");
		this.name = "CancellationError";
	}
}

/**
 * Check if an error is a CancellationError.
 */
export function isCancellationError(error: unknown): error is CancellationError {
	return error instanceof CancellationError;
}

/**
 * Check if an error is a QuartoWizardError.
 */
export function isQuartoWizardError(error: unknown): error is QuartoWizardError {
	return error instanceof QuartoWizardError;
}

/**
 * Extract a human-readable message from an unknown error value.
 */
export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Wrap an unknown error as a QuartoWizardError.
 */
export function wrapError(error: unknown, context?: string): QuartoWizardError {
	if (isQuartoWizardError(error)) {
		return error;
	}

	const message = getErrorMessage(error);
	const contextPrefix = context ? `${context}: ` : "";

	return new QuartoWizardError(`${contextPrefix}${message}`, "UNKNOWN_ERROR", {
		cause: error instanceof Error ? error : undefined,
	});
}

/**
 * Throw a CancellationError when the signal has been aborted.
 */
export function throwIfCancelled(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new CancellationError();
	}
}

/**
 * Check if an error is the rejection of an aborted request.
 */
export function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

/**
 * Convert a rejection of the global fetch, or of a read of its response body, into a NetworkError.
 *
 * The global fetch rejects a connection fault with `TypeError: fetch failed`, and a body that is
 * cut short with `TypeError: terminated`. The reason is in the `cause` chain.
 * The message names the host and the first error code of that chain, such as `ENOTFOUND`.
 * Call it only for a rejection that is not an abort.
 *
 * @param error - The rejection
 * @param url - The requested URL
 * @returns The rejection itself when it is a NetworkError, otherwise a NetworkError whose `cause` is the rejection
 */
export function connectionError(error: unknown, url: string): NetworkError {
	if (error instanceof NetworkError) {
		return error;
	}

	let host = url;
	try {
		host = new URL(url).host;
	} catch {
		// The URL is kept whole when it does not parse.
	}

	let code: string | undefined;
	let reason = getErrorMessage(error);
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
		const currentCode = (current as { code?: unknown }).code;
		if (code === undefined && typeof currentCode === "string") {
			code = currentCode;
		}
		reason = current.message || reason;
		current = current.cause;
	}

	const detail = code && !reason.includes(code) ? `${reason} (${code})` : reason;
	return new NetworkError(`Connection to ${host} failed: ${detail}`, {
		cause: error,
		suggestion: "Check your internet connection, proxy and DNS settings, then try again",
	});
}
