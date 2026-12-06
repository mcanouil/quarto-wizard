import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExtensionError, NetworkError, RateLimitError, SecurityError } from "../src/errors.js";
import { downloadArchive, downloadFromUrl } from "../src/github/download.js";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

/** Bytes that start like a ZIP archive. */
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

/**
 * A fetch that sends `chunks` with `intervalMs` between them, then ends, or stalls when `stall` is set.
 * Like the global fetch, the body errors with an AbortError when the request signal aborts.
 */
function slowBodyFetch(chunks: Uint8Array[], intervalMs: number, stall = false): void {
	fetchMock.mockImplementation(async (_url, init) => {
		const signal = init?.signal ?? undefined;
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
			},
			async pull(controller) {
				if (sent === chunks.length) {
					if (!stall) {
						controller.close();
					}
					return new Promise<void>(() => undefined);
				}
				await new Promise((resolve) => setTimeout(resolve, intervalMs));
				controller.enqueue(chunks[sent++]);
			},
		});
		return new Response(body, { status: 200 });
	});
}

describe("downloadArchive connection faults", () => {
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-fetch-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("reports a fetch rejection as a NetworkError that names the cause code", async () => {
		const fault = new TypeError("fetch failed", {
			cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.com"), { code: "ENOTFOUND" }),
		});
		fetchMock.mockRejectedValueOnce(fault);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("ENOTFOUND");
		expect((error as NetworkError).cause).toBe(fault);
	});

	it("reports a connection reset in the body as a NetworkError and removes the partial file", async () => {
		const reset = new TypeError("terminated", {
			cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
		});
		let sentChunk = false;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (!sentChunk) {
					sentChunk = true;
					controller.enqueue(new Uint8Array([1, 2, 3]));
					return;
				}
				controller.error(reset);
			},
		});
		fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("UND_ERR_SOCKET");
		expect((error as NetworkError).cause).toBe(reset);
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});
});

describe("downloadArchive timeout", () => {
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-timeout-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("does not time out a slow body that keeps sending data", async () => {
		slowBodyFetch(
			Array.from({ length: 6 }, () => ZIP_BYTES),
			30,
		);

		const archivePath = await downloadArchive("https://example.com/ext.zip", { downloadDir, timeout: 100 });

		expect(fs.statSync(archivePath).size).toBe(6 * ZIP_BYTES.length);
	}, 2000);

	it("times out a body that stops sending data", async () => {
		slowBodyFetch([ZIP_BYTES], 10, true);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir, timeout: 100 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("100ms");
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	}, 2000);
});

describe("downloadArchive HTTP errors", () => {
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-http-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("reports a rate limit as a RateLimitError", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("API rate limit exceeded", {
				status: 403,
				headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" },
			}),
		);

		const error = await downloadArchive("https://api.github.com/repos/o/r/zipball/v1", { downloadDir }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(RateLimitError);
		expect((error as RateLimitError).resetAt).toEqual(new Date(1900000000 * 1000));
	});

	it("reports any other 403 as a NetworkError with the status", async () => {
		fetchMock.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(RateLimitError);
		expect((error as NetworkError).statusCode).toBe(403);
	});
});

describe("downloadArchive redirects and file", () => {
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-redirect-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("follows an https redirect", async () => {
		const location = "https://codeload.github.com/o/r/legacy.zip/refs/tags/v1";
		fetchMock
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
			.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));

		const archivePath = await downloadArchive("https://api.github.com/repos/o/r/zipball/v1", { downloadDir });

		expect(fs.readFileSync(archivePath)).toEqual(Buffer.from(ZIP_BYTES));
		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
			"https://api.github.com/repos/o/r/zipball/v1",
			location,
		]);
	});

	it("refuses a redirect to http", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(null, { status: 302, headers: { location: "http://example.com/ext.zip" } }),
		);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(SecurityError);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});

	it("refuses an endless chain of redirects", async () => {
		fetchMock.mockImplementation(
			async () => new Response(null, { status: 302, headers: { location: "https://example.com/again.zip" } }),
		);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("redirect");
	});

	it.skipIf(process.platform === "win32")("writes the archive readable by its owner only", async () => {
		fetchMock.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));

		const archivePath = await downloadArchive("https://example.com/ext.zip", { downloadDir });

		expect(fs.statSync(archivePath).mode & 0o777).toBe(0o600);
	});
});

