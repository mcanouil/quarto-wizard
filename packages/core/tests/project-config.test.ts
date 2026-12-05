import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
	DEFAULT_UPDATE_POLICY,
	ExtensionError,
	PROJECT_CONFIG_FILENAME,
	discoverProjectDirs,
	findProjectConfig,
	findProjectRoot,
	loadProjectConfig,
} from "../src/index.js";

describe("project configuration", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-config-test-")));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function write(relativePath: string, content = ""): string {
		const target = path.join(tempDir, relativePath);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
		return target;
	}

	function writeConfig(content: string, relativeDir = "."): string {
		return write(path.join(relativeDir, PROJECT_CONFIG_FILENAME), content);
	}

	it("returns defaults when there is no file", () => {
		const config = loadProjectConfig(tempDir);

		expect(config).toEqual({
			path: null,
			update: DEFAULT_UPDATE_POLICY,
			directories: [],
			warnings: [],
			policyInvalid: false,
		});
	});

	it("finds the file in a parent directory", () => {
		const file = writeConfig("update:\n  strategy: patch\n");
		const nested = path.join(tempDir, "a", "b");
		fs.mkdirSync(nested, { recursive: true });

		expect(findProjectConfig(nested)).toBe(file);
		expect(loadProjectConfig(nested).update.strategy).toBe("patch");
	});

	it("findProjectRoot stops at the nearest _quarto.yml", () => {
		write("_quarto.yml");
		write("site/_quarto.yaml");
		const nested = path.join(tempDir, "site", "posts");
		fs.mkdirSync(nested, { recursive: true });
		const outside = path.join(tempDir, "other");
		fs.mkdirSync(outside);

		expect(findProjectRoot(nested)).toBe(path.join(tempDir, "site"));
		expect(findProjectRoot(outside)).toBe(tempDir);
	});

	it("findProjectRoot returns the start folder when no ancestor is a project", () => {
		const start = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "no-project-")));
		try {
			expect(findProjectRoot(start)).toBe(start);
		} finally {
			fs.rmSync(start, { recursive: true, force: true });
		}
	});

	it("reads every key of the spec example", () => {
		const file = writeConfig(
			[
				"update:",
				"  strategy: minor",
				"  include: [mcanouil/quarto-iconify]",
				"  exclude: [quarto-ext/fontawesome]",
				'  directories: [".", "examples"]',
				"",
			].join("\n"),
		);

		expect(loadProjectConfig(tempDir)).toEqual({
			path: file,
			update: { strategy: "minor", include: ["mcanouil/quarto-iconify"], exclude: ["quarto-ext/fontawesome"] },
			directories: [tempDir, path.join(tempDir, "examples")],
			warnings: [],
			policyInvalid: false,
		});
	});

	it("treats an empty file as defaults", () => {
		const file = writeConfig("");

		expect(loadProjectConfig(tempDir)).toEqual({
			path: file,
			update: DEFAULT_UPDATE_POLICY,
			directories: [],
			warnings: [],
			policyInvalid: false,
		});
	});

	it("treats a file with comments only as defaults", () => {
		writeConfig("# update:\n#   strategy: patch\n");

		expect(loadProjectConfig(tempDir).update).toEqual(DEFAULT_UPDATE_POLICY);
	});

	it("throws on a file with more than one YAML document", () => {
		const file = writeConfig("update:\n  strategy: patch\n---\nupdate:\n  strategy: all\n");

		expect(() => loadProjectConfig(tempDir)).toThrow(`Cannot read ${file}: the file holds more than one YAML document`);
	});

	it("marks the policy invalid for a strategy, include or exclude that cannot be used", () => {
		for (const text of [
			"update:\n  strategy: Patch\n",
			"update:\n  exclude: quarto-ext/fontawesome\n",
			"update:\n  include: [1]\n",
			"update: patch\n",
		]) {
			writeConfig(text);
			expect(loadProjectConfig(tempDir).policyInvalid, text).toBe(true);
		}
	});

	it("keeps the policy valid when only other keys are ignored", () => {
		writeConfig("registry: https://example.org/r.json\nupdate:\n  strategy: patch\n");
		const config = loadProjectConfig(tempDir);
		expect(config.policyInvalid).toBe(false);
		expect(config.warnings).not.toHaveLength(0);
	});

	it("throws on invalid YAML with the file path in the message", () => {
		const file = writeConfig("update: [unclosed\n");

		expect(() => loadProjectConfig(tempDir)).toThrow(ExtensionError);
		expect(() => loadProjectConfig(tempDir)).toThrow(`Cannot read ${file}:`);
	});

	it("warns and ignores a trust key", () => {
		const file = writeConfig("trust: [mcanouil]\nupdate:\n  strategy: patch\n");

		const config = loadProjectConfig(tempDir);

		expect(config.update.strategy).toBe("patch");
		expect(config.warnings).toEqual([`${file}: ignored trust: a repository cannot trust authors`]);
	});

	it("warns and ignores a registry key", () => {
		const file = writeConfig("registry: https://example.com/registry.json\n");

		const config = loadProjectConfig(tempDir);

		expect(config).not.toHaveProperty("registry");
		expect(config.warnings).toEqual([`${file}: ignored registry: a repository cannot choose the registry`]);
	});

	it("warns and ignores an unknown key, at the top and under update", () => {
		const file = writeConfig("colour: blue\nupdate:\n  trust: [x]\n  speed: fast\n");

		expect(loadProjectConfig(tempDir).warnings).toEqual([
			`${file}: ignored colour: unknown key`,
			`${file}: ignored update.trust: a repository cannot trust authors`,
			`${file}: ignored update.speed: unknown key`,
		]);
	});

	it("warns on strategy: major and keeps all", () => {
		const file = writeConfig("update:\n  strategy: major\n");

		const config = loadProjectConfig(tempDir);

		expect(config.update.strategy).toBe("all");
		expect(config.warnings).toEqual([`${file}: ignored update.strategy: "major" is not all, minor or patch`]);
	});

	it("warns on include given as a string", () => {
		const file = writeConfig('update:\n  include: "a/b"\n');

		const config = loadProjectConfig(tempDir);

		expect(config.update.include).toEqual([]);
		expect(config.warnings).toEqual([`${file}: ignored update.include: not a list of strings`]);
	});

	it("warns when update is not a mapping", () => {
		const file = writeConfig("update: minor\n");

		const config = loadProjectConfig(tempDir);

		expect(config.update).toEqual(DEFAULT_UPDATE_POLICY);
		expect(config.warnings).toEqual([`${file}: ignored update: not a mapping`]);
	});

	it("warns when the file is not a mapping", () => {
		const file = writeConfig("- a\n- b\n");

		const config = loadProjectConfig(tempDir);

		expect(config.update).toEqual(DEFAULT_UPDATE_POLICY);
		expect(config.warnings).toEqual([`${file}: ignored the file: not a mapping`]);
	});

	it("warns on a directories entry that leaves the folder of the file", () => {
		const file = writeConfig('update:\n  directories: ["docs", "../outside", "/abs", "a/../.."]\n');

		const config = loadProjectConfig(tempDir);

		expect(config.directories).toEqual([path.join(tempDir, "docs")]);
		expect(config.warnings).toEqual([
			`${file}: ignored update.directories "../outside": leaves the folder of the file`,
			`${file}: ignored update.directories "/abs": absolute path`,
			`${file}: ignored update.directories "a/../..": leaves the folder of the file`,
		]);
	});

	it("warns on a directories entry that is a link to a folder outside", () => {
		const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
		try {
			const project = path.join(tempDir, "project");
			fs.mkdirSync(path.join(project, "inner"), { recursive: true });
			fs.symlinkSync(outside, path.join(project, "escape"), "junction");
			fs.symlinkSync(path.join(project, "inner"), path.join(project, "alias"), "junction");
			const file = writeConfig(
				'update:\n  directories: ["escape", "escape/new", "alias", "missing", "inner/new"]\n',
				"project",
			);

			const config = loadProjectConfig(project);

			expect(config.directories).toEqual([
				path.join(project, "alias"),
				path.join(project, "missing"),
				path.join(project, "inner", "new"),
			]);
			expect(config.warnings).toEqual([
				`${file}: ignored update.directories "escape": leaves the folder of the file`,
				`${file}: ignored update.directories "escape/new": leaves the folder of the file`,
			]);
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("does not return a shared default object", () => {
		const config = loadProjectConfig(tempDir);
		config.update.include.push("x/y");

		expect(DEFAULT_UPDATE_POLICY.include).toEqual([]);
		expect(loadProjectConfig(tempDir).update.include).toEqual([]);
	});

	it("discoverProjectDirs with maxDepth Infinity finds a project at depth 4", () => {
		write("a/b/c/d/_quarto.yml");

		const found = discoverProjectDirs(tempDir, { maxDepth: Infinity }).map((project) => project.relativePath);

		expect(found).toEqual(["a/b/c/d"]);
	});

	it("discoverProjectDirs without maxDepth still stops at depth 2", () => {
		write("a/b/_quarto.yml");
		write("a/b/c/d/_quarto.yml");

		const found = discoverProjectDirs(tempDir).map((project) => project.relativePath);

		expect(found).toEqual(["a/b"]);
	});
});
