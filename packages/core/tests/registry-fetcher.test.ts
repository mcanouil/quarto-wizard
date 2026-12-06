import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancellationError } from "../src/errors.js";
import { fetchRegistry } from "../src/registry/fetcher.js";
import { parseRegistry } from "../src/types/registry.js";
import { getCacheFilePath } from "../src/registry/cache.js";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

describe("fetchRegistry", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
	});

	it("sends no request when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(fetchRegistry({ cacheDir: "", signal: controller.signal })).rejects.toBeInstanceOf(CancellationError);

		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("fetchRegistry with allowStale", () => {
	const url = "https://registry.test/extensions.json";
	const entry = parseRegistry({
		"owner/name": {
			owner: "owner",
			title: "T",
			nameWithOwner: "owner/name",
			description: "D",
			url: "https://github.com/owner/name",
		},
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

	/** Run the retry delays of a failed fetch to the end, then settle like the request. */
	async function withRetries<T>(request: Promise<T>): Promise<T> {
		const settled = request.then(
			(value) => ({ ok: true as const, value }),
			(error: unknown) => ({ ok: false as const, error }),
		);
		let pending = true;
		void settled.then(() => {
			pending = false;
		});
		// The cache is read with real file system calls, which can outlast any fixed number of
		// event loop turns on a slow runner, so the limit is real time, not a step count.
		const deadline = Date.now() + 10_000;
		while (pending && Date.now() < deadline) {
			if (vi.getTimerCount() > 0) {
				await vi.advanceTimersToNextTimerAsync();
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
		if (pending) {
			throw new Error("The request did not settle within 10 seconds.");
		}
		const result = await settled;
		if (!result.ok) {
			throw result.error;
		}
		return result.value;
	}

	beforeEach(() => {
		vi.resetAllMocks();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-registry-"));
		fetchMock.mockRejectedValue(new Error("offline"));
	});

	afterEach(() => {
		vi.useRealTimers();
		fs.rmSync(cacheDir, { recursive: true, force: true });
	});

	it("returns an expired cache when the fetch fails and allowStale is set", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const registry = await withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true }));
		expect(Object.keys(registry)).toEqual(["owner/name"]);
	});

	it("returns an expired cache when the fetched registry is malformed and allowStale is set", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		fetchMock.mockResolvedValue(new Response('{"owner/bad": {"owner": "owner"}}', { status: 200 }));
		const onStale = vi.fn();
		const registry = await withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true, onStale }));
		expect(Object.keys(registry)).toEqual(["owner/name"]);
		expect(onStale.mock.calls[0][0].reason).toMatch(/owner\/bad/);
	});

	it("throws a clear error for a malformed registry without allowStale", async () => {
		fetchMock.mockResolvedValue(new Response('{"owner/bad": {"owner": "owner"}}', { status: 200 }));
		await expect(withRetries(fetchRegistry({ cacheDir, registryUrl: url }))).rejects.toThrow(/owner\/bad.*title/);
	});

	it("calls onStale with the cache time and the reason", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const onStale = vi.fn();
		await withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true, onStale }));
		expect(onStale).toHaveBeenCalledTimes(1);
		const info = onStale.mock.calls[0][0] as { cachedAt: Date; reason: string };
		expect(info.cachedAt.getTime()).toBe(cachedAt);
		expect(info.reason).toContain("offline");
	});

	it("throws when there is no cache entry", async () => {
		await expect(withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true }))).rejects.toThrow();
	});

	it("rejects instead of returning the cache when the signal aborts during the fetch", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		const controller = new AbortController();
		fetchMock.mockImplementation(async () => {
			controller.abort();
			throw new Error("offline");
		});
		await expect(
			withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true, signal: controller.signal })),
		).rejects.toThrow();
	});

	it("throws without allowStale", async () => {
		writeCache(url, 48 * 60 * 60 * 1000);
		await expect(withRetries(fetchRegistry({ cacheDir, registryUrl: url }))).rejects.toThrow(/offline/);
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it("ignores a cache written for another URL", async () => {
		writeCache("https://other.test/extensions.json", 48 * 60 * 60 * 1000);
		await expect(withRetries(fetchRegistry({ cacheDir, registryUrl: url, allowStale: true }))).rejects.toThrow();
	});
});
