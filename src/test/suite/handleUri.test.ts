import * as assert from "assert";
import * as vscode from "vscode";
import { confirmUriAction, handleUri } from "../../utils/handleUri";
import * as quarto from "../../utils/coreOperations";
import * as workspace from "../../utils/workspace";
import type { InstallStatus, UseStatus } from "../../utils/coreOperations";
import { FakeMemento } from "./projectFixtures";
import { Stubs } from "./stubs";

suite("Handle URI Test Suite", () => {
	let originalShowWarningMessage: typeof vscode.window.showWarningMessage;

	let dialogResult: string | undefined;
	let dialogCalls: { message: string; options: vscode.MessageOptions; items: string[] }[];

	setup(() => {
		originalShowWarningMessage = vscode.window.showWarningMessage;

		dialogResult = undefined;
		dialogCalls = [];

		Object.defineProperty(vscode.window, "showWarningMessage", {
			value: async (message: string, options: vscode.MessageOptions, ...items: string[]) => {
				dialogCalls.push({ message, options, items });
				return dialogResult;
			},
			writable: true,
			configurable: true,
		});
	});

	teardown(() => {
		Object.defineProperty(vscode.window, "showWarningMessage", {
			value: originalShowWarningMessage,
			writable: true,
			configurable: true,
		});
	});

	suite("confirmUriAction", () => {
		test("Should return true when the user selects 'Yes'", async () => {
			dialogResult = "Yes";

			const result = await confirmUriAction("Do you confirm?", "/workspace");

			assert.strictEqual(result, true);
		});

		test("Should return false when the user dismisses the dialog with Cancel or Esc", async () => {
			dialogResult = undefined;

			const result = await confirmUriAction("Do you confirm?", "/workspace");

			assert.strictEqual(result, false);
		});

		test("Should return false for any other response", async () => {
			dialogResult = "No";

			const result = await confirmUriAction("Do you confirm?", "/workspace");

			assert.strictEqual(result, false);
		});

		test("Should show a modal dialog with a single 'Yes' item", async () => {
			dialogResult = "Yes";

			await confirmUriAction("Do you confirm?", "/workspace");

			assert.strictEqual(dialogCalls.length, 1);
			assert.strictEqual(dialogCalls[0].message, "Do you confirm?");
			assert.strictEqual(dialogCalls[0].options.modal, true);
			assert.deepStrictEqual(dialogCalls[0].items, ["Yes"]);
		});

		test("Should show the destination folder in the dialog detail", async () => {
			dialogResult = "Yes";

			await confirmUriAction("Do you confirm?", "/home/user/my-project");

			assert.strictEqual(dialogCalls[0].options.detail, "Destination: /home/user/my-project");
		});
	});

	suite("handleUri", () => {
		const stubs = new Stubs();
		const context = {
			secrets: { get: async () => undefined },
			globalState: new FakeMemento(),
		} as unknown as vscode.ExtensionContext;
		let toasts: string[];

		function stubInstall(status: InstallStatus): void {
			stubs.replace(quarto, "installQuartoExtension", async () => status);
		}

		function stubUse(status: UseStatus): void {
			stubs.replace(quarto, "useQuartoExtension", async () => status);
		}

		setup(() => {
			toasts = [];
			dialogResult = "Yes";
			const collect = async (message: string) => {
				toasts.push(message);
				return undefined;
			};
			stubs.replace(workspace, "selectWorkspaceFolder", async () => "/workspace");
			stubs.replace(vscode.window, "showErrorMessage", collect);
			stubs.replace(vscode.window, "showInformationMessage", collect);
		});

		teardown(() => {
			stubs.restore();
		});

		test("reports a failed template use", async () => {
			stubUse({ status: "failed" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/use?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, ["Failed to use template from acme/demo."]);
		});

		test("reports a failed install", async () => {
			stubInstall({ status: "failed" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/install?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, ["Failed to install extension from acme/demo."]);
		});

		for (const repo of ["../../Downloads/evil.zip", "./x", "a/b@../x", "..%2F..%2Fevil"]) {
			test(`refuses a local path as the repo: ${repo}`, async () => {
				let installed = false;
				stubs.replace(quarto, "installQuartoExtension", async () => {
					installed = true;
					return { status: "installed" } as unknown as InstallStatus;
				});

				await handleUri(vscode.Uri.parse(`vscode://mcanouil.quarto-wizard/install?repo=${repo}`), context);

				assert.strictEqual(installed, false);
				assert.deepStrictEqual(dialogCalls, []);
			});
		}

		test("shows an error for a link with an invalid repository", async () => {
			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/install?repo=../x"), context);

			assert.deepStrictEqual(toasts, ['The link names an invalid repository: "../x". Use owner/repo.']);
		});

		test("shows an error for a link without a repository", async () => {
			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/use"), context);

			assert.deepStrictEqual(toasts, ["The link names no repository. Use ?repo=owner/repo."]);
		});

		for (const action of ["install", "use"] as const) {
			test(`passes the extension context to ${action}, so a sign-in is remembered`, async () => {
				const contexts: unknown[] = [];
				const record = async (_repo: string, _folder: string, options: { context?: unknown } = {}) => {
					contexts.push(options.context);
					return { status: "cancelled" } as const;
				};
				stubs.replace(quarto, "installQuartoExtension", record);
				stubs.replace(quarto, "useQuartoExtension", record);

				await handleUri(vscode.Uri.parse(`vscode://mcanouil.quarto-wizard/${action}?repo=acme/demo`), context);

				assert.deepStrictEqual(contexts, [context]);
			});
		}

		test("stays quiet when the install is cancelled", async () => {
			stubInstall({ status: "cancelled" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/install?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, []);
		});
	});
});
