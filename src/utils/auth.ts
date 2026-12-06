import * as vscode from "vscode";
import {
	createAuthConfig,
	AuthenticationError,
	NetworkError,
	RateLimitError,
	RepositoryNotFoundError,
	SamlSsoError,
	getErrorMessage,
	type AuthConfig,
} from "@quarto-wizard/core";
import { logMessage } from "./log";
import { STORAGE_KEY_USE_VSCODE_GITHUB_SESSION } from "../constants";

/**
 * Scopes required for accessing private GitHub repositories.
 */
export const GITHUB_SCOPES = ["repo"];

/**
 * The sign-in request that says why Quarto Wizard asks for GitHub access.
 * A provider that does not show `detail` still signs the user in.
 */
const SIGN_IN_PROMPT = {
	detail: "Quarto Wizard uses your GitHub account to read private extension repositories and to avoid rate limits.",
};

/**
 * Key for storing manual GitHub token in SecretStorage.
 */
const MANUAL_TOKEN_KEY = "quartoWizard.githubToken";

/**
 * Get GitHub authentication configuration using the following priority:
 * 1. Manual token (SecretStorage) - if user explicitly set one.
 * 2. Environment variables (QUARTO_WIZARD_TOKEN, GH_TOKEN, GITHUB_TOKEN).
 * 3. VSCode GitHub session - only if the user has opted in via
 *    {@link enableVSCodeSessionAuth} (command
 *    `quartoWizard.signInWithGitHubSession` or the "Sign In" action in the
 *    reactive private-repo dialog). The session is fetched silently, so no UI
 *    is ever shown from this call site.
 *
 * @param context - The extension context for accessing secrets and state.
 * @returns AuthConfig with GitHub token if available.
 */
export async function getAuthConfig(context: vscode.ExtensionContext): Promise<AuthConfig> {
	// 1. Check for manual token (highest priority)
	const manualToken = await context.secrets.get(MANUAL_TOKEN_KEY);
	if (manualToken) {
		logMessage("Using manual GitHub token from SecretStorage.", "info");
		return createAuthConfig({ githubToken: manualToken });
	}

	// 2. Fall back to environment variables (handled by createAuthConfig)
	const envAuthConfig = createAuthConfig();
	if (envAuthConfig.githubToken) {
		logMessage("Using GitHub token from environment variable (QUARTO_WIZARD_TOKEN, GH_TOKEN or GITHUB_TOKEN).", "info");
		return envAuthConfig;
	}

	// 3. Silently reuse the VSCode GitHub session, but only if the user has
	//    explicitly opted in. The silent: true flag guarantees no UI is shown
	//    here, so this cannot re-introduce the issue PR #252 fixed.
	const optedIn = context.globalState.get<boolean>(STORAGE_KEY_USE_VSCODE_GITHUB_SESSION) === true;
	if (optedIn) {
		try {
			const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, { silent: true });
			if (session) {
				logMessage("Using GitHub token from VSCode session (opted-in).", "info");
				return createAuthConfig({ githubToken: session.accessToken });
			}
			logMessage("Session opt-in is enabled but no VSCode GitHub session is available.", "debug");
		} catch (error) {
			logMessage(`Silent VSCode GitHub session check failed: ${getErrorMessage(error)}.`, "debug");
		}
	}

	return envAuthConfig;
}

/**
 * Trigger an explicit VSCode GitHub sign-in and record the session opt-in
 * flag so that subsequent {@link getAuthConfig} calls will silently reuse the
 * session. Used by the `quartoWizard.signInWithGitHubSession` command and by
 * the `Sign In` action of the reactive private-repo dialog.
 *
 * @param context - The extension context for persisting the opt-in flag.
 * @returns True if a session was obtained and the flag was set, false otherwise.
 */
export async function enableVSCodeSessionAuth(context: vscode.ExtensionContext): Promise<boolean> {
	try {
		const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, { createIfNone: SIGN_IN_PROMPT });
		if (!session) {
			logMessage("GitHub sign-in did not return a session.", "warn");
			return false;
		}
		await context.globalState.update(STORAGE_KEY_USE_VSCODE_GITHUB_SESSION, true);
		logMessage("GitHub session opt-in enabled. Quarto Wizard will use the VSCode GitHub session.", "info");
		return true;
	} catch (error) {
		logMessage(`GitHub sign-in was cancelled or failed: ${getErrorMessage(error)}.`, "warn");
		return false;
	}
}

