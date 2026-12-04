/**
 * @title Registry Fetcher Module
 * @description Registry fetching and parsing.
 *
 * Handles loading the Quarto extensions registry with caching support.
 *
 * @module registry
 */

import type { Registry, RawRegistryEntry } from "../types/registry.js";
import { parseRegistry } from "../types/registry.js";
import type { AuthConfig } from "../types/auth.js";
import { getAuthHeaders } from "../types/auth.js";
import { CancellationError } from "../errors.js";
import { fetchJson } from "./http.js";
import {
	readCachedRegistry,
	readCachedRegistryEntry,
	writeCachedRegistry,
	getDefaultCacheDir,
	DEFAULT_CACHE_TTL,
} from "./cache.js";

/** Default registry URL. */
const DEFAULT_REGISTRY_URL = "https://m.canouil.dev/quarto-extensions/extensions.json";

/**
 * Options for fetching the registry.
 */
export interface RegistryOptions {
	/** Custom registry URL. */
	registryUrl?: string;
	/** Cache directory (uses platform default if not provided). */
	cacheDir?: string;
	/** Force refresh, ignoring cache. */
	forceRefresh?: boolean;
	/** Cache TTL in milliseconds (default: 24 hours). */
	cacheTtl?: number;
	/** Authentication configuration. */
	auth?: AuthConfig;
	/** Request timeout in milliseconds. */
	timeout?: number;
	/** AbortSignal for cancellation. */
	signal?: AbortSignal;
	/** On a failed fetch, return the cached registry for the same URL whatever its age. */
	allowStale?: boolean;
	/** Called when `allowStale` returns an expired cache instead of a fresh registry. */
	onStale?: (info: { cachedAt: Date; reason: string }) => void;
}

/**
 * Fetch the extension registry.
 *
 * @param options - Registry options
 * @returns Parsed registry
 */
export async function fetchRegistry(options: RegistryOptions = {}): Promise<Registry> {
	const {
		registryUrl = DEFAULT_REGISTRY_URL,
		cacheDir = getDefaultCacheDir(),
		forceRefresh = false,
		cacheTtl = DEFAULT_CACHE_TTL,
		auth,
		timeout,
		signal,
		allowStale = false,
		onStale,
	} = options;

	if (!forceRefresh && cacheDir) {
		const cached = await readCachedRegistry(cacheDir, registryUrl, cacheTtl);
		if (cached) {
			return cached;
		}
	}

	const headers = getAuthHeaders(auth, false);

	let raw: Record<string, RawRegistryEntry>;
	try {
		raw = await fetchJson<Record<string, RawRegistryEntry>>(registryUrl, {
			headers,
			timeout,
			signal,
		});
	} catch (error) {
		if (allowStale && cacheDir && !signal?.aborted && !(error instanceof CancellationError)) {
			const stale = await readCachedRegistryEntry(cacheDir, registryUrl, Infinity);
			if (stale) {
				onStale?.({ cachedAt: stale.cachedAt, reason: error instanceof Error ? error.message : String(error) });
				return stale.registry;
			}
		}
		throw error;
	}

	const registry = parseRegistry(raw);

	if (cacheDir) {
		await writeCachedRegistry(cacheDir, registryUrl, registry);
	}

	return registry;
}

/**
 * Get the default registry URL.
 */
export function getDefaultRegistryUrl(): string {
	return DEFAULT_REGISTRY_URL;
}
