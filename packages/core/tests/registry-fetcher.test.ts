import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancellationError } from "../src/errors.js";
import { fetchRegistry } from "../src/registry/fetcher.js";
import { parseRegistry } from "../src/types/registry.js";
import { getCacheFilePath } from "../src/registry/cache.js";
import { proxyFetch } from "../src/proxy/index.js";

vi.mock("../src/proxy/index.js", () => ({
	proxyFetch: vi.fn(),
}));

describe("fetchRegistry", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(proxyFetch).mockResolvedValue(new Response("{}", { status: 200 }));
	});

	it("sends no request when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(fetchRegistry({ cacheDir: "", signal: controller.signal })).rejects.toBeInstanceOf(CancellationError);

		expect(proxyFetch).not.toHaveBeenCalled();
	});
});

describe("fetchRegistry with allowStale", () => {
	const url = "https://registry.test/extensions.json";
	const entry = parseRegistry({
		"owner/name": { owner: "owner", title: "T", nameWithOwner: "owner/name", description: "D" },
	});
	let cacheDir: string;
	let cachedAt: number;

	function writeCache(cacheUrl: string, age: number): void {
		cachedAt = Date.now() - age;
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(
			getCacheFilePath(cacheDir),
			JSON.stringify({ timestamp: cachedAt, url: cacheUrl, registry: entry, entryCount: 1 }),
		);
	}

	beforeEach(() => {
		vi.resetAllMocks();
		cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-registry-"));
		vi.mocked(proxyFetch).mockRejectedValue(new Error("offline"));
	});

	afterEach(() => {
		fs.rmSync(cacheDir, { recursive: true, force: true });
	});

	it("returns an expired cache when the fetch fails and allowStale is set", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const registry = await fetchRegistry({ cacheDir, registryUrl: url, allowStale: true });
		expect(Object.keys(registry)).toEqual(["owner/name"]);
	});

	it("calls onStale with the cache time and the reason", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const onStale = vi.fn();
		await fetchRegistry({ cacheDir, registryUrl: url, allowStale: true, onStale });
		expect(onStale).toHaveBeenCalledTimes(1);
		const info = onStale.mock.calls[0][0] as { cachedAt: Date; reason: string };
		expect(info.cachedAt.getTime()).toBe(cachedAt);
		expect(info.reason).toContain("offline");
	});

	it("throws when there is no cache entry", async () => {
		await expect(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true })).rejects.toThrow();
	});

	it("rejects instead of returning the cache when the signal aborts during the fetch", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const controller = new AbortController();
		vi.mocked(proxyFetch).mockImplementation(async () => {
			controller.abort();
			throw new Error("offline");
		});
		await expect(
			fetchRegistry({ cacheDir, registryUrl: url, allowStale: true, signal: controller.signal }),
		).rejects.toThrow();
	});

	it("throws without allowStale", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		await expect(fetchRegistry({ cacheDir, registryUrl: url })).rejects.toThrow();
	});

	it("ignores a cache written for another URL", async () => {
		writeCache("https://other.test/extensions.json", 48 * 60 * 60 * 1000);
		await expect(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true })).rejects.toThrow();
	});
});