/**
 * Clear the session opt-in flag so that {@link getAuthConfig} no longer
 * consults the VSCode GitHub session. Does not sign the user out of VSCode
 * itself — that is VSCode's responsibility and must be user-initiated.
 *
 * @param context - The extension context for persisting the opt-in flag.
 */
export async function disableVSCodeSessionAuth(context: vscode.ExtensionContext): Promise<void> {
	await context.globalState.update(STORAGE_KEY_USE_VSCODE_GITHUB_SESSION, false);
	logMessage("GitHub session opt-in cleared.", "info");
}

/**
 * Set a manual GitHub token (stored securely in SecretStorage).
 * When set, this token takes priority over environment variables.
 *
 * @param context - The extension context for accessing secrets.
 * @param token - The GitHub personal access token to store.
 */
export async function setManualToken(context: vscode.ExtensionContext, token: string): Promise<void> {
	await context.secrets.store(MANUAL_TOKEN_KEY, token);
	logMessage("Manual GitHub token stored securely.", "info");
}

/**
 * Clear the manual GitHub token.
 * After clearing, authentication will fall back to environment variables.
 *
 * @param context - The extension context for accessing secrets.
 */
export async function clearManualToken(context: vscode.ExtensionContext): Promise<void> {
	await context.secrets.delete(MANUAL_TOKEN_KEY);
	logMessage("Manual GitHub token cleared.", "info");
}

/**
 * Options for {@link handleAuthError}.
 */
export interface HandleAuthErrorOptions {
	/**
	 * Extension context used to persist the session opt-in flag when the user
	 * clicks "Sign In" in the private-repo dialog. Required for that flow.
	 */
	context?: vscode.ExtensionContext;
	/**
	 * When true, a 404/"not found" error on an attempt that used no auth
	 * triggers a "may be private, sign in?" dialog. Should only be set by
	 * explicit GitHub install/use entry points so that registry, URL, local,
	 * brand, tree refresh and `handleUri` callers keep their current behaviour.
	 */
	offerSessionOnNotFound?: boolean;
	/**
	 * Whether the failing attempt was authenticated. Used to suppress the
	 * private-repo sign-in dialog when the user was already signed in and hit a
	 * genuine 404.
	 */
	hadAuth?: boolean;
	/**
	 * Whether the failing token came from an environment variable. That token
	 * takes precedence over a GitHub session, so signing in cannot replace it.
	 */
	environmentToken?: boolean;
}

/**
 * Signs in to GitHub on behalf of the user.
 * When a context is available, this goes through {@link enableVSCodeSessionAuth}
 * so the session opt-in flag is persisted and future calls silently reuse the
 * session via {@link getAuthConfig}. Without a context, a bare `getSession`
 * call still lets this single retry succeed.
 *
 * @param prefix - Log prefix for messages.
 * @param context - Extension context, if available.
 * @returns True if the user signed in.
 */
async function signInToGitHub(prefix: string, context?: vscode.ExtensionContext): Promise<boolean> {
	logMessage(`${prefix} User requested GitHub sign-in.`, "info");
	if (context) {
		return enableVSCodeSessionAuth(context);
	}
	try {
		const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, {
			createIfNone: SIGN_IN_PROMPT,
		});
		return Boolean(session);
	} catch {
		logMessage(`${prefix} GitHub sign-in was cancelled or failed.`, "warn");
		return false;
	}
}

/**
 * Checks whether an error indicates an authentication failure and, if so,
 * shows a dialog offering to sign in or set a token.
 *
 * When `offerSessionOnNotFound` is set and `hadAuth` is false, a 404 /
 * {@link RepositoryNotFoundError} additionally triggers a "may be private"
 * sign-in dialog. Clicking `Sign In` there also sets the session opt-in flag
 * via {@link enableVSCodeSessionAuth}, so future installs do not re-prompt.
 *
 * @param prefix - Log prefix for messages.
 * @param error - The error to inspect.
 * @param options - Optional flags controlling extra branches.
 * @returns True if authentication was obtained (user signed in successfully),
 *   false otherwise. Callers can use this to optionally retry the operation.
 */
