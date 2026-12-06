import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancellationError, NetworkError } from "../src/errors.js";
import { downloadArchive, downloadGitHubArchive } from "../src/github/download.js";
import { resolveVersion } from "../src/github/resolve.js";

vi.mock("../src/github/resolve.js", () => ({ resolveVersion: vi.fn() }));

const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
const GZIP_BYTES = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0]);

describe("downloadGitHubArchive", () => {
	const fetchMock = vi.fn<typeof fetch>();
	let downloadDir: string;

	beforeEach(() => {
		vi.resetAllMocks();
		vi.stubGlobal("fetch", fetchMock);
		downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-download-github-"));
		vi.mocked(resolveVersion).mockResolvedValue({
			tagName: "v1.2.0",
			zipballUrl: "https://api.github.com/repos/o/r/zipball/v1.2.0",
			tarballUrl: "https://api.github.com/repos/o/r/tarball/v1.2.0",
			commitSha: "a".repeat(40),
			fromTag: true,
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		fs.rmSync(downloadDir, { recursive: true, force: true });
	});

	it("downloads the zipball of the resolved version with the token", async () => {
		fetchMock.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));
		const phases: string[] = [];

		const result = await downloadGitHubArchive(
			"o",
			"r",
			{ type: "latest" },
			{
				auth: { githubToken: "gh-token", httpHeaders: [] },
				downloadDir,
				onProgress: (progress) => phases.push(progress.phase),
			},
		);

		expect(result).toMatchObject({ tagName: "v1.2.0", format: "zip", commitSha: "a".repeat(40), fromTag: true });
		expect(path.dirname(result.archivePath)).toBe(downloadDir);
		expect(result.archivePath.endsWith(".zip")).toBe(true);
		expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.github.com/repos/o/r/zipball/v1.2.0");
		expect(fetchMock.mock.calls[0]?.[1]?.headers).toHaveProperty("Authorization", "Bearer gh-token");
		expect(phases[0]).toBe("resolving");
		expect(phases).toContain("downloading");
	});

	it("downloads the tarball when asked", async () => {
		fetchMock.mockResolvedValueOnce(new Response(GZIP_BYTES, { status: 200 }));

		const result = await downloadGitHubArchive("o", "r", { type: "latest" }, { format: "tarball", downloadDir });

		expect(result.format).toBe("tarball");
		expect(result.archivePath.endsWith(".tar.gz")).toBe(true);
		expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.github.com/repos/o/r/tarball/v1.2.0");
	});

	it("throws CancellationError when the signal aborts during the download", async () => {
		const controller = new AbortController();
		fetchMock.mockImplementationOnce(async () => {
			controller.abort();
			throw new DOMException("aborted", "AbortError");
		});

		await expect(
			downloadGitHubArchive("o", "r", { type: "latest" }, { downloadDir, signal: controller.signal }),
		).rejects.toBeInstanceOf(CancellationError);
		expect(fs.readdirSync(downloadDir)).toEqual([]);
	});
});

describe("downloadArchive with the real fetch", () => {
	/** A local port with nothing listening on it. */
	async function closedPort(): Promise<number> {
		const server = net.createServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address() as net.AddressInfo;
		await new Promise<void>((resolve) => server.close(() => resolve()));
		return port;
	}

	it("reports a refused connection as a NetworkError that names the cause code", async () => {
		const port = await closedPort();

		const error = await downloadArchive(`https://127.0.0.1:${port}/ext.zip`, { timeout: 5000 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("ECONNREFUSED");
		expect((error as NetworkError).cause).toBeInstanceOf(TypeError);
	});
});

describe("downloadArchive write faults", () => {
	const fetchMock = vi.fn<typeof fetch>();

	beforeEach(() => {
		vi.resetAllMocks();
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("reports a file that cannot be written as a write error", async () => {
		fetchMock.mockResolvedValueOnce(new Response(ZIP_BYTES, { status: 200 }));
		const missingDir = path.join(os.tmpdir(), `qw-missing-${process.pid}-${Date.now()}`);

		const error = await downloadArchive("https://example.com/ext.zip", { downloadDir: missingDir }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("Write error");
		expect((error as NetworkError).suggestion).toContain("temporary folder");
		expect(fs.existsSync(missingDir)).toBe(false);
	});
});
