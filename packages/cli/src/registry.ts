import { fetchRegistry, type Registry, type RegistryOptions } from "@quarto-wizard/core";
import { toCliError } from "./errors";
import type { Settings } from "./config/settings";
import type { CliIO } from "./io";
import type { Output } from "./output";

const MINUTE = 60_000;

/**
 * Registry options for a read command.
 * An expired cache answers when the fetch fails, with one warning that names the cache time.
 * The registry request carries no GitHub token.
 */
export function registryOptions(io: CliIO, settings: Settings, output: Output): RegistryOptions {
	return {
		registryUrl: settings.registryUrl.value,
		cacheTtl: settings.cacheTtlMinutes.value * MINUTE,
		signal: io.interrupt.signal,
		allowStale: true,
		onStale: ({ cachedAt, reason }) => {
			output.warn(`Could not fetch the registry (${reason}). Using the cache from ${cachedAt.toISOString()}.`);
		},
	};
}

/**
 * Fetches the registry.
 * With no usable cache, a failure is an error with exit code 1.
 */
export async function readRegistry(io: CliIO, settings: Settings, output: Output): Promise<Registry> {
	try {
		return await fetchRegistry(registryOptions(io, settings, output));
	} catch (error) {
		throw toCliError(error);
	}
}