describe("downloadArchive custom headers", () => {
	const auth = { githubToken: "gh-token", httpHeaders: [{ name: "PRIVATE-TOKEN", value: "secret" }] };
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-headers-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	function sentHeaders(call: number): Record<string, string> {
		return fetchMock.mock.calls[call]?.[1]?.headers as Record<string, string>;
	}

	it("does not send custom headers with a GitHub archive download", async () => {
		fetchMock.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));

		await downloadArchive("https://api.github.com/repos/o/r/zipball/v1", { auth, downloadDir });

		expect(sentHeaders(0)).not.toHaveProperty("PRIVATE-TOKEN");
		expect(sentHeaders(0)).toHaveProperty("Authorization", "Bearer gh-token");
	});

	it("keeps the token over a custom Authorization header on GitHub", async () => {
		fetchMock.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));
		const withAuthorization = {
			githubToken: "gh-token",
			httpHeaders: [{ name: "authorization", value: "Basic other" }],
		};

		await downloadFromUrl("https://github.com/o/r/releases/download/v1/ext.zip", {
			auth: withAuthorization,
			downloadDir,
		});

		expect(sentHeaders(0)).toHaveProperty("Authorization", "Bearer gh-token");
		expect(sentHeaders(0)).not.toHaveProperty("authorization");
	});

	it("sends custom headers to the host of a URL source only", async () => {
		fetchMock
			.mockResolvedValueOnce(
				new Response(null, { status: 302, headers: { location: "https://gitlab.example.com/ext/archive.zip" } }),
			)
			.mockResolvedValueOnce(
				new Response(null, { status: 302, headers: { location: "https://cdn.example.org/archive.zip" } }),
			)
			.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));

		await downloadFromUrl("https://gitlab.example.com/ext.zip", { auth, downloadDir });

		expect(sentHeaders(0)).toHaveProperty("PRIVATE-TOKEN", "secret");
		expect(sentHeaders(1)).toHaveProperty("PRIVATE-TOKEN", "secret");
		expect(sentHeaders(2)).not.toHaveProperty("PRIVATE-TOKEN");
		expect(sentHeaders(2)).toHaveProperty("User-Agent");
	});
});

describe("downloadArchive size and content", () => {
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-content-"));
	});

	afterEach(() => {
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("names the file from its content, not from the URL", async () => {
		fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0]), { status: 200 }));

		const archivePath = await downloadFromUrl("https://example.com/download.zip", { downloadDir });

		expect(archivePath.endsWith(".tar.gz")).toBe(true);
	});

	it("names an uncompressed tar file .tar", async () => {
		const tarHeader = new Uint8Array(512);
		tarHeader.set(Buffer.from("ustar"), 257);
		fetchMock.mockResolvedValueOnce(new Response(tarHeader, { status: 200 }));

		const archivePath = await downloadFromUrl("https://example.com/ext.tar", { downloadDir });

		expect(archivePath.endsWith(".tar")).toBe(true);
	});

	it("refuses an HTML page", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("<!doctype html><html></html>", { status: 200, headers: { "content-type": "text/html" } }),
		);

		const error = await downloadFromUrl("https://example.com/releases", { downloadDir }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ExtensionError);
		expect((error as ExtensionError).message).toContain("HTML");
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});

	it("refuses a declared size above the cap before reading the body", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(ZIP_BYTES, { status: 200, headers: { "content-length": String(1024 * 1024) } }),
		);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir, maxSize: 1024 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(SecurityError);
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});

	it("stops a body that grows above the cap", async () => {
		slowBodyFetch(
			Array.from({ length: 10 }, () => new Uint8Array(256)),
			1,
		);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir, maxSize: 1024 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(SecurityError);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});
});
