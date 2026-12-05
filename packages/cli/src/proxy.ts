import * as http from "node:http";
import { CliError } from "./errors";
import { ExitCode } from "./exitCodes";

const PROXY_VARIABLES = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"] as const;

type SetGlobalProxy = (env: NodeJS.ProcessEnv) => () => void;

function maskCredentials(value: string): string {
	return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^@/]*@/i, "$1***@");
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
		return setGlobal(env);
	} catch (error) {
		const values = set.map((name) => `${name}=${maskCredentials(env[name] ?? "")}`).join(", ");
		const reason = error instanceof Error ? ` ${error.message}` : "";
		throw new CliError(
			`Cannot use the proxy that the environment names (${values}).${reason}`,
			ExitCode.Usage,
			"Write the proxy as a URL with its scheme, for example http://proxy.example.com:8080.",
			"USAGE",
		);
	}
}
