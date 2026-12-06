/**
 * @title Proxy Configuration Module
 * @description Proxy configuration of the command-line tool from environment variables.
 *
 * The command-line tool sends its requests through the proxy that these variables name, with the proxy support of Node.js.
 * The extension follows the proxy configuration of the editor (`http.proxy` and `http.proxySupport`) instead.
 *
 * @module proxy
 *
 * @envvar HTTP_PROXY - Proxy URL for HTTP requests, and for HTTPS requests when no HTTPS proxy is set.
 * @envvar http_proxy - Proxy URL for HTTP requests (lowercase variant).
 * @envvar HTTPS_PROXY - Proxy URL for HTTPS requests.
 * @envvar https_proxy - Proxy URL for HTTPS requests (lowercase variant).
 * @envvar NO_PROXY - Comma-separated list of hosts that the requests reach without the proxy.
 * @envvar no_proxy - Comma-separated list of hosts that the requests reach without the proxy (lowercase variant).
 *
 * The lowercase variants take precedence over the uppercase ones if both are set.
 *
 * @example Setting a proxy for HTTPS requests
 * ```bash
 * export HTTPS_PROXY=http://proxy.example.com:8080
 * ```
 *
 * @example Setting a proxy with authentication
 * ```bash
 * export HTTPS_PROXY=http://user:password@proxy.example.com:8080
 * ```
 *
 * @example Reaching some hosts without the proxy
 * ```bash
 * export NO_PROXY=localhost,127.0.0.1,.internal.corp
 * ```
 *
 * @note A proxy URL must start with its scheme, `http://` or `https://`. If a command that makes requests cannot use a value, it stops with exit code 2 and names the variable. `list`, `remove`, `config path` and `config list` ignore the proxy variables.
 */

import * as http from "node:http";
import { CliError } from "./errors";
import { ExitCode } from "./exitCodes";

const PROXY_VARIABLES = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"] as const;

type SetGlobalProxy = (env: NodeJS.ProcessEnv) => () => void;

function maskCredentials(value: string): string {
	return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)?.*@/i, "$1***@");
}

/**
 * Gives HTTPS requests the HTTP proxy when no HTTPS proxy is set, as Quarto Wizard 3 did.
 * Node.js reads `HTTPS_PROXY` for HTTPS requests only, and every request of the tool is HTTPS.
 */
function withHttpsFallback(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	if (env.https_proxy || env.HTTPS_PROXY) {
		return env;
	}
	const httpProxy = env.http_proxy || env.HTTP_PROXY;
	return httpProxy ? { ...env, HTTPS_PROXY: httpProxy, https_proxy: httpProxy } : env;
}

/**
 * Sends every later `fetch` through the proxy that the environment names, with the built-in proxy support of Node.
 *
 * @param env - Environment to read `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and their lowercase forms from.
 * @param setGlobal - Function that installs the proxy, `http.setGlobalProxyFromEnv` by default.
 * @returns The function that restores the previous agents, or `undefined` when no proxy variable is set.
 * @throws CliError with exit code 2 when a proxy value cannot be used.
 */
export function enableEnvProxy(
	env: NodeJS.ProcessEnv,
	setGlobal: SetGlobalProxy = http.setGlobalProxyFromEnv,
): (() => void) | undefined {
	const set = PROXY_VARIABLES.filter((name) => env[name]);
	if (set.length === 0) {
		return undefined;
	}
	try {
		return setGlobal(withHttpsFallback(env));
	} catch (error) {
		const values = set.map((name) => `${name}=${maskCredentials(env[name] ?? "")}`).join(", ");
		let reason = error instanceof Error ? ` ${error.message}` : "";
		for (const name of set) {
			const value = env[name] ?? "";
			reason = reason.split(value).join(maskCredentials(value));
		}
		throw new CliError(
			`Cannot use the proxy that the environment names (${values}).${reason}`,
			ExitCode.Usage,
			"Write the proxy as a URL with its scheme, for example http://proxy.example.com:8080.",
			"USAGE",
		);
	}
}
