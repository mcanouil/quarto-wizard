/**
 * @title Auth
 * @description Authentication configuration types.
 *
 * Quarto Wizard supports GitHub authentication via environment variables.
 * This is useful for accessing private repositories or increasing API rate limits.
 *
 * @module auth
 *
 * @envvar QUARTO_WIZARD_TOKEN - GitHub personal access token for Quarto Wizard (read first).
 * @envvar GH_TOKEN - GitHub personal access token used by the GitHub CLI (read second).
 * @envvar GITHUB_TOKEN - GitHub personal access token for API authentication (read third).
 *
 * The first variable that is set to a non-empty value wins, in the order above.
 *
 * @example Setting GitHub token for private repository access
 * ```bash
 * export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
 * ```
 *
 * @example Using a token that only Quarto Wizard reads
 * ```bash
 * export QUARTO_WIZARD_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
 * ```
 *
 * @note Tokens can also be set via VS Code settings or the extension's authentication UI.
 */

/**
 * HTTP header for custom authentication.
 */
export interface HttpHeader {
	/** Header name (e.g., "Authorization"). */
	name: string;
	/** Header value (e.g., "Bearer token123"). */
	value: string;
}

/**
 * Authentication configuration for API requests.
 */
export interface AuthConfig {
	/** GitHub personal access token for GitHub API and private repos. */
	githubToken?: string;
	/** Custom HTTP headers, sent only to the host of a URL source. */
	httpHeaders: HttpHeader[];
}

/**
 * Options for creating an AuthConfig.
 */
export interface AuthConfigOptions {
	/** GitHub personal access token. */
	githubToken?: string;
	/** HTTP headers in "Name: Value" format. */
	httpHeaders?: string[];
}

/**
 * Create an AuthConfig from options.
 * Automatically reads from environment variables if not provided.
 *
 * @param options - Configuration options
 * @returns AuthConfig object
 * @throws Error if header format is invalid
 */
export function createAuthConfig(options: AuthConfigOptions = {}): AuthConfig {
	const headers: HttpHeader[] = [];

	for (const header of options.httpHeaders ?? []) {
		const colonIndex = header.indexOf(":");

		if (colonIndex === -1) {
			throw new Error(`Invalid header format: "${header}". Expected "Name: Value".`);
		}

		const name = header.substring(0, colonIndex).trim();
		const value = header.substring(colonIndex + 1).trim();

		if (!/^[A-Za-z0-9_-]+$/.test(name)) {
			throw new Error(
				`Invalid header name "${name}": only alphanumeric characters, hyphens, and underscores are allowed.`,
			);
		}

		if (/[\r\n]/.test(value)) {
			throw new Error(`Invalid header value for "${name}": value must not contain newline characters.`);
		}

		headers.push({ name, value });
	}

	const githubToken = options.githubToken ?? resolveEnvToken()?.token;

	return {
		githubToken,
		httpHeaders: headers,
	};
}

/**
 * Environment variable that supplied a token.
 */
export type TokenSource = "QUARTO_WIZARD_TOKEN" | "GH_TOKEN" | "GITHUB_TOKEN";

const TOKEN_SOURCES: readonly TokenSource[] = ["QUARTO_WIZARD_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/**
 * Read a GitHub token from the environment.
 * The order is `QUARTO_WIZARD_TOKEN`, `GH_TOKEN`, then `GITHUB_TOKEN`.
 * An empty value counts as unset.
 *
 * @param env - Environment to read, `process.env` by default
 * @returns The token and the variable it came from, or null when none is set
 */
export function resolveEnvToken(env: NodeJS.ProcessEnv = process.env): { token: string; source: TokenSource } | null {
	for (const source of TOKEN_SOURCES) {
		const token = env[source];
		if (token) {
			return { token, source };
		}
	}
	return null;
}

/**
 * Get authorization headers for a request.
 *
 * The custom `httpHeaders` are left out unless `includeHttpHeaders` is set,
 * so that they reach only the host of a URL source.
 *
 * @param auth - Authentication configuration
 * @param isGitHub - Whether this is a GitHub API request
 * @param includeHttpHeaders - Whether to add the custom `httpHeaders`
 * @returns Headers object for fetch
 */
export function getAuthHeaders(
	auth: AuthConfig | undefined,
	isGitHub: boolean,
	includeHttpHeaders = false,
): Record<string, string> {
	const headers: Record<string, string> = {};

	if (isGitHub && auth?.githubToken) {
		headers["Authorization"] = `Bearer ${auth.githubToken}`;
	}

	if (includeHttpHeaders && auth?.httpHeaders) {
		for (const header of auth.httpHeaders) {
			// Prevent user-supplied headers from overriding the Authorization
			// header, which is set from the GitHub token above.
			if (header.name.toLowerCase() === "authorization" && headers["Authorization"]) {
				continue;
			}
			headers[header.name] = header.value;
		}
	}

	return headers;
}
