import * as assert from "assert";
import * as vscode from "vscode";
import { confirmUriAction, handleUri } from "../../utils/handleUri";
import * as quarto from "../../utils/coreOperations";
import * as workspace from "../../utils/workspace";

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
		const quartoModule = quarto as {
			installQuartoExtension: typeof quarto.installQuartoExtension;
			useQuartoExtension: typeof quarto.useQuartoExtension;
		};
		const workspaceModule = workspace as { selectWorkspaceFolder: typeof workspace.selectWorkspaceFolder };
		const context = {
			secrets: { get: async () => undefined },
			globalState: { get: () => undefined },
		} as unknown as vscode.ExtensionContext;
		let originalInstall: typeof quarto.installQuartoExtension;
		let originalUse: typeof quarto.useQuartoExtension;
		let originalSelectWorkspaceFolder: typeof workspace.selectWorkspaceFolder;
		let originalShowErrorMessage: typeof vscode.window.showErrorMessage;
		let originalShowInformationMessage: typeof vscode.window.showInformationMessage;
		let toasts: string[];

		setup(() => {
			originalInstall = quarto.installQuartoExtension;
			originalUse = quarto.useQuartoExtension;
			originalSelectWorkspaceFolder = workspace.selectWorkspaceFolder;
			originalShowErrorMessage = vscode.window.showErrorMessage;
			originalShowInformationMessage = vscode.window.showInformationMessage;
			toasts = [];
			dialogResult = "Yes";
			workspaceModule.selectWorkspaceFolder = async () => "/workspace";
			vscode.window.showErrorMessage = (async (message: string) => {
				toasts.push(message);
				return undefined;
			}) as unknown as typeof vscode.window.showErrorMessage;
			vscode.window.showInformationMessage = (async (message: string) => {
				toasts.push(message);
				return undefined;
			}) as unknown as typeof vscode.window.showInformationMessage;
		});

		teardown(() => {
			quartoModule.installQuartoExtension = originalInstall;
			quartoModule.useQuartoExtension = originalUse;
			workspaceModule.selectWorkspaceFolder = originalSelectWorkspaceFolder;
			vscode.window.showErrorMessage = originalShowErrorMessage;
			vscode.window.showInformationMessage = originalShowInformationMessage;
		});

		test("reports a failed template use", async () => {
			quartoModule.useQuartoExtension = async () => ({ status: "failed" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/use?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, ["Failed to use template from acme/demo."]);
		});

		test("reports a failed install", async () => {
			quartoModule.installQuartoExtension = async () => ({ status: "failed" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/install?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, ["Failed to install extension from acme/demo."]);
		});

		test("stays quiet when the install is cancelled", async () => {
			quartoModule.installQuartoExtension = async () => ({ status: "cancelled" });

			await handleUri(vscode.Uri.parse("vscode://mcanouil.quarto-wizard/install?repo=acme/demo"), context);

			assert.deepStrictEqual(toasts, []);
		});
	});
});
