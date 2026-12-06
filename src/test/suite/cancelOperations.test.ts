import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { useQuartoBrand, useQuartoExtension } from "../../utils/coreOperations";
import { Stubs } from "./stubs";

const ARCHIVE_URL = "https://example.com/archive.zip";

suite("Cancel a template or brand download", () => {
	const stubs = new Stubs();
	let projectDir: string;
	let tokenSource: vscode.CancellationTokenSource;
	let downloadAborted: boolean;

	setup(() => {
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-cancel-"));
		tokenSource = new vscode.CancellationTokenSource();
		downloadAborted = false;
		stubs.replace(vscode.window, "showWarningMessage", async () => undefined);
		stubs.replace(vscode.window, "showInformationMessage", async () => undefined);
		stubs.replace(vscode.window, "showErrorMessage", async () => undefined);
		// The user cancels while the archive downloads. A download that ignores the cancel
		// gets a 404, so the operation ends either way.
		stubs.replace(globalThis, "fetch", (async (_input: unknown, init?: RequestInit) => {
			tokenSource.cancel();
			await new Promise((resolve) => setTimeout(resolve, 200));
			if (init?.signal?.aborted) {
				downloadAborted = true;
				throw new DOMException("The operation was aborted.", "AbortError");
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof globalThis.fetch);
	});

	teardown(() => {
		stubs.restore();
		tokenSource.dispose();
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	test("Use Template stops the download and reports a cancel", async () => {
		const status = await useQuartoExtension(ARCHIVE_URL, projectDir, { cancellationToken: tokenSource.token });

		assert.strictEqual(downloadAborted, true);
		assert.deepStrictEqual(status, { status: "cancelled" });
	});

	test("Use Brand stops the download", async () => {
		const result = await useQuartoBrand(ARCHIVE_URL, projectDir, { cancellationToken: tokenSource.token });

		assert.strictEqual(downloadAborted, true);
		assert.strictEqual(result, null);
	});

	test("Use Brand with a token that is already cancelled downloads nothing", async () => {
		let requests = 0;
		stubs.replace(globalThis, "fetch", (async () => {
			requests++;
			return new Response("Not Found", { status: 404 });
		}) as typeof globalThis.fetch);
		tokenSource.cancel();

		const result = await useQuartoBrand(ARCHIVE_URL, projectDir, { cancellationToken: tokenSource.token });

		assert.strictEqual(result, null);
		assert.strictEqual(requests, 0);
	});
});
