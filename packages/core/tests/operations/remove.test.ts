/**
 * Tests for extension removal operations.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { remove, removeMultiple } from "../../src/operations/remove.js";
import { discoverInstalledExtensions } from "../../src/filesystem/discovery.js";
import { ExtensionError } from "../../src/errors.js";

/**
 * Build an installed `acme/parent` with each of `children` embedded in it as `acme/<name>`.
 * `withSource` gives the parent a source.
 * `childDir` is the folder of the first child.
 */
function setupEmbedded(
	rootDir: string,
	{ withSource, children = ["child"] }: { withSource: boolean; children?: string[] },
): { parentDir: string; childDir: string } {
	const parentDir = path.join(rootDir, "_extensions", "acme", "parent");
	fs.mkdirSync(parentDir, { recursive: true });
	const source = withSource ? "source: acme/parent\n" : "";
	fs.writeFileSync(path.join(parentDir, "_extension.yml"), `title: parent\nversion: 1.0.0\n${source}`);
	for (const name of children) {
		const dir = path.join(parentDir, "_extensions", "acme", name);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${name}\nversion: 1.0.0\n`);
		fs.writeFileSync(path.join(dir, "filter.lua"), "-- filter");
	}
	return { parentDir, childDir: path.join(parentDir, "_extensions", "acme", children[0]) };
}

describe("remove", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-remove-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function setupExtension(owner: string, name: string): string {
		const extDir = path.join(tempDir, "_extensions", owner, name);
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), `title: ${name}\nversion: 1.0.0\n`);
		fs.writeFileSync(path.join(extDir, "filter.lua"), "-- filter");
		return extDir;
	}

	it("should remove an installed extension", async () => {
		setupExtension("quarto-ext", "fontawesome");

		const result = await remove({ owner: "quarto-ext", name: "fontawesome" }, { projectDir: tempDir });

		expect(result.success).toBe(true);
		expect(result.extension.id.owner).toBe("quarto-ext");
		expect(result.extension.id.name).toBe("fontawesome");
		expect(result.filesRemoved.length).toBeGreaterThan(0);

		const extDir = path.join(tempDir, "_extensions", "quarto-ext", "fontawesome");
		expect(fs.existsSync(extDir)).toBe(false);
	});

	it("removes an installed extension that a lookup already found", async () => {
		const extDir = setupExtension("quarto-ext", "fontawesome");
		const [found] = await discoverInstalledExtensions(tempDir);

		const result = await remove(found, { projectDir: tempDir });

		expect(result.extension).toBe(found);
		expect(fs.existsSync(extDir)).toBe(false);
		expect(fs.existsSync(path.join(tempDir, "_extensions"))).toBe(false);
	});

	it("removes an extension whose manifest cannot be parsed", async () => {
		const extDir = setupExtension("acme", "broken");
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: [\n");

		const result = await remove({ owner: "acme", name: "broken" }, { projectDir: tempDir });

		expect(result.success).toBe(true);
		expect(fs.existsSync(extDir)).toBe(false);
	});

	it("removes an extension without an owner whose manifest cannot be parsed", async () => {
		const extDir = path.join(tempDir, "_extensions", "loose");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: [\n");

		const result = await remove({ owner: null, name: "loose" }, { projectDir: tempDir });

		expect(result.success).toBe(true);
		expect(fs.existsSync(extDir)).toBe(false);
	});

	it("throws and deletes nothing for an id that resolves outside _extensions", async () => {
		setupExtension("quarto-ext", "fontawesome");
		const outside = path.join(tempDir, "foo");
		fs.mkdirSync(outside);
		fs.writeFileSync(path.join(outside, "_extension.yml"), "title: Outside\n");

		await expect(remove({ owner: "..", name: "foo" }, { projectDir: tempDir })).rejects.toThrow(
			'Invalid extension "../foo"',
		);

		expect(fs.existsSync(path.join(outside, "_extension.yml"))).toBe(true);
	});

	it("refuses an id whose name is . and keeps the owner folder", async () => {
		const ownerless = path.join(tempDir, "_extensions", "acme");
		fs.mkdirSync(ownerless, { recursive: true });
		fs.writeFileSync(path.join(ownerless, "_extension.yml"), "title: Acme\n");

		await expect(remove({ owner: "acme", name: "." }, { projectDir: tempDir })).rejects.toThrow(
			'Invalid extension "acme/."',
		);

		expect(fs.existsSync(path.join(ownerless, "_extension.yml"))).toBe(true);
	});

	it("refuses the extensions directory itself", async () => {
		const extDir = setupExtension("quarto-ext", "fontawesome");
		fs.writeFileSync(path.join(tempDir, "_extensions", "_extension.yml"), "title: Root\n");

		await expect(remove({ owner: "quarto-ext", name: ".." }, { projectDir: tempDir })).rejects.toThrow(
			'Invalid extension "quarto-ext/.."',
		);

		expect(fs.existsSync(extDir)).toBe(true);
		expect(fs.existsSync(path.join(tempDir, "_extensions", "_extension.yml"))).toBe(true);
	});

	it("refuses an extension embedded in an installed parent, by id", async () => {
		const { parentDir, childDir } = setupEmbedded(tempDir, { withSource: true });

		await expect(remove({ owner: "acme", name: "child" }, { projectDir: parentDir })).rejects.toThrow(/embedded/);
		expect(fs.existsSync(path.join(childDir, "filter.lua"))).toBe(true);
	});

	it("refuses an embedded extension that a lookup already found", async () => {
		const { parentDir, childDir } = setupEmbedded(tempDir, { withSource: true });
		const [found] = await discoverInstalledExtensions(parentDir);

		await expect(remove(found, { projectDir: parentDir })).rejects.toBeInstanceOf(ExtensionError);
		expect(fs.existsSync(path.join(childDir, "filter.lua"))).toBe(true);
	});

	it("removes an extension embedded in a parent without a source", async () => {
		const { parentDir, childDir } = setupEmbedded(tempDir, { withSource: false });

		await remove({ owner: "acme", name: "child" }, { projectDir: parentDir });
		expect(fs.existsSync(childDir)).toBe(false);
	});

	it("should clean up empty owner directory", async () => {
		setupExtension("single-owner", "only-ext");

		await remove({ owner: "single-owner", name: "only-ext" }, { projectDir: tempDir, cleanupEmpty: true });

		const ownerDir = path.join(tempDir, "_extensions", "single-owner");
		expect(fs.existsSync(ownerDir)).toBe(false);
	});

	it("should not clean up non-empty owner directory", async () => {
		setupExtension("multi-owner", "ext1");
		setupExtension("multi-owner", "ext2");

		await remove({ owner: "multi-owner", name: "ext1" }, { projectDir: tempDir, cleanupEmpty: true });

		const ownerDir = path.join(tempDir, "_extensions", "multi-owner");
		expect(fs.existsSync(ownerDir)).toBe(true);

		const ext2Dir = path.join(ownerDir, "ext2");
		expect(fs.existsSync(ext2Dir)).toBe(true);
	});

	it("should throw for non-existent extension", async () => {
		await expect(remove({ owner: "nonexistent", name: "extension" }, { projectDir: tempDir })).rejects.toThrow(
			/Extension not found/,
		);
	});

	it("should respect cleanupEmpty = false", async () => {
		setupExtension("owner", "ext");

		await remove({ owner: "owner", name: "ext" }, { projectDir: tempDir, cleanupEmpty: false });

		const ownerDir = path.join(tempDir, "_extensions", "owner");
		expect(fs.existsSync(ownerDir)).toBe(true);
	});

	it("should remove an extension without owner", async () => {
		// Setup extension directly under _extensions/name (no owner)
		const extDir = path.join(tempDir, "_extensions", "standalone-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: standalone\nversion: 1.0.0\n");
		fs.writeFileSync(path.join(extDir, "filter.lua"), "-- filter");

		const result = await remove({ owner: null, name: "standalone-ext" }, { projectDir: tempDir });

		expect(result.success).toBe(true);
		expect(result.extension.id.name).toBe("standalone-ext");
		expect(result.extension.id.owner).toBeNull();
		expect(fs.existsSync(extDir)).toBe(false);
	});

	it("should remove empty _extensions directory when last extension is removed", async () => {
		setupExtension("only-owner", "only-ext");

		const extensionsDir = path.join(tempDir, "_extensions");
		expect(fs.existsSync(extensionsDir)).toBe(true);

		await remove({ owner: "only-owner", name: "only-ext" }, { projectDir: tempDir, cleanupEmpty: true });

		expect(fs.existsSync(extensionsDir)).toBe(false);
	});

	it("should remove empty _extensions directory when last standalone extension is removed", async () => {
		// Setup extension directly under _extensions/name (no owner)
		const extDir = path.join(tempDir, "_extensions", "standalone-ext");
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), "title: standalone\nversion: 1.0.0\n");

		const extensionsDir = path.join(tempDir, "_extensions");
		expect(fs.existsSync(extensionsDir)).toBe(true);

		await remove({ owner: null, name: "standalone-ext" }, { projectDir: tempDir, cleanupEmpty: true });

		expect(fs.existsSync(extensionsDir)).toBe(false);
	});
});

describe("removeMultiple", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-remove-multi-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function setupExtension(owner: string, name: string): void {
		const extDir = path.join(tempDir, "_extensions", owner, name);
		fs.mkdirSync(extDir, { recursive: true });
		fs.writeFileSync(path.join(extDir, "_extension.yml"), `title: ${name}\nversion: 1.0.0\n`);
	}

	it("should remove multiple extensions", async () => {
		setupExtension("quarto-ext", "fontawesome");
		setupExtension("quarto-ext", "lightbox");
		setupExtension("other", "extension");

		const results = await removeMultiple(
			[
				{ owner: "quarto-ext", name: "fontawesome" },
				{ owner: "quarto-ext", name: "lightbox" },
			],
			{ projectDir: tempDir },
		);

		expect(results).toHaveLength(2);
		expect(results.every((r) => "success" in r && r.success)).toBe(true);

		expect(fs.existsSync(path.join(tempDir, "_extensions", "quarto-ext", "fontawesome"))).toBe(false);
		expect(fs.existsSync(path.join(tempDir, "_extensions", "quarto-ext", "lightbox"))).toBe(false);
		expect(fs.existsSync(path.join(tempDir, "_extensions", "other", "extension"))).toBe(true);
	});

	it("should handle partial failures", async () => {
		setupExtension("quarto-ext", "fontawesome");

		const results = await removeMultiple(
			[
				{ owner: "quarto-ext", name: "fontawesome" },
				{ owner: "nonexistent", name: "extension" },
			],
			{ projectDir: tempDir },
		);

		expect(results).toHaveLength(2);
		expect("success" in results[0] && results[0].success).toBe(true);
		expect("error" in results[1]).toBe(true);
	});

	it("reports an error for each embedded id and deletes nothing", async () => {
		const { parentDir, childDir } = setupEmbedded(tempDir, { withSource: true, children: ["child", "other"] });
		const otherDir = path.join(parentDir, "_extensions", "acme", "other");

		const results = await removeMultiple(
			[
				{ owner: "acme", name: "child" },
				{ owner: "acme", name: "other" },
			],
			{ projectDir: parentDir },
		);

		expect(results.map((r) => ("error" in r ? r.error : "removed"))).toEqual([
			expect.stringMatching(/embedded/),
			expect.stringMatching(/embedded/),
		]);
		expect(fs.existsSync(path.join(childDir, "filter.lua"))).toBe(true);
		expect(fs.existsSync(path.join(otherDir, "_extension.yml"))).toBe(true);
	});

	it("should return empty array for empty input", async () => {
		const results = await removeMultiple([], { projectDir: tempDir });
		expect(results).toHaveLength(0);
	});
});
