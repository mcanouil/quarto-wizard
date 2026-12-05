import * as assert from "assert";
import * as vscode from "vscode";
import type { ExtensionId, UseResult } from "@quarto-wizard/core";
import type { InstallStatus, UseStatus } from "../../utils/coreOperations";
import { notifyInstallStatus, succeeded, untrackedNote } from "../../utils/installStatus";

const DEMO: ExtensionId = { owner: "acme", name: "demo" };
const OTHER: ExtensionId = { owner: "acme", name: "other" };
const MESSAGES = { success: "Done.", failure: "Failed." };

function installed(overrides: Partial<Extract<InstallStatus, { status: "installed" }>> = {}): InstallStatus {
	return {
		status: "installed",
		id: DEMO,
		version: "1.0.0",
		replacedUntracked: false,
		additionalInstalled: [],
		additionalFailed: [],
		...overrides,
	};
}

function unchanged(overrides: Partial<Extract<InstallStatus, { status: "unchanged" }>> = {}): InstallStatus {
	return {
		status: "unchanged",
		id: DEMO,
		version: "1.0.0",
		additionalInstalled: [],
		additionalFailed: [],
		...overrides,
	};
}

suite("Install Status Test Suite", () => {
	let originalShowInformationMessage: typeof vscode.window.showInformationMessage;
	let originalShowErrorMessage: typeof vscode.window.showErrorMessage;
	let infos: string[];
	let errors: string[];

	setup(() => {
		originalShowInformationMessage = vscode.window.showInformationMessage;
		originalShowErrorMessage = vscode.window.showErrorMessage;
		infos = [];
		errors = [];
		vscode.window.showInformationMessage = (async (message: string) => {
			infos.push(message);
			return undefined;
		}) as unknown as typeof vscode.window.showInformationMessage;
		vscode.window.showErrorMessage = (async (message: string) => {
			errors.push(message);
			return undefined;
		}) as unknown as typeof vscode.window.showErrorMessage;
	});

	teardown(() => {
		vscode.window.showInformationMessage = originalShowInformationMessage;
		vscode.window.showErrorMessage = originalShowErrorMessage;
	});

	suite("notifyInstallStatus", () => {
		test("shows the success message for an install", () => {
			notifyInstallStatus(installed(), MESSAGES);

			assert.deepStrictEqual(infos, ["Done."]);
			assert.deepStrictEqual(errors, []);
		});

		test("adds the untracked note when the install replaced a copy without a record", () => {
			notifyInstallStatus(installed({ replacedUntracked: true }), MESSAGES);

			assert.deepStrictEqual(infos, [
				"Done.",
				"acme/demo had no install record, so Quarto Wizard could not check it for local changes.",
			]);
		});

		test("shows only the version line for an unchanged install", () => {
			notifyInstallStatus(unchanged(), MESSAGES);

			assert.deepStrictEqual(infos, ["acme/demo is already at version 1.0.0."]);
		});

		test("adds the success message when an unchanged install also installed others", () => {
			notifyInstallStatus(unchanged({ additionalInstalled: [OTHER] }), MESSAGES);

			assert.deepStrictEqual(infos, ["acme/demo is already at version 1.0.0.", "Done."]);
		});

		test("shows the failure message as an error", () => {
			notifyInstallStatus({ status: "failed" }, MESSAGES);

			assert.deepStrictEqual(errors, ["Failed."]);
			assert.deepStrictEqual(infos, []);
		});

		test("stays quiet for a cancel, local edits, and an install with no success message", () => {
			notifyInstallStatus({ status: "cancelled" }, MESSAGES);
			notifyInstallStatus({ status: "local-edits", id: DEMO, edits: [] }, MESSAGES);
			notifyInstallStatus(installed(), { failure: "Failed." });

			assert.deepStrictEqual(infos, []);
			assert.deepStrictEqual(errors, []);
		});

		test("shows the success message for a template use", () => {
			const used: UseStatus = { status: "used", result: {} as UseResult };

			notifyInstallStatus(used, MESSAGES);

			assert.deepStrictEqual(infos, ["Done."]);
		});
	});

	suite("succeeded", () => {
		test("is true for an install, an unchanged install and a template use", () => {
			assert.strictEqual(succeeded(installed()), true);
			assert.strictEqual(succeeded(unchanged()), true);
			assert.strictEqual(succeeded({ status: "used", result: {} as UseResult }), true);
		});

		test("is false for local edits, a cancel and a failure", () => {
			assert.strictEqual(succeeded({ status: "local-edits", id: DEMO, edits: [] }), false);
			assert.strictEqual(succeeded({ status: "cancelled" }), false);
			assert.strictEqual(succeeded({ status: "failed" }), false);
		});
	});

	suite("untrackedNote", () => {
		test("names one extension", () => {
			assert.strictEqual(
				untrackedNote([{ owner: "acme", name: "a" }]),
				"1 extension had no install record, so Quarto Wizard could not check it for local changes: acme/a.",
			);
		});

		test("names several extensions", () => {
			assert.strictEqual(
				untrackedNote([
					{ owner: "acme", name: "a" },
					{ owner: "acme", name: "b" },
				]),
				"2 extensions had no install record, so Quarto Wizard could not check them for local changes: acme/a, acme/b.",
			);
		});
	});
});
