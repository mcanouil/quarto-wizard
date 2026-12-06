import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
	discoverInstalledExtensions,
	discoverInstalledExtensionsSync,
	findInstalledExtension,
	getExtensionInstallPath,
	getExtensionsDir,
	hasExtensionsDir,
} from "../src/filesystem/discovery.js";
import { ExtensionError } from "../src/errors.js";

describe("discovery.ts", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "discovery-test-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function createExtension(owner: string | null, name: string, manifest: string): string {
		const extensionsDir = path.join(tempDir, "_extensions");
		let extPath: string;

		if (owner) {
			extPath = path.join(extensionsDir, owner, name);
		} else {
			extPath = path.join(extensionsDir, name);
		}

		fs.mkdirSync(extPath, { recursive: true });
		fs.writeFileSync(path.join(extPath, "_extension.yml"), manifest);

		return extPath;
	}

	describe("getExtensionsDir", () => {
		it("returns path to _extensions directory", () => {
			const result = getExtensionsDir(tempDir);
			expect(result).toBe(path.join(tempDir, "_extensions"));
		});
	});

	describe("getExtensionInstallPath", () => {
		it("joins the owner and the name under _extensions", () => {
			expect(getExtensionInstallPath(tempDir, { owner: "acme", name: "demo" })).toBe(
				path.join(tempDir, "_extensions", "acme", "demo"),
			);
			expect(getExtensionInstallPath(tempDir, { owner: null, name: "demo" })).toBe(
				path.join(tempDir, "_extensions", "demo"),
			);
		});

		it("throws for a segment that starts with a dot, which discovery does not list", () => {
			expect(() => getExtensionInstallPath(tempDir, { owner: null, name: ".demo" })).toThrow(/start with a dot/);
			expect(() => getExtensionInstallPath(tempDir, { owner: ".acme", name: "demo" })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: "acme", name: ".demo" })).toThrow(ExtensionError);
		});

		it("throws for a segment that does not name one folder", () => {
			expect(() => getExtensionInstallPath(tempDir, { owner: null, name: ".." })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: null, name: "." })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: "..", name: "x" })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: "acme", name: "." })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: ".", name: "demo" })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: "a/..", name: "demo" })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: "acme", name: "sub\\demo" })).toThrow(ExtensionError);
			expect(() => getExtensionInstallPath(tempDir, { owner: null, name: "" })).toThrow(ExtensionError);
		});
	});

	describe("hasExtensionsDir", () => {
		it("returns false when no _extensions directory", () => {
			expect(hasExtensionsDir(tempDir)).toBe(false);
		});

		it("returns true when _extensions directory exists", () => {
			fs.mkdirSync(path.join(tempDir, "_extensions"));
			expect(hasExtensionsDir(tempDir)).toBe(true);
		});

		it("returns false when _extensions is a file", () => {
			fs.writeFileSync(path.join(tempDir, "_extensions"), "not a directory");
			expect(hasExtensionsDir(tempDir)).toBe(false);
		});
	});

	describe("discoverInstalledExtensions (async)", () => {
		it("returns empty array when no _extensions directory", async () => {
			const extensions = await discoverInstalledExtensions(tempDir);
			expect(extensions).toEqual([]);
		});

		it("discovers extension with owner", async () => {
			createExtension("quarto-ext", "lightbox", "title: Lightbox\nversion: 1.0.0\n");

			const extensions = await discoverInstalledExtensions(tempDir);

			expect(extensions).toHaveLength(1);
			expect(extensions[0].id.owner).toBe("quarto-ext");
			expect(extensions[0].id.name).toBe("lightbox");
			expect(extensions[0].manifest.title).toBe("Lightbox");
		});

		it("discovers extension without owner", async () => {
			createExtension(null, "myext", "title: My Extension\nversion: 2.0.0\n");

			const extensions = await discoverInstalledExtensions(tempDir);

			expect(extensions).toHaveLength(1);
			expect(extensions[0].id.owner).toBeNull();
			expect(extensions[0].id.name).toBe("myext");
		});

		it("discovers multiple extensions", async () => {
			createExtension("owner1", "ext1", "title: Ext1\n");
			createExtension("owner2", "ext2", "title: Ext2\n");
			createExtension(null, "ext3", "title: Ext3\n");

			const extensions = await discoverInstalledExtensions(tempDir);

			expect(extensions).toHaveLength(3);
		});

		it("includes invalid extensions when includeInvalid is true", async () => {
			const extensionsDir = path.join(tempDir, "_extensions", "owner", "broken");
			fs.mkdirSync(extensionsDir, { recursive: true });
			// No manifest file

			const extensions = await discoverInstalledExtensions(tempDir, { includeInvalid: true });

			expect(extensions).toHaveLength(1);
			expect(extensions[0].id.name).toBe("broken");
		});

		it("keeps the other extensions when an ownerless manifest cannot be parsed", async () => {
			createExtension("quarto-ext", "lightbox", "title: Lightbox\nversion: 1.0.0\n");
			createExtension(null, "broken", "title: [\n");

			const byDefault = await discoverInstalledExtensions(tempDir);
			expect(byDefault.map((e) => e.id.name)).toEqual(["lightbox"]);

			const all = await discoverInstalledExtensions(tempDir, { includeInvalid: true });
			expect(all.map((e) => [e.id.owner, e.id.name, e.invalid])).toEqual([
				[null, "broken", "unparseable"],
				["quarto-ext", "lightbox", undefined],
			]);
		});

		it("marks a folder without a manifest as missing, apart from an unparseable one", async () => {
			fs.mkdirSync(path.join(tempDir, "_extensions", "owner", "empty"), { recursive: true });
			createExtension("owner", "broken", "title: [\n");

			const all = await discoverInstalledExtensions(tempDir, { includeInvalid: true });

			expect(all.map((e) => [e.id.name, e.invalid])).toEqual([
				["broken", "unparseable"],
				["empty", "missing"],
			]);
		});

		it("excludes invalid extensions by default", async () => {
			const extensionsDir = path.join(tempDir, "_extensions", "owner", "broken");
			fs.mkdirSync(extensionsDir, { recursive: true });
			// No manifest file

			const extensions = await discoverInstalledExtensions(tempDir);

			expect(extensions).toHaveLength(0);
		});

		it("skips folders whose name starts with a dot, such as a leftover install staging folder", async () => {
			createExtension("owner", "ext", "title: Test\n");
			createExtension(null, ".ext.qw-AbC123", "title: Staged\n");
			createExtension("owner", ".ext.qw-XyZ789", "title: Staged\n");
			createExtension(".hidden", "ext", "title: Hidden\n");

			const extensions = await discoverInstalledExtensions(tempDir, { includeInvalid: true });

			expect(extensions.map((ext) => ext.directory)).toEqual([path.join(tempDir, "_extensions", "owner", "ext")]);
		});

		it("skips non-directory entries", async () => {
			const extensionsDir = path.join(tempDir, "_extensions");
			fs.mkdirSync(extensionsDir);
			fs.writeFileSync(path.join(extensionsDir, "somefile.txt"), "not a directory");

			createExtension("owner", "ext", "title: Test\n");

			const extensions = await discoverInstalledExtensions(tempDir);

			expect(extensions).toHaveLength(1);
		});
	});

	describe("discoverInstalledExtensionsSync", () => {
		it("returns empty array when no _extensions directory", () => {
			const extensions = discoverInstalledExtensionsSync(tempDir);
			expect(extensions).toEqual([]);
		});

		it("discovers extension with owner", () => {
			createExtension("quarto-ext", "lightbox", "title: Lightbox\nversion: 1.0.0\n");

			const extensions = discoverInstalledExtensionsSync(tempDir);

			expect(extensions).toHaveLength(1);
			expect(extensions[0].id.owner).toBe("quarto-ext");
			expect(extensions[0].id.name).toBe("lightbox");
		});

		it("discovers extension without owner", () => {
			createExtension(null, "myext", "title: My Extension\n");

			const extensions = discoverInstalledExtensionsSync(tempDir);

			expect(extensions).toHaveLength(1);
			expect(extensions[0].id.owner).toBeNull();
			expect(extensions[0].id.name).toBe("myext");
		});

		it("includes invalid extensions when includeInvalid is true", () => {
			const extensionsDir = path.join(tempDir, "_extensions", "owner", "broken");
			fs.mkdirSync(extensionsDir, { recursive: true });

			const extensions = discoverInstalledExtensionsSync(tempDir, { includeInvalid: true });

			expect(extensions).toHaveLength(1);
		});

		it("handles errors gracefully by returning empty array", () => {
			// Create a structure that might cause errors
			const extensionsDir = path.join(tempDir, "_extensions");
			fs.mkdirSync(extensionsDir);

			// This should not throw
			const extensions = discoverInstalledExtensionsSync(tempDir);
			expect(extensions).toEqual([]);
		});
	});

	describe("findInstalledExtension (async)", () => {
		it("finds extension by id", async () => {
			createExtension("quarto-ext", "lightbox", "title: Lightbox\nversion: 1.0.0\n");

			const ext = await findInstalledExtension(tempDir, { owner: "quarto-ext", name: "lightbox" });

			expect(ext).not.toBeNull();
			expect(ext!.manifest.title).toBe("Lightbox");
		});

		it("returns null for non-existent extension", async () => {
			const ext = await findInstalledExtension(tempDir, { owner: "none", name: "none" });

			expect(ext).toBeNull();
		});

		it("finds extension without owner", async () => {
			createExtension(null, "myext", "title: My Ext\n");

			const ext = await findInstalledExtension(tempDir, { owner: null, name: "myext" });

			expect(ext).not.toBeNull();
			expect(ext!.id.owner).toBeNull();
		});

		it("prefers the ownerless extension for a bare name", async () => {
			createExtension("acme", "demo", "title: Owned\n");
			const ownerless = createExtension(null, "demo", "title: Ownerless\n");

			const ext = await findInstalledExtension(tempDir, { owner: null, name: "demo" });

			expect(ext!.directory).toBe(ownerless);
		});

		it("returns the single owned match for a bare name", async () => {
			createExtension("acme", "demo", "title: Owned\n");

			const ext = await findInstalledExtension(tempDir, { owner: null, name: "demo" });

			expect(ext!.id).toEqual({ owner: "acme", name: "demo" });
		});

		it("throws for a bare name that two owners share", async () => {
			createExtension("beta", "demo", "title: Beta\n");
			createExtension("acme", "demo", "title: Acme\n");

			const error = await findInstalledExtension(tempDir, { owner: null, name: "demo" }).catch((e: unknown) => e);

			expect(error).toBeInstanceOf(ExtensionError);
			expect((error as ExtensionError).message).toBe('Extension name "demo" is ambiguous: acme/demo, beta/demo.');
			expect((error as ExtensionError).suggestion).toBe("Use the full owner/name.");
		});

		it("ignores an ownerless directory without a manifest", async () => {
			fs.mkdirSync(path.join(tempDir, "_extensions", "demo"), { recursive: true });
			createExtension("acme", "demo", "title: Acme\n");

			const ext = await findInstalledExtension(tempDir, { owner: null, name: "demo" });

			expect(ext!.id).toEqual({ owner: "acme", name: "demo" });
		});

		it("throws for a path that leaves _extensions", async () => {
			fs.mkdirSync(path.join(tempDir, "foo"), { recursive: true });
			fs.writeFileSync(path.join(tempDir, "foo", "_extension.yml"), "title: Outside\n");

			await expect(findInstalledExtension(tempDir, { owner: "..", name: "foo" })).rejects.toThrow(ExtensionError);
		});

		it("throws for the extensions directory itself", async () => {
			fs.mkdirSync(path.join(tempDir, "_extensions"), { recursive: true });
			fs.writeFileSync(path.join(tempDir, "_extensions", "_extension.yml"), "title: Root\n");

			await expect(findInstalledExtension(tempDir, { owner: "acme", name: ".." })).rejects.toThrow(ExtensionError);
		});

		it("returns null when nothing matches a bare name", async () => {
			createExtension("acme", "other", "title: Other\n");

			const ext = await findInstalledExtension(tempDir, { owner: null, name: "demo" });

			expect(ext).toBeNull();
		});
	});

	describe("install record", () => {
		function writeRecord(extPath: string, content: string): void {
			fs.writeFileSync(path.join(extPath, ".quarto-source.yml"), content);
		}

		const GITHUB_RECORD = "version: 1\nsource: acme/demo@v1.0.0\nkind: github\nref: v1.0.0\nfiles: {}\n";

		it("discovery attaches an ok record and uses its source", async () => {
			const extPath = createExtension("acme", "demo", "title: Demo\nversion: 1.0.0\n");
			writeRecord(extPath, GITHUB_RECORD);

			const [ext] = discoverInstalledExtensionsSync(tempDir);
			const found = await findInstalledExtension(tempDir, { owner: "acme", name: "demo" });

			for (const discovered of [ext, found!]) {
				expect(discovered.recordStatus).toBe("ok");
				expect(discovered.record).toMatchObject({ source: "acme/demo@v1.0.0", kind: "github", ref: "v1.0.0" });
				expect(discovered.manifest.source).toBe("acme/demo@v1.0.0");
				expect(discovered.manifest.sourceType).toBe("github");
			}
		});

		it("the record wins over source keys in _extension.yml", () => {
			const extPath = createExtension(
				"acme",
				"demo",
				"title: Demo\nversion: 1.0.0\nsource: other/thing@v0.1.0\nsource-type: registry\n",
			);
			writeRecord(extPath, GITHUB_RECORD);

			const [ext] = discoverInstalledExtensionsSync(tempDir);

			expect(ext.manifest.source).toBe("acme/demo@v1.0.0");
			expect(ext.manifest.sourceType).toBe("github");
		});

		it("discovery falls back to _extension.yml keys without a record", () => {
			createExtension("acme", "demo", "title: Demo\nversion: 1.0.0\nsource: acme/demo@v1.0.0\nsource-type: registry\n");

			const [ext] = discoverInstalledExtensionsSync(tempDir);

			expect(ext.recordStatus).toBe("absent");
			expect(ext.record).toBeNull();
			expect(ext.manifest.source).toBe("acme/demo@v1.0.0");
			expect(ext.manifest.sourceType).toBe("registry");
		});

		it("an unreadable record leaves the source empty and reports unreadable", () => {
			const extPath = createExtension(
				"acme",
				"demo",
				"title: Demo\nversion: 1.0.0\nsource: acme/demo@v1.0.0\nsource-type: github\n",
			);
			writeRecord(extPath, "version: 1\nsource: acme/demo@v1.0.0\nkind: svn\nfiles: {}\n");

			const [ext] = discoverInstalledExtensionsSync(tempDir);

			expect(ext.recordStatus).toBe("unreadable");
			expect(ext.record).toBeNull();
			expect(ext.manifest.source).toBeUndefined();
			expect(ext.manifest.sourceType).toBeUndefined();
		});

		it("a registry record reports source type registry", () => {
			const extPath = createExtension("acme", "demo", "title: Demo\nversion: 1.0.0\n");
			writeRecord(extPath, `${GITHUB_RECORD}quarto-wizard:\n  source-type: registry\n`);

			const [ext] = discoverInstalledExtensionsSync(tempDir);

			expect(ext.manifest.sourceType).toBe("registry");
		});

		it.each([
			["url", "https://example.com/demo.zip", "url"],
			["local-archive", "demo.zip", "local"],
			["local-dir", "../demo", "local"],
		])("maps the record kind %s to a source type", (kind, source, sourceType) => {
			const extPath = createExtension(null, "demo", "title: Demo\n");
			writeRecord(extPath, `version: 1\nsource: ${source}\nkind: ${kind}\nfiles: {}\n`);

			const [ext] = discoverInstalledExtensionsSync(tempDir);

			expect(ext.manifest.source).toBe(source);
			expect(ext.manifest.sourceType).toBe(sourceType);
		});
	});
});
