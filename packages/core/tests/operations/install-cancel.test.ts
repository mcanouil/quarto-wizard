import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CancellationError } from "../../src/errors.js";
import { install } from "../../src/operations/install.js";

describe("install cancelled after the download", () => {
	let tempDir: string;
	let projectDir: string;
	let archivePath: string;

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-install-cancel-"));
		projectDir = path.join(tempDir, "project");
		fs.mkdirSync(projectDir);
		const extensionDir = path.join(tempDir, "source", "contents", "_extensions", "owner", "ext");
		fs.mkdirSync(extensionDir, { recursive: true });
		fs.writeFileSync(path.join(extensionDir, "_extension.yml"), "title: Ext\nversion: 1.0.0\n");
		archivePath = path.join(tempDir, "ext.tar.gz");
		await tar.create({ gzip: true, file: archivePath, cwd: path.join(tempDir, "source") }, ["contents"]);
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function installed(): boolean {
		return fs.existsSync(path.join(projectDir, "_extensions", "owner", "ext"));
	}

	it("does not extract once the signal aborts", async () => {
		const controller = new AbortController();
		const phases: string[] = [];

		const result = install(
			{ type: "local", path: archivePath },
			{
				projectDir,
				signal: controller.signal,
				onProgress: ({ phase }) => {
					phases.push(phase);
					if (phase === "extracting") {
						controller.abort();
					}
				},
			},
		);

		await expect(result).rejects.toBeInstanceOf(CancellationError);
		expect(phases).not.toContain("installing");
		expect(installed()).toBe(false);
	});

	it("does not replace the extension when the signal aborts before the copy", async () => {
		const controller = new AbortController();

		const result = install(
			{ type: "local", path: archivePath },
			{
				projectDir,
				signal: controller.signal,
				onProgress: ({ phase }) => {
					if (phase === "installing") {
						controller.abort();
					}
				},
			},
		);

		await expect(result).rejects.toBeInstanceOf(CancellationError);
		expect(installed()).toBe(false);
	});
});
