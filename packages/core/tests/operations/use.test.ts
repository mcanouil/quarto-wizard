/**
 * Tests for "use extension" operations.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { trackAndCommit } from "../recordFields.js";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as tar from "tar";
import { getTemplateFiles, use, type UseOptions } from "../../src/operations/use.js";
import { readSourceRecord, writeSourceRecord, type SourceRecord } from "../../src/filesystem/sourceRecord.js";
import { CancellationError, LocalEditsError } from "../../src/errors.js";
import { downloadGitHubArchive } from "../../src/github/download.js";
import { installedParent } from "../installedParent.js";
import {
	createSubdirectoryRepositoryArchive,
	SUBDIRECTORY_REPOSITORY_TAG,
} from "../fixtures/subdirectory-repository.js";

vi.mock("../../src/github/download.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/github/download.js")>()),
	downloadGitHubArchive: vi.fn(),
}));

describe("getTemplateFiles", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function createFile(relativePath: string, content = ""): void {
		const fullPath = path.join(tempDir, relativePath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	it("should list template files from repo root excluding _extensions", async () => {
		// Create a repo structure with extension in _extensions and template files at root
		createFile("_extensions/owner/my-extension/_extension.yml", "title: Test");
		createFile("_extensions/owner/my-extension/filter.lua", "-- filter");
		createFile("template.qmd", "---\ntitle: Template\n---");
		createFile("assets/style.css", "body {}");

		// Pass repo root (tempDir) directly
		const files = await getTemplateFiles(tempDir);

		expect(files).toContain("template.qmd");
		expect(files).toContain("assets/style.css");
		// _extensions should be excluded by default
		expect(files.some((f) => f.includes("_extensions"))).toBe(false);
	});

	it("should exclude _extensions directory by default", async () => {
		createFile("_extensions/owner/ext/_extension.yml", "title: Test");
		createFile("_extensions/other/ext.yml", "title: Other");
		createFile("template.qmd", "content");

		const files = await getTemplateFiles(tempDir);

		expect(files).toContain("template.qmd");
		expect(files.some((f) => f.includes("_extensions"))).toBe(false);
	});

	it("should exclude default patterns", async () => {
		createFile("_extensions/owner/ext/_extension.yml", "title: Test");
		createFile("template.qmd", "content");
		createFile(".git/config", "git config");
		createFile(".github/workflows/ci.yml", "workflow");
		createFile(".gitignore", "*.log");
		createFile("node_modules/pkg/index.js", "module");
		createFile(".vscode/settings.json", "{}");
		createFile("debug.log", "log content");
		createFile("backup.bak", "backup");

		const files = await getTemplateFiles(tempDir);

		expect(files).toContain("template.qmd");
		expect(files.some((f) => f.startsWith(".git/"))).toBe(false);
		expect(files.some((f) => f.startsWith(".github/"))).toBe(false);
		expect(files.some((f) => f.startsWith("node_modules/"))).toBe(false);
		expect(files.some((f) => f.startsWith(".vscode/"))).toBe(false);
		expect(files.some((f) => f.endsWith(".log"))).toBe(false);
		expect(files.some((f) => f.endsWith(".bak"))).toBe(false);
	});

	it("should return empty for extension-only repository", async () => {
		// Only extension files, no template files at root
		createFile("_extensions/owner/my-extension/_extension.yml", "title: Test");
		createFile("_extensions/owner/my-extension/filter.lua", "-- filter");
		createFile("_extensions/owner/my-extension/styles.css", "body {}");

		const files = await getTemplateFiles(tempDir);

		// All files are in _extensions which is excluded
		expect(files).toHaveLength(0);
	});

	it("should support custom exclude patterns", async () => {
		createFile("_extensions/owner/ext/_extension.yml", "title: Test");
		createFile("template.qmd", "content");
		createFile("README.md", "readme");
		createFile("LICENSE", "mit");

		const files = await getTemplateFiles(tempDir, ["_extensions/**", "README.md", "LICENSE"]);

		expect(files).toContain("template.qmd");
		expect(files).not.toContain("README.md");
		expect(files).not.toContain("LICENSE");
	});
});

describe("use with targetSubdir", () => {
	let sourceDir: string;
	let projectDir: string;

	beforeEach(() => {
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-project-"));
	});

	afterEach(() => {
		fs.rmSync(sourceDir, { recursive: true, force: true });
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	function createSourceFile(relativePath: string, content = ""): void {
		const fullPath = path.join(sourceDir, relativePath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	function createProjectFile(relativePath: string, content = ""): void {
		const fullPath = path.join(projectDir, relativePath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	it("should copy files to subdirectory when targetSubdir is provided", async () => {
		// Create source with extension and template files
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "---\ntitle: Template\n---");
		createSourceFile("assets/style.css", "body {}");

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				targetSubdir: "my-subdir",
				noTemplate: false,
			},
		);

		expect(result.install.success).toBe(true);
		expect(result.templateFiles).toContain("template.qmd");
		expect(result.templateFiles).toContain("assets/style.css");

		// Verify files are in subdirectory
		expect(fs.existsSync(path.join(projectDir, "my-subdir", "template.qmd"))).toBe(true);
		expect(fs.existsSync(path.join(projectDir, "my-subdir", "assets", "style.css"))).toBe(true);

		// Verify extension is at root (not in subdirectory)
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner", "my-ext", "_extension.yml"))).toBe(true);
	});

	it("should refuse a targetSubdir that leaves the project, and copy nothing", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "---\ntitle: Template\n---");
		const outside = path.join(path.dirname(projectDir), `${path.basename(projectDir)}-out`);

		for (const targetSubdir of ["../out-of-project", path.join("a", "..", "..", "out-of-project"), outside]) {
			await expect(use({ type: "local", path: sourceDir }, { projectDir, targetSubdir })).rejects.toThrow(
				/inside the project|relative subfolder/i,
			);
		}
		expect(fs.existsSync(path.join(path.dirname(projectDir), "out-of-project"))).toBe(false);
		expect(fs.existsSync(outside)).toBe(false);
	});

	it("should refuse a subfolder that selectTargetSubdir returns outside the project", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "---\ntitle: Template\n---");

		await expect(
			use(
				{ type: "local", path: sourceDir },
				{
					projectDir,
					selectFilesFirst: true,
					selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
					selectTargetSubdir: async () => "../escaped-by-callback",
				},
			),
		).rejects.toThrow(/not inside the project/i);
		expect(fs.existsSync(path.join(path.dirname(projectDir), "escaped-by-callback"))).toBe(false);
		expect(fs.existsSync(path.join(projectDir, "_extensions"))).toBe(false);
	});

	function createTemplateSource(): void {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "---\ntitle: Template\n---");
	}

	it("should refuse a project folder in an installed parent", async () => {
		createTemplateSource();
		const parentDir = installedParent(projectDir, "manifest");

		await expect(use({ type: "local", path: sourceDir }, { projectDir: parentDir })).rejects.toMatchObject({
			code: "INSIDE_INSTALLED_EXTENSION",
		});
		expect(fs.existsSync(path.join(parentDir, "template.qmd"))).toBe(false);
		expect(fs.existsSync(path.join(parentDir, "_extensions"))).toBe(false);
	});

	it("should refuse a targetSubdir in an installed extension, and copy nothing", async () => {
		createTemplateSource();
		const parentDir = installedParent(projectDir, "manifest");

		await expect(
			use({ type: "local", path: sourceDir }, { projectDir, targetSubdir: "_extensions/acme/parent" }),
		).rejects.toMatchObject({ code: "INSIDE_INSTALLED_EXTENSION" });
		expect(fs.existsSync(path.join(parentDir, "template.qmd"))).toBe(false);
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner"))).toBe(false);
	});

	it("should refuse a subfolder that selectTargetSubdir returns in an installed extension", async () => {
		createTemplateSource();
		const parentDir = installedParent(projectDir, "manifest");

		await expect(
			use(
				{ type: "local", path: sourceDir },
				{
					projectDir,
					selectFilesFirst: true,
					selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
					selectTargetSubdir: async () => "_extensions/acme/parent/examples",
				},
			),
		).rejects.toMatchObject({ code: "INSIDE_INSTALLED_EXTENSION" });
		expect(fs.existsSync(path.join(parentDir, "examples"))).toBe(false);
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner"))).toBe(false);
	});

	it("should refuse a targetSubdir in the extension it installs, before installing (two-phase)", async () => {
		createTemplateSource();

		await expect(
			use(
				{ type: "local", path: sourceDir },
				{
					projectDir,
					targetSubdir: "_extensions/owner/my-ext/examples",
					selectFilesFirst: true,
					selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
				},
			),
		).rejects.toMatchObject({ code: "INSIDE_INSTALLED_EXTENSION" });
		expect(fs.existsSync(path.join(projectDir, "_extensions"))).toBe(false);
	});

	it("should install, then refuse a targetSubdir in that extension before copying (single-phase)", async () => {
		createTemplateSource();

		await expect(
			use({ type: "local", path: sourceDir }, { projectDir, targetSubdir: "_extensions/owner/my-ext/examples" }),
		).rejects.toMatchObject({ code: "INSIDE_INSTALLED_EXTENSION" });
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner", "my-ext", "_extension.yml"))).toBe(true);
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner", "my-ext", "examples"))).toBe(false);
	});

	it("should copy into a targetSubdir in a local extension", async () => {
		createTemplateSource();
		const parentDir = installedParent(projectDir, "none");

		await use({ type: "local", path: sourceDir }, { projectDir, targetSubdir: "_extensions/acme/parent/examples" });

		expect(fs.existsSync(path.join(parentDir, "examples", "template.qmd"))).toBe(true);
	});

	it("should say that an absolute target folder must be relative", async () => {
		createSourceFile("_extension.yml", "title: Test\ncontributes:\n  shortcodes:\n    - test.lua");
		createSourceFile("test.lua", "-- test");
		await expect(
			use({ type: "local", path: sourceDir }, { projectDir, targetSubdir: path.join(projectDir, "drafts") }),
		).rejects.toThrow(/must be a relative subfolder/i);
	});

	it("should auto-create subdirectory if it does not exist", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "content");

		const subdir = "deep/nested/path";

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				targetSubdir: subdir,
			},
		);

		expect(result.install.success).toBe(true);
		expect(fs.existsSync(path.join(projectDir, subdir, "template.qmd"))).toBe(true);
	});

	it("should detect existing files in target subdirectory", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "new content");

		// Create existing file in target subdirectory
		createProjectFile("subdir/template.qmd", "existing content");

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				targetSubdir: "subdir",
				// No confirmOverwrite callback, so conflicts should be skipped
			},
		);

		expect(result.install.success).toBe(true);
		expect(result.skippedFiles).toContain("template.qmd");

		// Verify existing file was not overwritten
		const content = fs.readFileSync(path.join(projectDir, "subdir", "template.qmd"), "utf-8");
		expect(content).toBe("existing content");
	});

	it("should use project root when targetSubdir is empty", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "content");

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				targetSubdir: "", // Empty string means project root
			},
		);

		expect(result.install.success).toBe(true);
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(true);
	});

	it("should use project root when targetSubdir is not provided", async () => {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "content");

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				// No targetSubdir
			},
		);

		expect(result.install.success).toBe(true);
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(true);
	});

	function createTwoExtensionSource(): void {
		for (const name of ["first", "second"]) {
			createSourceFile(
				`_extensions/owner/${name}/_extension.yml`,
				`title: ${name}\ncontributes:\n  shortcodes:\n    - ${name}.lua`,
			);
			createSourceFile(`_extensions/owner/${name}/${name}.lua`, "-- test");
		}
		createSourceFile("template.qmd", "---\ntitle: Template\n---");
	}

	function dryRunInto(targetSubdir: string, selectExtension: UseOptions["selectExtension"]) {
		return use({ type: "local", path: sourceDir }, { projectDir, dryRun: true, targetSubdir, selectExtension });
	}

	it("should refuse a targetSubdir in a secondary extension in a dry run", async () => {
		createTwoExtensionSource();

		await expect(dryRunInto("_extensions/owner/second/examples", async (found) => found)).rejects.toMatchObject({
			code: "INSIDE_INSTALLED_EXTENSION",
		});
		expect(fs.existsSync(path.join(projectDir, "_extensions"))).toBe(false);
	});

	it("should preview a targetSubdir in an extension that the selection leaves out", async () => {
		createTwoExtensionSource();

		const result = await dryRunInto("_extensions/owner/second/examples", async (found) => [found[0]]);

		expect(result.install.extension.id).toEqual({ owner: "owner", name: "first" });
		expect(result.dryRun).toBe(true);
		expect(result.wouldCopy).toContain("template.qmd");
	});

	it("should refuse a targetSubdir in the primary extension in a dry run", async () => {
		createTwoExtensionSource();

		await expect(dryRunInto("_extensions/owner/first/examples", async (found) => found)).rejects.toMatchObject({
			code: "INSIDE_INSTALLED_EXTENSION",
		});
	});
});

describe("use honouring .quartoignore", () => {
	let sourceDir: string;
	let projectDir: string;

	beforeEach(() => {
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-ignore-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-ignore-project-"));
	});

	afterEach(() => {
		fs.rmSync(sourceDir, { recursive: true, force: true });
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	function createSourceFile(relativePath: string, content = ""): void {
		const fullPath = path.join(sourceDir, relativePath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	function createTemplateSource(): void {
		createSourceFile(
			"_extensions/owner/my-ext/_extension.yml",
			"title: Test\ncontributes:\n  shortcodes:\n    - test.lua",
		);
		createSourceFile("_extensions/owner/my-ext/test.lua", "-- test");
		createSourceFile("template.qmd", "---\ntitle: Template\n---");
		createSourceFile("scratch/notes.md", "notes");
		createSourceFile("scratch/nested/deep.md", "deep");
	}

	it("leaves .quartoignore matches unselected but still offered", async () => {
		createTemplateSource();
		createSourceFile(".quartoignore", "# working notes\nscratch\n");

		let offeredFiles: string[] = [];
		let unselectedPatterns: string[] = [];

		const result = await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				selectFiles: async (availableFiles, _existingFiles, defaultExcludePatterns) => {
					offeredFiles = availableFiles;
					unselectedPatterns = defaultExcludePatterns;
					// The UI would drop the unselected ones; copy everything to prove they are
					// still selectable rather than removed from the list.
					return { selectedFiles: availableFiles, overwriteExisting: false };
				},
			},
		);

		expect(result.install.success).toBe(true);
		// Still offered, so the user can tick them back on.
		expect(offeredFiles).toContain("scratch/notes.md");
		expect(offeredFiles).toContain("template.qmd");
		// And they start unticked.
		expect(unselectedPatterns).toContain("scratch");
		expect(unselectedPatterns).toContain("scratch/**");
		// Selecting them anyway copies them.
		expect(fs.existsSync(path.join(projectDir, "scratch", "notes.md"))).toBe(true);
	});

	it("does not add unselected patterns when there is no .quartoignore", async () => {
		createTemplateSource();

		let unselectedPatterns: string[] = [];

		await use(
			{ type: "local", path: sourceDir },
			{
				projectDir,
				selectFiles: async (availableFiles, _existingFiles, defaultExcludePatterns) => {
					unselectedPatterns = defaultExcludePatterns;
					return { selectedFiles: availableFiles, overwriteExisting: false };
				},
			},
		);

		expect(unselectedPatterns).not.toContain("scratch");
		// The built-in defaults are still there, minus the extension directory.
		expect(unselectedPatterns).toContain("README.md");
		expect(unselectedPatterns).not.toContain("_extensions/**");
	});

	it("excludes .quartoignore matches outright when there is no selection UI", async () => {
		createTemplateSource();
		createSourceFile(".quartoignore", "scratch\n");

		const result = await use({ type: "local", path: sourceDir }, { projectDir });

		expect(result.install.success).toBe(true);
		expect(result.templateFiles).toContain("template.qmd");
		expect(result.templateFiles.some((file) => file.startsWith("scratch/"))).toBe(false);
		expect(fs.existsSync(path.join(projectDir, "scratch"))).toBe(false);
	});
});

describe("use with an extension at the source root", () => {
	let sourceDir: string;
	let projectDir: string;

	beforeEach(() => {
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-flat-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-flat-project-"));
	});

	afterEach(() => {
		fs.rmSync(sourceDir, { recursive: true, force: true });
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	it("copies template files from the source root, not from its parent", async () => {
		// A repository that is itself an extension: the manifest sits at the top level
		// instead of under `_extensions/`.
		fs.writeFileSync(
			path.join(sourceDir, "_extension.yml"),
			"title: Flat\ncontributes:\n  shortcodes:\n    - flat.lua",
		);
		fs.writeFileSync(path.join(sourceDir, "flat.lua"), "-- flat");
		fs.writeFileSync(path.join(sourceDir, "template.qmd"), "---\ntitle: Template\n---");

		const result = await use({ type: "local", path: sourceDir }, { projectDir });

		expect(result.install.success).toBe(true);
		expect(result.templateFiles).toContain("template.qmd");
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(true);
	});
});

describe("use with a local directory source", () => {
	let sourceDir: string;
	let projectDir: string;

	beforeEach(() => {
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-keep-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-keep-project-"));
	});

	afterEach(() => {
		fs.rmSync(sourceDir, { recursive: true, force: true });
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	it("leaves the source directory on disk", async () => {
		const extDir = path.join(sourceDir, "_extensions", "owner", "my-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: Test\ncontributes:\n  shortcodes:\n    - test.lua");
		fs.writeFileSync(path.join(extDir, "test.lua"), "-- test");
		fs.writeFileSync(path.join(sourceDir, "template.qmd"), "---\ntitle: Template\n---");

		const result = await use({ type: "local", path: sourceDir }, { projectDir });

		expect(result.install.success).toBe(true);
		// A local source is the user's own directory: using it as a template must not consume it.
		expect(fs.existsSync(sourceDir)).toBe(true);
		expect(fs.existsSync(path.join(sourceDir, "template.qmd"))).toBe(true);
	});
});

describe("use over a locally edited extension", () => {
	let tempDir: string;
	let projectDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-local-edits-"));
		projectDir = path.join(tempDir, "project");
		fs.mkdirSync(projectDir);
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function templateSource(version: string): string {
		const root = fs.mkdtempSync(path.join(tempDir, "source-"));
		const extDir = path.join(root, "_extensions", "owner", "my-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), `title: Test\nversion: ${version}\n`);
		fs.writeFileSync(path.join(extDir, "test.lua"), `-- ${version}\n`);
		fs.writeFileSync(path.join(root, "template.qmd"), "---\ntitle: Template\n---");
		return root;
	}

	const installedLua = () => path.join(projectDir, "_extensions", "owner", "my-ext", "test.lua");

	async function installThenEdit(): Promise<void> {
		await use({ type: "local", path: templateSource("1.0.0") }, { projectDir, noTemplate: true });
		fs.writeFileSync(installedLua(), "-- edited\n");
	}

	it("refuses to replace a locally edited extension", async () => {
		await installThenEdit();

		await expect(use({ type: "local", path: templateSource("2.0.0") }, { projectDir })).rejects.toBeInstanceOf(
			LocalEditsError,
		);
		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- edited\n");
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(false);
	});

	it("replaces a locally edited extension when confirmLocalEdits accepts", async () => {
		await installThenEdit();
		const confirmLocalEdits = vi.fn(async () => true);

		await use({ type: "local", path: templateSource("2.0.0") }, { projectDir, confirmLocalEdits });

		expect(confirmLocalEdits).toHaveBeenCalledTimes(1);
		expect(confirmLocalEdits).toHaveBeenCalledWith([
			{ id: { owner: "owner", name: "my-ext" }, edits: [{ path: "test.lua", change: "modified" }] },
		]);
		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- 2.0.0\n");
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(true);
	});

	it("cancels and writes nothing when confirmLocalEdits refuses", async () => {
		await installThenEdit();

		await expect(
			use({ type: "local", path: templateSource("2.0.0") }, { projectDir, confirmLocalEdits: async () => false }),
		).rejects.toBeInstanceOf(CancellationError);
		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- edited\n");
		expect(fs.existsSync(path.join(projectDir, "template.qmd"))).toBe(false);
	});

	it("asks once when the files are selected first, and replaces on accept", async () => {
		await installThenEdit();
		const confirmLocalEdits = vi.fn(async () => true);

		await use(
			{ type: "local", path: templateSource("2.0.0") },
			{
				projectDir,
				selectFilesFirst: true,
				selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
				confirmLocalEdits,
			},
		);

		expect(confirmLocalEdits).toHaveBeenCalledTimes(1);
		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- 2.0.0\n");
	});

	it("refuses to replace a locally edited extension when the files are selected first", async () => {
		await installThenEdit();

		await expect(
			use(
				{ type: "local", path: templateSource("2.0.0") },
				{
					projectDir,
					selectFilesFirst: true,
					selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
				},
			),
		).rejects.toBeInstanceOf(LocalEditsError);
		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- edited\n");
	});

	it("writes no extension when a later selected one is locally edited and the files are selected first", async () => {
		const root = fs.mkdtempSync(path.join(tempDir, "pair-"));
		for (const name of ["first", "second"]) {
			const extDir = path.join(root, "_extensions", "owner", name);
			fs.mkdirSync(extDir, { recursive: true });
			fs.writeFileSync(path.join(extDir, "_extension.yml"), `title: ${name}\nversion: 2.0.0\n`);
			const installedDir = path.join(projectDir, "_extensions", "owner", name);
			fs.mkdirSync(installedDir, { recursive: true });
			fs.writeFileSync(path.join(installedDir, "_extension.yml"), `title: ${name}\nversion: 1.0.0\n`);
			writeSourceRecord(installedDir, { source: "./old", kind: "local-dir" });
		}
		const firstManifest = path.join(projectDir, "_extensions", "owner", "first", "_extension.yml");
		fs.writeFileSync(path.join(projectDir, "_extensions", "owner", "second", "notes.txt"), "mine\n");

		await expect(
			use(
				{ type: "local", path: root },
				{
					projectDir,
					selectFilesFirst: true,
					selectExtension: async (extensions) => extensions,
					selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
				},
			),
		).rejects.toBeInstanceOf(LocalEditsError);
		expect(fs.readFileSync(firstManifest, "utf-8")).toBe("title: first\nversion: 1.0.0\n");
	});

	it("force replaces a locally edited extension", async () => {
		await installThenEdit();

		await use({ type: "local", path: templateSource("2.0.0") }, { projectDir, force: true });

		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- 2.0.0\n");
	});

	it("force replaces a locally edited extension when the files are selected first", async () => {
		await installThenEdit();

		await use(
			{ type: "local", path: templateSource("2.0.0") },
			{
				projectDir,
				force: true,
				selectFilesFirst: true,
				selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: true }),
			},
		);

		expect(fs.readFileSync(installedLua(), "utf-8")).toBe("-- 2.0.0\n");
	});
});

describe("use with quarto-required", () => {
	let tempDir: string;
	let projectDir: string;
	let source: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-quarto-required-"));
		projectDir = path.join(tempDir, "project");
		fs.mkdirSync(projectDir);
		source = path.join(tempDir, "source");
		for (const [name, extra] of [
			["plain", ""],
			["modern", "quarto-required: '>=99.0.0'\n"],
		]) {
			const dir = path.join(source, "_extensions", "owner", name);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${name}\nversion: 1.0.0\n${extra}`);
		}
		fs.writeFileSync(path.join(source, "template.qmd"), "---\ntitle: Template\n---");
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("asks validateQuartoVersion for every extension, and a refusal writes nothing", async () => {
		const flows: Partial<UseOptions>[] = [
			{},
			{ selectFilesFirst: true, selectFiles: async (files) => ({ selectedFiles: files, overwriteExisting: false }) },
		];
		for (const flow of flows) {
			const validateQuartoVersion = vi.fn(async () => false);

			const result = await use(
				{ type: "local", path: source },
				{ projectDir, selectExtension: async (found) => found, validateQuartoVersion, ...flow },
			);

			expect(validateQuartoVersion).toHaveBeenCalledTimes(1);
			expect(validateQuartoVersion).toHaveBeenCalledWith(">=99.0.0", expect.objectContaining({ title: "modern" }));
			expect(result.cancelled).toBe(true);
			expect(fs.readdirSync(projectDir)).toEqual([]);
		}
	});

	it("installs every extension when validateQuartoVersion accepts", async () => {
		const result = await use(
			{ type: "local", path: source },
			{ projectDir, selectExtension: async (found) => found, validateQuartoVersion: async () => true },
		);

		expect(result.cancelled).toBeUndefined();
		expect(fs.readdirSync(path.join(projectDir, "_extensions", "owner")).sort()).toEqual(["modern", "plain"]);
	});
});

describe("use with a local archive source", () => {
	let sourceDir: string;
	let projectDir: string;
	let tempRoot: string;
	let heldTempEnv: Record<string, string | undefined>;

	// The extraction directory is named after the whole temp directory, and any
	// other test file extracting an archive at the same moment adds one to it.
	// Vitest runs the files of a package in parallel, so a scan of the shared
	// directory reads work that is not this test's. Each test here gets a temp
	// directory of its own instead, which `os.tmpdir()` reads from these three.
	const TEMP_VARS = ["TMPDIR", "TEMP", "TMP"] as const;

	beforeEach(() => {
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-archive-root-"));
		heldTempEnv = Object.fromEntries(TEMP_VARS.map((name) => [name, process.env[name]]));
		for (const name of TEMP_VARS) {
			process.env[name] = tempRoot;
		}
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-archive-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-archive-project-"));
	});

	afterEach(() => {
		for (const name of TEMP_VARS) {
			if (heldTempEnv[name] === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = heldTempEnv[name];
			}
		}
		fs.rmSync(tempRoot, { recursive: true, force: true });
	});

	function listExtractionDirs(): string[] {
		return fs.readdirSync(os.tmpdir()).filter((entry) => entry.startsWith("quarto-ext-"));
	}

	it("removes the temporary extraction directory", async () => {
		const contents = path.join(sourceDir, "contents");
		const extDir = path.join(contents, "_extensions", "owner", "my-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: Test\ncontributes:\n  shortcodes:\n    - test.lua");
		fs.writeFileSync(path.join(extDir, "test.lua"), "-- test");
		fs.writeFileSync(path.join(contents, "template.qmd"), "---\ntitle: Template\n---");

		// Archive the wrapper directory itself, the way a GitHub source archive is shaped.
		const archivePath = path.join(sourceDir, "source.tar.gz");
		await tar.create({ gzip: true, file: archivePath, cwd: sourceDir }, ["contents"]);

		const before = listExtractionDirs();

		const result = await use({ type: "local", path: archivePath }, { projectDir });

		expect(result.install.success).toBe(true);
		expect(result.templateFiles).toContain("template.qmd");
		expect(listExtractionDirs()).toEqual(before);
	});

	it("names an extension at the root of the archive after the folder without its version", async () => {
		const contents = path.join(sourceDir, "flat-1.2.0");
		fs.mkdirSync(contents, { recursive: true });
		fs.writeFileSync(path.join(contents, "_extension.yml"), "title: Flat\ncontributes:\n  shortcodes:\n    - flat.lua");
		fs.writeFileSync(path.join(contents, "flat.lua"), "-- flat");
		fs.writeFileSync(path.join(contents, "template.qmd"), "---\ntitle: Template\n---");
		const archivePath = path.join(sourceDir, "flat.tar.gz");
		await tar.create({ gzip: true, file: archivePath, cwd: sourceDir }, ["flat-1.2.0"]);

		const selectFiles = async (files: string[]) => ({ selectedFiles: files, overwriteExisting: true });

		const direct = await use({ type: "local", path: archivePath }, { projectDir });
		fs.rmSync(path.join(projectDir, "_extensions"), { recursive: true });
		const selectedFirst = await use(
			{ type: "local", path: archivePath },
			{ projectDir, selectFiles, selectFilesFirst: true },
		);

		expect(direct.install.success).toBe(true);
		expect(selectedFirst.install.success).toBe(true);
		expect(fs.readdirSync(path.join(projectDir, "_extensions"))).toEqual([".gitattributes", "flat"]);
	});

	it("removes the temporary extraction directory when quarto-required is refused", async () => {
		const contents = path.join(sourceDir, "contents");
		const extDir = path.join(contents, "_extensions", "owner", "my-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: Test\nquarto-required: '>=99.0.0'\n");
		fs.writeFileSync(path.join(contents, "template.qmd"), "---\ntitle: Template\n---");
		const archivePath = path.join(sourceDir, "source.tar.gz");
		await tar.create({ gzip: true, file: archivePath, cwd: sourceDir }, ["contents"]);
		const before = listExtractionDirs();

		const result = await use(
			{ type: "local", path: archivePath },
			{ projectDir, validateQuartoVersion: async () => false },
		);

		expect(result.cancelled).toBe(true);
		expect(listExtractionDirs()).toEqual(before);
	});
});

describe("use from a repository subdirectory", () => {
	let tempDir: string;
	let projectDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-subdir-"));
		projectDir = path.join(tempDir, "project");
		fs.mkdirSync(projectDir);
		vi.mocked(downloadGitHubArchive).mockImplementation(async () => ({
			archivePath: await createSubdirectoryRepositoryArchive(tempDir),
			tagName: SUBDIRECTORY_REPOSITORY_TAG,
			format: "tarball",
		}));
	});

	afterEach(() => {
		vi.mocked(downloadGitHubArchive).mockReset();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("use template takes the template from the subdirectory", async () => {
		const result = await use("owner/repo/b", { projectDir });

		expect(result.install.success).toBe(true);
		expect(result.templateFiles).toEqual(["template.qmd"]);
		expect(fs.readFileSync(path.join(projectDir, "template.qmd"), "utf-8")).toBe("b template\n");
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner", "y", "_extension.yml"))).toBe(true);
	});

	it("offers only the subdirectory files when the files are selected first", async () => {
		let offered: string[] = [];
		const result = await use("owner/repo/b", {
			projectDir,
			selectFilesFirst: true,
			selectFiles: async (availableFiles) => {
				offered = availableFiles;
				return { selectedFiles: availableFiles, overwriteExisting: false };
			},
		});

		expect(result.install.success).toBe(true);
		expect(offered).toEqual(["template.qmd"]);
		expect(fs.readFileSync(path.join(projectDir, "template.qmd"), "utf-8")).toBe("b template\n");
		expect(fs.existsSync(path.join(projectDir, "_extensions", "owner", "y", "_extension.yml"))).toBe(true);
	});

	function recordIn(owner: string, name: string): SourceRecord {
		const dir = path.join(projectDir, "_extensions", owner, name);
		const result = readSourceRecord(dir);
		if (result.status !== "ok") {
			throw new Error(`No readable install record in ${dir}: ${result.status}`);
		}
		return result.record;
	}

	it("use template writes a record for each extension", async () => {
		const result = await use("owner/repo", {
			projectDir,
			selectExtension: async (extensions) => extensions,
		});

		expect(result.install.success).toBe(true);
		for (const name of ["c", "x", "y"]) {
			const record = recordIn("owner", name);
			expect(record.source).toBe("owner/repo");
			expect(record.kind).toBe("github");
			expect(record).not.toHaveProperty("ref");
		}
	});

	it("use template in branch mode records the branch mode for each extension", async () => {
		const sha = "fed9876543210fedcba9876543210fedcba98765";
		vi.mocked(downloadGitHubArchive).mockImplementation(async () => ({
			archivePath: await createSubdirectoryRepositoryArchive(tempDir),
			tagName: "fed9876",
			commitSha: sha,
			fromTag: false,
			format: "tarball",
		}));

		const result = await use("owner/repo", {
			projectDir,
			track: "branch",
			selectExtension: async (extensions) => extensions,
		});

		expect(result.install.success).toBe(true);
		expect(downloadGitHubArchive).toHaveBeenCalledWith(
			"owner",
			"repo",
			{ type: "latest" },
			expect.objectContaining({ track: "branch" }),
		);
		for (const name of ["c", "x", "y"]) {
			expect(recordIn("owner", name)).toMatchObject({
				source: "owner/repo",
				track: "branch",
				commit: sha,
			});
		}
	});

	it("use template in branch mode records the branch mode when the files are selected first", async () => {
		const sha = "fed9876543210fedcba9876543210fedcba98765";
		vi.mocked(downloadGitHubArchive).mockImplementation(async () => ({
			archivePath: await createSubdirectoryRepositoryArchive(tempDir),
			tagName: "fed9876",
			commitSha: sha,
			fromTag: false,
			format: "tarball",
		}));

		await use("owner/repo/b", {
			projectDir,
			track: "branch",
			selectFilesFirst: true,
			selectFiles: async () => ({ selectedFiles: [], overwriteExisting: false }),
		});

		expect(trackAndCommit(recordIn("owner", "y"))).toEqual({ track: "branch", commit: sha });
	});

	it("use template writes a record for each extension when the files are selected first", async () => {
		const sha = "fed9876543210fedcba9876543210fedcba98765";
		vi.mocked(downloadGitHubArchive).mockImplementation(async () => ({
			archivePath: await createSubdirectoryRepositoryArchive(tempDir),
			tagName: "fed9876",
			commitSha: sha,
			format: "tarball",
		}));

		const result = await use("owner/repo", {
			projectDir,
			sourceType: "registry",
			selectFilesFirst: true,
			selectFiles: async () => ({ selectedFiles: [], overwriteExisting: false }),
			selectExtension: async (extensions) => extensions,
		});

		expect(result.install.success).toBe(true);
		for (const name of ["c", "x", "y"]) {
			expect(recordIn("owner", name)).toMatchObject({
				source: "owner/repo",
				kind: "github",
				commit: sha,
				quartoWizard: { sourceType: "registry" },
			});
		}
		expect(result.install.extension.recordStatus).toBe("ok");
	});
});

describe("use cancellation", () => {
	let sourceDir: string;
	let projectDir: string;

	beforeEach(() => {
		sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-cancel-source-"));
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-cancel-project-"));
		const extDir = path.join(sourceDir, "_extensions", "owner", "my-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: Test\ncontributes:\n  shortcodes:\n    - test.lua");
		fs.writeFileSync(path.join(extDir, "test.lua"), "-- test");
		fs.writeFileSync(path.join(sourceDir, "a.qmd"), "a");
		fs.writeFileSync(path.join(sourceDir, "b.qmd"), "b");
	});

	afterEach(() => {
		fs.rmSync(sourceDir, { recursive: true, force: true });
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	it("rejects with a cancellation error when the signal is already aborted and writes nothing", async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(
			use({ type: "local", path: sourceDir }, { projectDir, signal: controller.signal }),
		).rejects.toBeInstanceOf(CancellationError);
		expect(fs.readdirSync(projectDir)).toEqual([]);
	});

	it("stops between files when the signal aborts", async () => {
		const controller = new AbortController();

		await expect(
			use(
				{ type: "local", path: sourceDir },
				{
					projectDir,
					signal: controller.signal,
					onProgress: ({ file }) => {
						if (file) {
							controller.abort();
						}
					},
				},
			),
		).rejects.toBeInstanceOf(CancellationError);

		const copied = ["a.qmd", "b.qmd"].filter((file) => fs.existsSync(path.join(projectDir, file)));
		expect(copied).toHaveLength(1);
	});

	it("stops the two-phase flow after file selection and writes nothing", async () => {
		const controller = new AbortController();

		await expect(
			use(
				{ type: "local", path: sourceDir },
				{
					projectDir,
					signal: controller.signal,
					selectFilesFirst: true,
					selectFiles: async (files) => {
						controller.abort();
						return { selectedFiles: files, overwriteExisting: false };
					},
				},
			),
		).rejects.toBeInstanceOf(CancellationError);

		expect(fs.readdirSync(projectDir)).toEqual([]);
	});
});
