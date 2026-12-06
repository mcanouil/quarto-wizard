import * as assert from "assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { SchemaCache } from "@quarto-wizard/schema";
import { SnippetCache } from "@quarto-wizard/snippets";
import { QuartoExtensionTreeDataProvider } from "../../ui/extensionTreeDataProvider";
import type { TreeItemType } from "../../ui/extensionTreeItems";
import type { QuartoProjectRoot } from "../../utils/quartoProjectDiscovery";
import { ProjectVisibility } from "../../utils/projectVisibility";
import { clearProjectConfigCache, getProjectConfig } from "../../utils/projectConfig";
import { FakeMemento, makeFolder, makeRoot } from "./projectFixtures";
import { stubUpdateBoundary, type UpdateBoundaryOptions } from "./updateFixtures";

suite("Project Configuration Test Suite", () => {
	let restoreBoundary: (() => void) | undefined;
	let tempDirs: string[] = [];
	const originalShowWarningMessage = vscode.window.showWarningMessage;
	let warnings: string[] = [];

	setup(() => {
		warnings = [];
		(vscode.window as { showWarningMessage: unknown }).showWarningMessage = async (message: string) => {
			warnings.push(message);
			return undefined;
		};
	});

	teardown(() => {
		(vscode.window as { showWarningMessage: unknown }).showWarningMessage = originalShowWarningMessage;
		restoreBoundary?.();
		restoreBoundary = undefined;
		for (const dir of tempDirs) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
		clearProjectConfigCache();
		tempDirs = [];
	});

	/** Creates a project folder that holds `acme/demo` 1.0.0 from GitHub, with an optional `.quarto-wizard.yml`. */
	function projectWith(configYaml?: string, parent?: string): string {
		let dir: string;
		if (parent) {
			dir = path.join(parent, "nested");
			fs.mkdirSync(dir);
		} else {
			dir = vscode.Uri.file(fs.mkdtempSync(path.join(os.tmpdir(), "qw-policy-"))).fsPath;
			tempDirs.push(dir);
		}
		fs.writeFileSync(path.join(dir, "_quarto.yml"), "project:\n  type: default\n");
		const extensionDir = path.join(dir, "_extensions", "acme", "demo");
		fs.mkdirSync(extensionDir, { recursive: true });
		fs.writeFileSync(
			path.join(extensionDir, "_extension.yml"),
			"title: Demo\nauthor: Acme\nversion: 1.0.0\ncontributes: {}\nsource: acme/demo@v1.0.0\nsource-type: github\n",
		);
		if (configYaml !== undefined) {
			fs.writeFileSync(path.join(dir, ".quarto-wizard.yml"), configYaml);
		}
		return dir;
	}

	function rootAt(dir: string): QuartoProjectRoot {
		return makeRoot(makeFolder(path.basename(dir), dir));
	}

	async function check(
		roots: QuartoProjectRoot[],
		options: UpdateBoundaryOptions = { token: "test-token", repositories: { "acme/demo": { githubTags: ["v2.0.0"] } } },
	): Promise<QuartoExtensionTreeDataProvider> {
		restoreBoundary = stubUpdateBoundary(options);
		const provider = new QuartoExtensionTreeDataProvider(
			roots,
			new SchemaCache(),
			new SnippetCache(),
			new ProjectVisibility(new FakeMemento()),
		);
		// A reload asked while the first one runs waits for it, then reads the extensions again.
		await (
			provider as unknown as { refreshAllExtensionsDataAsync: () => Promise<void> }
		).refreshAllExtensionsDataAsync();
		const view = { message: undefined, badge: undefined } as unknown as vscode.TreeView<TreeItemType>;
		await provider.checkUpdate({} as vscode.ExtensionContext, view);
		return provider;
	}

	test("the tree view hides an update the policy skips", async () => {
		const dir = projectWith("update:\n  strategy: patch\n");

		const provider = await check([rootAt(dir)]);

		assert.deepStrictEqual(provider.getProjectCounts(dir), { extensions: 1, updates: 0 });
	});

	test("the tree view shows an update when the project has no file", async () => {
		const dir = projectWith();

		const provider = await check([rootAt(dir)]);

		assert.deepStrictEqual(provider.getProjectCounts(dir), { extensions: 1, updates: 1 });
	});

	test("a registry key in the file does not change the registry URL", async () => {
		const dir = projectWith("registry: https://evil.test/extensions.json\n");
		const requests: string[] = [];

		const provider = await check([rootAt(dir)], {
			requests,
			repositories: {
				"acme/demo": { githubStatus: 403, githubHeaders: { "x-ratelimit-remaining": "0" }, registryTag: "2.0.0" },
			},
		});

		assert.ok(
			requests.some((url) => url.startsWith("https://registry.test/")),
			requests.join(", "),
		);
		assert.ok(!requests.some((url) => url.includes("evil.test")), requests.join(", "));
		assert.deepStrictEqual(provider.getProjectCounts(dir), { extensions: 1, updates: 1 });
		assert.ok(
			getProjectConfig(dir).warnings.some((warning) => warning.includes("ignored registry")),
			getProjectConfig(dir).warnings.join(", "),
		);
	});

	test("an invalid file shows one warning and keeps defaults", async () => {
		const dir = projectWith("update: [unclosed\n");

		const provider = await check([rootAt(dir)]);
		const config = getProjectConfig(dir);

		assert.strictEqual(warnings.length, 1, warnings.join(", "));
		assert.ok(warnings[0].includes(path.join(dir, ".quarto-wizard.yml")), warnings[0]);
		assert.strictEqual(config.update.strategy, "all");
		assert.deepStrictEqual(provider.getProjectCounts(dir), { extensions: 1, updates: 1 });
	});

	test("a change to the file applies the new policy without a new check", async () => {
		const dir = projectWith("update:\n  strategy: patch\n");
		const requests: string[] = [];
		const provider = await check([rootAt(dir)], {
			token: "test-token",
			requests,
			repositories: { "acme/demo": { githubTags: ["v2.0.0"] } },
		});
		assert.strictEqual(provider.getProjectCounts(dir).updates, 0);
		const requestCount = requests.length;

		fs.writeFileSync(path.join(dir, ".quarto-wizard.yml"), "update:\n  strategy: all\n");
		clearProjectConfigCache();
		provider.reapplyUpdatePolicies();

		assert.strictEqual(provider.getProjectCounts(dir).updates, 1);
		assert.strictEqual(requests.length, requestCount);
	});

	test("a nested project uses its own file, not the workspace folder's", async () => {
		const outer = projectWith("update:\n  strategy: patch\n");
		const inner = projectWith("update:\n  strategy: all\n", outer);

		const provider = await check([rootAt(outer), rootAt(inner)]);

		assert.strictEqual(provider.getProjectCounts(outer).updates, 0);
		assert.strictEqual(provider.getProjectCounts(inner).updates, 1);
	});
});