export async function handleAuthError(
	prefix: string,
	error: unknown,
	options: HandleAuthErrorOptions = {},
): Promise<boolean> {
	const { context, offerSessionOnNotFound = false, hadAuth = false, environmentToken = false } = options;

	// 0a. SAML SSO branch — must come before the generic 401/403 check because
	//     SamlSsoError extends NetworkError with statusCode 403 and would
	//     otherwise be caught as a generic auth failure.
	//     The user must visit the GitHub authorisation URL to unblock the token;
	//     neither signing in again nor setting a different token will help.
	//
	//     The core library already validates the URL before constructing
	//     SamlSsoError, but as defence-in-depth we re-validate the scheme and
	//     host here so a bug in the core cannot lead the extension to open an
	//     attacker-controlled URI in the user's browser.
	if (error instanceof SamlSsoError) {
		logMessage(`${prefix} SAML SSO enforcement detected. Offering authorisation URL.`, "info");
		const action = await vscode.window.showErrorMessage(
			"Access blocked by SAML SSO. Authorise your token for this organisation to continue.",
			"Authorise",
			"Set Token",
		);
		if (action === "Authorise") {
			let uri: vscode.Uri;
			try {
				uri = vscode.Uri.parse(error.authorizationUrl, true);
			} catch {
				logMessage(
					`${prefix} Refusing to open unparseable SAML authorisation URL: ${error.authorizationUrl}.`,
					"error",
				);
				return false;
			}
			if (uri.scheme !== "https" || uri.authority !== "github.com") {
				logMessage(`${prefix} Refusing to open unexpected SAML authorisation URL: ${error.authorizationUrl}.`, "error");
				return false;
			}
			await vscode.env.openExternal(uri);
		} else if (action === "Set Token") {
			await vscode.commands.executeCommand("quartoWizard.setGitHubToken");
		}
		return false;
	}

	// 0b. A rate limit is not an auth failure. RateLimitError extends NetworkError
	//     with statusCode 403 or 429, and its message matches the string fallback
	//     below, so it must return before the not-found and 401/403 checks.
	//     Signing in only helps when the failing attempt was anonymous.
	if (error instanceof RateLimitError) {
		if (hadAuth) {
			logMessage(`${prefix} GitHub rate limit reached while authenticated.`, "warn");
			void vscode.window.showWarningMessage("GitHub rate limit reached. Try again later.");
			return false;
		}
		const action = await vscode.window.showErrorMessage(
			"GitHub rate limit reached. Sign in to GitHub to raise the limit.",
			"Sign In",
			"Set Token",
		);
		if (action === "Sign In") {
			return signInToGitHub(prefix, context);
		}
		if (action === "Set Token") {
			await vscode.commands.executeCommand("quartoWizard.setGitHubToken");
		}
		return false;
	}

	// 0c. Private-repo 404 branch for explicit GitHub install/use entry points.
	//    GitHub returns 404 for private repositories accessed without credentials
	//    (to avoid leaking their existence), so a "not found" on an unauthenticated
	//    attempt is ambiguous. Offer the user a chance to sign in.
	if (offerSessionOnNotFound && !hadAuth) {
		const isNotFoundError =
			error instanceof RepositoryNotFoundError || (error instanceof NetworkError && error.statusCode === 404);
		if (isNotFoundError) {
			const action = await vscode.window.showErrorMessage(
				"Repository not found. If it is private, sign in to GitHub to access it.",
				"Sign In",
				"Set Token",
			);
			if (action === "Sign In") {
				if (!context) {
					logMessage(`${prefix} Cannot sign in: no extension context supplied to handleAuthError.`, "warn");
					return false;
				}
				logMessage(`${prefix} User requested GitHub sign-in for possible private repository.`, "info");
				return enableVSCodeSessionAuth(context);
			}
			if (action === "Set Token") {
				await vscode.commands.executeCommand("quartoWizard.setGitHubToken");
			}
			return false;
		}
	}

	// 1. Check for typed core errors (most reliable, avoids string matching).
	const isTypedAuthError =
		error instanceof AuthenticationError ||
		(error instanceof NetworkError && (error.statusCode === 401 || error.statusCode === 403));

	// 2. Check for structured error properties from non-core errors.
	const statusCode = isTypedAuthError
		? undefined
		: error && typeof error === "object" && Object.hasOwn(error, "statusCode")
			? (error as Record<string, unknown>).statusCode
			: error && typeof error === "object" && Object.hasOwn(error, "status")
				? (error as Record<string, unknown>).status
				: undefined;

	// Some HTTP libraries store status codes as strings, so check both.
	const isAuthStatus = statusCode === 401 || statusCode === "401" || statusCode === 403 || statusCode === "403";

	// 3. String-based fallback for libraries that only throw string errors.
	// Patterns are deliberately narrow to avoid false positives:
	// - "status 401", "status: 403", "HTTP 401" (status code in context).
	// - "authentication [token] failed/required/..." and the reverse order
	//   "failed/denied/... authentication" (forward: up to 10 chars, reverse: up
	//   to 5 chars to avoid "Failed to parse authentication..." false positives).
	// - "401: Unauthorized", "403 - Forbidden" (status code + HTTP reason phrase).
	// - Standalone "Unauthorized" / "Forbidden" (whole message or after colon).
	const message = getErrorMessage(error);
	const isAuthMessage =
		/\bstatus\b.{0,20}\b(401|403)\b/i.test(message) ||
		/\bHTTP\s+(401|403)\b/i.test(message) ||
		/\bauthentication\b.{0,10}\b(fail(?:ed|ure)?|required|denied|invalid|expired)\b/i.test(message) ||
		/\b(fail(?:ed|ure)?|required|denied|invalid|expired)\b.{0,5}\bauthentication\b/i.test(message) ||
		/\b(401|403)\b[:\s,;-]+(Unauthorized|Forbidden)\b/i.test(message) ||
		/(?<!\d):\s*(Unauthorized|Forbidden)\s*$/i.test(message) ||
		/^(Unauthorized|Forbidden)$/i.test(message.trim());

	if ((isTypedAuthError || isAuthStatus || isAuthMessage) && environmentToken) {
		logMessage(`${prefix} GitHub refused the token from an environment variable.`, "warn");
		const action = await vscode.window.showErrorMessage(
			"GitHub refused the token from QUARTO_WIZARD_TOKEN, GH_TOKEN or GITHUB_TOKEN. Update the variable, or set a token in Quarto Wizard, which takes precedence.",
			"Set Token",
		);
		if (action === "Set Token") {
			await vscode.commands.executeCommand("quartoWizard.setGitHubToken");
		}
		return false;
	}

	if (isTypedAuthError || isAuthStatus || isAuthMessage) {
		const action = await vscode.window.showErrorMessage(
			"Authentication may be required. Sign in to GitHub to access private repositories.",
			"Sign In",
			"Set Token",
		);
		if (action === "Sign In") {
			return signInToGitHub(prefix, context);
		} else if (action === "Set Token") {
			await vscode.commands.executeCommand("quartoWizard.setGitHubToken");
		}
	}
	return false;
}

/**
 * Whether an auth configuration carries the token of an environment variable.
 *
 * @param auth - The auth configuration of a failed attempt.
 * @returns True when its GitHub token is the one that the environment gives.
 */
export function usesEnvironmentToken(auth: AuthConfig | undefined): boolean {
	const token = auth?.githubToken;
	return Boolean(token) && token === createAuthConfig().githubToken;
}

/**
 * Logs the authentication status for an operation.
 * Logs "Authentication: none (public access)." when no auth is configured.
 *
 * @param auth - The authentication configuration.
 */
export function logAuthStatus(auth: AuthConfig | undefined): void {
	if (!auth?.githubToken && (auth?.httpHeaders?.length ?? 0) === 0) {
		logMessage("Authentication: none (public access).", "info");
	}
}
