import * as assert from "assert";
import * as vscode from "vscode";
import { createFileSelectionCallback } from "../../ui/fileSelectionPicker";
import { Stubs } from "./stubs";

type PickItem = vscode.QuickPickItem & { path: string; isDirectory: boolean };

interface FakePicker {
	title?: string;
	placeholder?: string;
	prompt?: string;
	canSelectMany?: boolean;
	items: PickItem[];
	selectedItems: PickItem[];
	buttons: vscode.QuickInputButton[];
	onDidTriggerButton: (listener: (button: vscode.QuickInputButton) => void) => void;
	onDidChangeSelection: () => void;
	onDidAccept: () => void;
	onDidHide: (listener: () => void) => void;
	show: () => void;
	dispose: () => void;
	triggerButton: (button: vscode.QuickInputButton) => void;
	hide: () => void;
}

suite("File Selection Picker Test Suite", () => {
	const stubs = new Stubs();
	const files = ["_quarto.yml", "docs/index.qmd", "docs/img/logo.png"];
	let picker: FakePicker;
	let result: Promise<unknown>;

	setup(() => {
		let buttonListener: (button: vscode.QuickInputButton) => void = () => undefined;
		let hideListener: () => void = () => undefined;
		picker = {
			items: [],
			selectedItems: [],
			buttons: [],
			onDidTriggerButton: (listener) => {
				buttonListener = listener;
			},
			onDidChangeSelection: () => undefined,
			onDidAccept: () => undefined,
			onDidHide: (listener) => {
				hideListener = listener;
			},
			show: () => undefined,
			dispose: () => undefined,
			triggerButton: (button) => buttonListener(button),
			hide: () => hideListener(),
		};
		stubs.replace(vscode.window, "createQuickPick", () => picker);
		result = createFileSelectionCallback()(files, [], []);
	});

	teardown(async () => {
		picker.hide();
		await result;
		stubs.restore();
	});

	test("puts the key hints in the prompt", () => {
		assert.ok(!picker.placeholder?.includes("Space to toggle"));
		assert.ok(picker.prompt?.includes("Space to toggle"));
	});

	test("shows file and folder icons", () => {
		const expanded = picker.buttons.find((button) => button.toggle !== undefined);
		assert.ok(expanded);
		picker.triggerButton({ ...expanded, toggle: { checked: true } });
		assert.ok(picker.items.length > 0);
		for (const item of picker.items) {
			assert.ok(item.resourceUri, `${item.path} has no resourceUri`);
			assert.strictEqual(item.resourceUri.path, `/${item.path}`);
			assert.ok(!/\$\((file|folder)\)/.test(item.label), `${item.label} keeps a codicon`);
		}
		const folder = picker.items.find((item) => item.isDirectory);
		assert.strictEqual(folder?.iconPath, vscode.ThemeIcon.Folder);
		const file = picker.items.find((item) => !item.isDirectory);
		assert.strictEqual(file?.iconPath, vscode.ThemeIcon.File);
	});

	test("expands and collapses with one toggle", () => {
		const toggles = picker.buttons.filter((button) => button.toggle !== undefined);
		assert.strictEqual(toggles.length, 1);
		assert.strictEqual(toggles[0].toggle?.checked, false);
		const collapsedCount = picker.items.length;

		picker.triggerButton({ ...toggles[0], toggle: { checked: true } });
		assert.ok(picker.items.length > collapsedCount);

		picker.triggerButton({ ...toggles[0], toggle: { checked: false } });
		assert.strictEqual(picker.items.length, collapsedCount);

		const inline = picker.buttons.filter((button) => button.toggle === undefined);
		assert.ok(inline.length >= 2);
		for (const button of inline) {
			assert.strictEqual(button.location, vscode.QuickInputButtonLocation.Inline);
		}
	});
});
