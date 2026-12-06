import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "../src/errors.js";
import { downloadArchive } from "../src/github/download.js";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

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
