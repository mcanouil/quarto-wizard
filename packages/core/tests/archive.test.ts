import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as zlib from "node:zlib";
import { ZipArchive } from "archiver";
import * as tar from "tar";
import {
	detectArchiveFormat,
	extractArchive,
	readArchiveExtensions,
	resolveSubdirectoryRoot,
	findExtensionRoot,
	cleanupExtraction,
	parseArchiveCommit,
} from "../src/archive/extract.js";
import { extractZip } from "../src/archive/zip.js";
import { extractTar } from "../src/archive/tar.js";
import { ExtensionError, SecurityError } from "../src/errors.js";
import { buildZip } from "./zipWriter.js";

/**
 * Create a ZIP archive from a source directory.
 * Cross-platform alternative to execSync('zip ...').
 */
async function createZipArchive(sourceDir: string, zipPath: string, comment?: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const output = fs.createWriteStream(zipPath);
		const archive = new ZipArchive({ zlib: { level: 9 }, comment });

		output.on("close", () => resolve());
		archive.on("error", (err) => reject(err));

		archive.pipe(output);
		archive.directory(sourceDir, false);
		archive.finalize();
	});
}

/**
 * Create a TAR.GZ archive from a source directory.
 * Cross-platform alternative to execSync('tar ...').
 */
async function createTarArchive(sourceDir: string, tarPath: string): Promise<void> {
	await tar.create(
		{
			gzip: true,
			file: tarPath,
			cwd: sourceDir,
		},
		["."],
	);
}

/** Write a TAR.GZ archive from entries held in memory, whatever their paths. */
async function writeTarEntries(tarPath: string, entries: { path: string; body: string }[]): Promise<void> {
	const archive = tar.create(
		{ gzip: true },
		entries.map((entry) => new tar.WriteEntry({ path: entry.path, type: "File" }, entry.body)),
	);
	await fs.promises.writeFile(tarPath, Buffer.from(await new Response(archive).arrayBuffer()));
}

/** Byte offsets and widths of the ustar header fields this helper writes. */
const USTAR_CHECKSUM_OFFSET = 148;
const USTAR_CHECKSUM_WIDTH = 8;
const USTAR_BLOCK_SIZE = 512;

/**
 * Build a single ustar header block.
 *
 * @param name - Entry name
 * @param typeflag - ustar type flag ("0" file, "1" hard link, "2" symbolic link)
 * @param linkname - Link target, for link entries
 * @param size - Size in bytes of the data that follows the header
 */
function createUstarHeader(name: string, typeflag: string, linkname: string, size = 0): Buffer {
	const header = Buffer.alloc(USTAR_BLOCK_SIZE);
	const write = (value: string, offset: number, length: number) => {
		header.write(value.slice(0, length), offset, length, "utf8");
	};

	write(name, 0, 100);
	write("0000644\0", 100, 8); // mode
	write("0000000\0", 108, 8); // uid
	write("0000000\0", 116, 8); // gid
	write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
	write("00000000000\0", 136, 12); // mtime
	header.fill(" ", USTAR_CHECKSUM_OFFSET, USTAR_CHECKSUM_OFFSET + USTAR_CHECKSUM_WIDTH);
	write(typeflag, 156, 1);
	write(linkname, 157, 100);
	write("ustar\0", 257, 6);
	write("00", 263, 2);

	let checksum = 0;
	for (const byte of header) {
		checksum += byte;
	}
	write(`${checksum.toString(8).padStart(6, "0")}\0 `, USTAR_CHECKSUM_OFFSET, USTAR_CHECKSUM_WIDTH);

	return header;
}

/**
 * Write an uncompressed tar with a regular file, a link entry and, optionally, a second regular file after the link.
 *
 * The header is assembled by hand rather than by archiving a real link with `tar.create`:
 * node-tar's writer emits a late, unhandled stream error when it walks a hard link, which
 * made this suite fail intermittently. Building the bytes directly also makes the fixture
 * independent of what the host filesystem permits, so the tests no longer skip themselves
 * on platforms without link support.
 *
 * @param tarPath - Destination archive path
 * @param typeflag - "1" for a hard link, "2" for a symbolic link
 * @param linkName - Name of the link entry
 * @param targetName - Name of the file the link points at
 * @param trailingName - Name of a regular file written after the link entry, if any
 */
async function createTarWithLinkEntry(
	tarPath: string,
	typeflag: "1" | "2",
	linkName: string,
	targetName: string,
	trailingName?: string,
): Promise<void> {
	const blocks = [
		...createUstarFileEntry(targetName),
		createUstarHeader(linkName, typeflag, targetName),
		...(trailingName ? createUstarFileEntry(trailingName) : []),
		// Two zero blocks mark the end of the archive.
		Buffer.alloc(USTAR_BLOCK_SIZE * 2),
	];
	await fs.promises.writeFile(tarPath, Buffer.concat(blocks));
}

/**
 * Build the header and padded content blocks of a small regular file entry.
 *
 * @param name - Entry name
 */
function createUstarFileEntry(name: string): Buffer[] {
	const content = Buffer.from("link-target\n", "utf8");
	const paddedContent = Buffer.alloc(Math.ceil(content.length / USTAR_BLOCK_SIZE) * USTAR_BLOCK_SIZE);
	content.copy(paddedContent);

	return [createUstarHeader(name, "0", "", content.length), paddedContent];
}

/**
 * Write a gzipped tar that starts with a pax global header carrying a comment, as `git archive` writes it.
 *
 * @param tarPath - Destination archive path
 * @param comment - Value of the `comment` record of the global header
 */
async function createTarWithGlobalComment(tarPath: string, comment: string): Promise<void> {
	const body = `comment=${comment}\n`;
	// A pax record is "<length> <key>=<value>\n", where the length counts its own digits.
	let length = body.length + 3;
	if (`${length} ${body}`.length !== length) {
		length += 1;
	}
	const record = Buffer.from(`${length} ${body}`, "utf8");
	const paddedRecord = Buffer.alloc(Math.ceil(record.length / USTAR_BLOCK_SIZE) * USTAR_BLOCK_SIZE);
	record.copy(paddedRecord);

	const blocks = [
		createUstarHeader("pax_global_header", "g", "", record.length),
		paddedRecord,
		...createUstarFileEntry("_extension.yml"),
		Buffer.alloc(USTAR_BLOCK_SIZE * 2),
	];
	await fs.promises.writeFile(tarPath, zlib.gzipSync(Buffer.concat(blocks)));
}

describe("detectArchiveFormat", () => {
	it("detects zip format", () => {
		expect(detectArchiveFormat("file.zip")).toBe("zip");
		expect(detectArchiveFormat("FILE.ZIP")).toBe("zip");
	});

	it("detects tarball formats", () => {
		expect(detectArchiveFormat("file.tar.gz")).toBe("tarball");
		expect(detectArchiveFormat("file.tgz")).toBe("tarball");
		expect(detectArchiveFormat("file.tar")).toBe("tarball");
	});

	it("returns null for unknown formats", () => {
		expect(detectArchiveFormat("file.txt")).toBeNull();
		expect(detectArchiveFormat("file.rar")).toBeNull();
	});
});

describe("findExtensionRoot", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ext-root-test-"));
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("finds manifest in root directory", async () => {
		await fs.promises.writeFile(path.join(tempDir, "_extension.yml"), "title: Test");

		const root = await findExtensionRoot(tempDir);

		expect(root).toBe(tempDir);
	});

	it("finds manifest in subdirectory (GitHub archive style)", async () => {
		const subDir = path.join(tempDir, "repo-main");
		await fs.promises.mkdir(subDir);
		await fs.promises.writeFile(path.join(subDir, "_extension.yml"), "title: Test");

		const root = await findExtensionRoot(tempDir);

		expect(root).toBe(subDir);
	});

	it("finds manifest with .yaml extension", async () => {
		await fs.promises.writeFile(path.join(tempDir, "_extension.yaml"), "title: Test");

		const root = await findExtensionRoot(tempDir);

		expect(root).toBe(tempDir);
	});

	it("returns null when no manifest found", async () => {
		const root = await findExtensionRoot(tempDir);

		expect(root).toBeNull();
	});

	it("returns null when manifest is deeper than max depth", async () => {
		// Create a deeply nested directory structure (7 levels deep > MAX_FIND_DEPTH of 5)
		let current = tempDir;
		for (let i = 0; i < 7; i++) {
			current = path.join(current, `level${i}`);
			await fs.promises.mkdir(current);
		}
		await fs.promises.writeFile(path.join(current, "_extension.yml"), "title: Deep");

		const root = await findExtensionRoot(tempDir);

		expect(root).toBeNull();
	});

	it("finds manifest at exactly the max depth", async () => {
		// Create directory structure at depth 5 (within MAX_FIND_DEPTH)
		let current = tempDir;
		for (let i = 0; i < 4; i++) {
			current = path.join(current, `level${i}`);
			await fs.promises.mkdir(current);
		}
		await fs.promises.writeFile(path.join(current, "_extension.yml"), "title: AtLimit");

		const root = await findExtensionRoot(tempDir);

		expect(root).toBe(current);
	});
});

describe("readArchiveExtensions", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ext-roots-test-"));
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	async function writeExtension(dir: string, title: string): Promise<void> {
		await fs.promises.mkdir(dir, { recursive: true });
		await fs.promises.writeFile(path.join(dir, "_extension.yml"), `title: ${title}`);
	}

	function names(extensions: { id: { name: string } }[]): string[] {
		return extensions.map((ext) => ext.id.name).sort();
	}

	it("returns every extension when the repository root has no _extensions/", async () => {
		const repo = path.join(tempDir, "owner-repo-main");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "iconify"), "iconify");
		await writeExtension(path.join(repo, "pkg", "_extensions", "mcanouil", "pastel"), "pastel");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["iconify", "pastel"]);
	});

	it("keeps only the repository root _extensions/ when it is populated", async () => {
		// Mirrors a GitHub archive of an extension repository that also builds a docs site.
		const repo = path.join(tempDir, "mcanouil-quarto-code-window-8a3af22");
		await writeExtension(path.join(repo, "_extensions", "code-window"), "code-window");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "atelier"), "atelier");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "gitlink"), "gitlink");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["code-window"]);
	});

	it("keeps every extension in the repository root _extensions/", async () => {
		const repo = path.join(tempDir, "owner-repo-main");
		await writeExtension(path.join(repo, "_extensions", "mcanouil", "first"), "first");
		await writeExtension(path.join(repo, "_extensions", "mcanouil", "second"), "second");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "vendored"), "vendored");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["first", "second"]);
	});

	it("applies the repository root _extensions/ rule without a wrapper directory", async () => {
		await writeExtension(path.join(tempDir, "_extensions", "code-window"), "code-window");
		await writeExtension(path.join(tempDir, "docs", "_extensions", "mcanouil", "atelier"), "atelier");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["code-window"]);
	});

	it("drops extensions matched by the repository .quartoignore", async () => {
		const repo = path.join(tempDir, "owner-repo-main");
		await fs.promises.mkdir(repo, { recursive: true });
		await fs.promises.writeFile(path.join(repo, ".quartoignore"), "# the docs site\ndocs\n");
		await writeExtension(path.join(repo, "pkg", "_extensions", "mcanouil", "pastel"), "pastel");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "iconify"), "iconify");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["pastel"]);
	});

	it("keeps the unfiltered set when .quartoignore would discard everything", async () => {
		const repo = path.join(tempDir, "owner-repo-main");
		await fs.promises.mkdir(repo, { recursive: true });
		await fs.promises.writeFile(path.join(repo, ".quartoignore"), "docs\n");
		await writeExtension(path.join(repo, "docs", "_extensions", "mcanouil", "iconify"), "iconify");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["iconify"]);
	});

	it("does not mistake a lone _extensions/ directory for an archive wrapper", async () => {
		await writeExtension(path.join(tempDir, "_extensions", "mcanouil", "only"), "only");

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(names(found)).toEqual(["only"]);
	});

	it("returns an empty array when the archive holds no extension", async () => {
		await fs.promises.mkdir(path.join(tempDir, "owner-repo-main", "docs"), { recursive: true });

		const { extensions: found } = await readArchiveExtensions(tempDir);

		expect(found).toEqual([]);
	});
});

describe("cleanupExtraction", () => {
	it("removes extraction directory", async () => {
		const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cleanup-test-"));
		expect(fs.existsSync(tempDir)).toBe(true);

		await cleanupExtraction(tempDir);

		expect(fs.existsSync(tempDir)).toBe(false);
	});

	it("does not throw for non-existent directory", async () => {
		await expect(cleanupExtraction("/non/existent/path")).resolves.not.toThrow();
	});
});

describe("ZIP extraction", () => {
	let tempDir: string;
	let zipPath: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "zip-test-"));

		const sourceDir = path.join(tempDir, "source");
		await fs.promises.mkdir(sourceDir);
		await fs.promises.writeFile(path.join(sourceDir, "_extension.yml"), "title: Test Extension\nversion: 1.0.0");
		await fs.promises.writeFile(path.join(sourceDir, "filter.lua"), "-- filter code");

		zipPath = path.join(tempDir, "test.zip");
		await createZipArchive(sourceDir, zipPath);
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("extracts zip archive", async () => {
		const destDir = path.join(tempDir, "dest");

		const { files } = await extractZip(zipPath, destDir);

		expect(files.length).toBeGreaterThan(0);
		expect(fs.existsSync(path.join(destDir, "_extension.yml"))).toBe(true);
	});

	it("reports progress", async () => {
		const destDir = path.join(tempDir, "dest");
		const progressFiles: string[] = [];

		await extractZip(zipPath, destDir, {
			onProgress: (file) => progressFiles.push(file),
		});

		expect(progressFiles.length).toBeGreaterThan(0);
	});
});

describe("ZIP extraction of hostile archives", () => {
	let tempDir: string;
	let destDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "zip-hostile-"));
		destDir = path.join(tempDir, "dest");
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	async function writeZip(entries: Parameters<typeof buildZip>[0]): Promise<string> {
		const zipPath = path.join(tempDir, "hostile.zip");
		await fs.promises.writeFile(zipPath, buildZip(entries));
		return zipPath;
	}

	it("extracts a hand-written archive", async () => {
		const zipPath = await writeZip([{ name: "ext/_extension.yml", content: Buffer.from("title: Test") }]);

		await extractZip(zipPath, destDir);

		expect(fs.readFileSync(path.join(destDir, "ext/_extension.yml"), "utf8")).toBe("title: Test");
	});

	it("rejects a path that leaves the destination, and writes nothing", async () => {
		const zipPath = await writeZip([
			{ name: "ok.txt", content: Buffer.from("ok") },
			{ name: "../evil.txt", content: Buffer.from("evil") },
		]);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(SecurityError);
		expect(fs.existsSync(path.join(tempDir, "evil.txt"))).toBe(false);
		expect(fs.existsSync(destDir)).toBe(false);
	});

	it("rejects an absolute path", async () => {
		const zipPath = await writeZip([{ name: "/tmp/evil.txt", content: Buffer.from("evil") }]);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(SecurityError);
	});

	it("rejects a symbolic link", async () => {
		const zipPath = await writeZip([{ name: "link", content: Buffer.from("/etc/passwd"), unixMode: 0o120777 }]);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(/symbolic link/);
		expect(fs.existsSync(path.join(destDir, "link"))).toBe(false);
	});

	it("rejects more entries than the limit", async () => {
		const entries = Array.from({ length: 10_001 }, (_, index) => ({ name: `f${index}` }));
		const zipPath = await writeZip(entries);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(/too many entries/);
	});

	it("rejects a declared compression ratio above the limit", async () => {
		const zipPath = await writeZip([{ name: "big", content: Buffer.alloc(1024 * 1024) }]);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(/compression ratio/);
	});

	it("rejects a real compression ratio above the limit when the declared size lies", async () => {
		const zipPath = await writeZip([{ name: "big", content: Buffer.alloc(4 * 1024 * 1024), declaredSize: 10 }]);

		await expect(extractZip(zipPath, destDir)).rejects.toThrow(SecurityError);
		expect(fs.existsSync(path.join(destDir, "big"))).toBe(false);
	});

	it("rejects a real size above the limit when the declared size lies, and removes the partial file", async () => {
		const content = Buffer.from(Array.from({ length: 64 * 1024 }, (_, index) => (index * 7919) % 251));
		const zipPath = await writeZip([{ name: "big", content, declaredSize: 10 }]);

		await expect(extractZip(zipPath, destDir, { maxSize: 16 * 1024 })).rejects.toThrow(/maximum size/);
		expect(fs.existsSync(path.join(destDir, "big"))).toBe(false);
	});
});

describe("TAR extraction", () => {
	let tempDir: string;
	let tarPath: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "tar-test-"));

		const sourceDir = path.join(tempDir, "source");
		await fs.promises.mkdir(sourceDir);
		await fs.promises.writeFile(path.join(sourceDir, "_extension.yml"), "title: Test Extension\nversion: 1.0.0");
		await fs.promises.writeFile(path.join(sourceDir, "filter.lua"), "-- filter code");

		tarPath = path.join(tempDir, "test.tar.gz");
		await createTarArchive(sourceDir, tarPath);
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("rejects hard links in tar archives", async () => {
		const hardLinkTarPath = path.join(tempDir, "hardlink.tar");
		await createTarWithLinkEntry(hardLinkTarPath, "1", "hardlink.txt", "original.txt");

		const destDir = path.join(tempDir, "dest-hardlink");

		await expect(extractTar(hardLinkTarPath, destDir)).rejects.toThrow(SecurityError);
	});

	it("rejects a tar entry whose path leaves the destination", async () => {
		const traversalTarPath = path.join(tempDir, "traversal.tar");
		await fs.promises.writeFile(
			traversalTarPath,
			Buffer.concat([createUstarHeader("../escape.txt", "0", ""), Buffer.alloc(USTAR_BLOCK_SIZE * 2)]),
		);

		const destDir = path.join(tempDir, "dest-traversal");

		await expect(extractTar(traversalTarPath, destDir)).rejects.toThrow(SecurityError);
		expect(fs.existsSync(path.join(tempDir, "escape.txt"))).toBe(false);
	});

	it("writes and reports no tar entry after a refused one", async () => {
		const linkTarPath = path.join(tempDir, "link-then-file.tar");
		await createTarWithLinkEntry(linkTarPath, "2", "link.txt", "original.txt", "after.txt");

		const destDir = path.join(tempDir, "dest-link-then-file");
		const progressFiles: string[] = [];

		await expect(extractTar(linkTarPath, destDir, { onProgress: (file) => progressFiles.push(file) })).rejects.toThrow(
			SecurityError,
		);
		expect(progressFiles).toEqual(["original.txt"]);
		expect(fs.existsSync(path.join(destDir, "link.txt"))).toBe(false);
		expect(fs.existsSync(path.join(destDir, "after.txt"))).toBe(false);
	});

	it("extracts tar.gz archive", async () => {
		const destDir = path.join(tempDir, "dest");

		const { files } = await extractTar(tarPath, destDir);

		expect(files.length).toBeGreaterThan(0);
		expect(fs.existsSync(path.join(destDir, "_extension.yml"))).toBe(true);
	});

	it("reports progress", async () => {
		const destDir = path.join(tempDir, "dest");
		const progressFiles: string[] = [];

		await extractTar(tarPath, destDir, {
			onProgress: (file) => progressFiles.push(file),
		});

		expect(progressFiles.length).toBeGreaterThan(0);
	});

	it("rejects symbolic links in tar archives", async () => {
		const symlinkTarPath = path.join(tempDir, "symlink.tar");
		await createTarWithLinkEntry(symlinkTarPath, "2", "link.txt", "target.txt");

		const destDir = path.join(tempDir, "dest-symlink");

		await expect(extractTar(symlinkTarPath, destDir)).rejects.toThrow(SecurityError);
	});

	it("rejects a tar entry that cannot be written, and names it", async () => {
		const longName = `${"x".repeat(300)}.txt`;
		const unwritableTarPath = path.join(tempDir, "unwritable.tar.gz");
		await writeTarEntries(unwritableTarPath, [
			{ path: "first.txt", body: "1" },
			{ path: longName, body: "2" },
			{ path: "last.txt", body: "3" },
		]);

		const destDir = path.join(tempDir, "dest-unwritable");

		const error = await extractTar(unwritableTarPath, destDir).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ExtensionError);
		expect((error as ExtensionError).message).toContain(longName);
		const fsCode = ((error as ExtensionError).cause as { code?: unknown } | undefined)?.code;
		expect(fsCode).toEqual(expect.any(String));
		expect((error as ExtensionError).message).toContain(fsCode);
	});

	it("points to the disk when a tar entry cannot be written", async () => {
		const unwritableTarPath = path.join(tempDir, "unwritable-suggestion.tar.gz");
		await writeTarEntries(unwritableTarPath, [{ path: `${"x".repeat(300)}.txt`, body: "1" }]);

		const error = await extractTar(unwritableTarPath, path.join(tempDir, "dest-disk")).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ExtensionError);
		expect((error as ExtensionError).suggestion).toMatch(/free space/);
	});

	it("points to the archive when a tar entry has a type that cannot be extracted", async () => {
		const fifoTarPath = path.join(tempDir, "fifo.tar");
		await fs.promises.writeFile(
			fifoTarPath,
			Buffer.concat([createUstarHeader("pipe", "6", ""), Buffer.alloc(USTAR_BLOCK_SIZE * 2)]),
		);

		const error = await extractTar(fifoTarPath, path.join(tempDir, "dest-fifo")).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ExtensionError);
		expect((error as ExtensionError).message).toContain("TAR_ENTRY_UNSUPPORTED");
		expect((error as ExtensionError).suggestion).not.toMatch(/free space/);
		expect((error as ExtensionError).suggestion).toMatch(/archive/);
	});

	it("rejects tar archives exceeding max size", async () => {
		const destDir = path.join(tempDir, "dest-oversize");

		await expect(extractTar(tarPath, destDir, { maxSize: 10 })).rejects.toThrow(SecurityError);
	});
});

describe("extractArchive", () => {
	let tempDir: string;
	let zipPath: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "extract-test-"));

		const sourceDir = path.join(tempDir, "source");
		await fs.promises.mkdir(sourceDir);
		await fs.promises.writeFile(path.join(sourceDir, "_extension.yml"), "title: Test");

		zipPath = path.join(tempDir, "test.zip");
		await createZipArchive(sourceDir, zipPath);
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("extracts and detects format", async () => {
		const result = await extractArchive(zipPath);

		try {
			expect(result.format).toBe("zip");
			expect(result.files.length).toBeGreaterThan(0);
			expect(fs.existsSync(result.extractDir)).toBe(true);
		} finally {
			await cleanupExtraction(result.extractDir);
		}
	});
});

describe("extractArchive of a tar entry that cannot be written", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "extract-unwritable-"));
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("rejects and removes its temporary folder", async () => {
		const archivePath = path.join(tempDir, "unwritable.tar.gz");
		await writeTarEntries(archivePath, [
			{ path: "_extension.yml", body: "title: Test" },
			{ path: `${"x".repeat(300)}.lua`, body: "-- filter" },
		]);
		const scratch = path.join(tempDir, "scratch");
		await fs.promises.mkdir(scratch);
		vi.stubEnv("TMPDIR", scratch);
		vi.stubEnv("TMP", scratch);
		vi.stubEnv("TEMP", scratch);

		await expect(extractArchive(archivePath)).rejects.toThrow(ExtensionError);
		expect(await fs.promises.readdir(scratch)).toEqual([]);
	});
});

describe("archive commit", () => {
	const SHA = "0123456789abcdef0123456789abcdef01234567";
	let tempDir: string;
	let sourceDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "commit-test-"));
		sourceDir = path.join(tempDir, "source");
		await fs.promises.mkdir(sourceDir);
		await fs.promises.writeFile(path.join(sourceDir, "_extension.yml"), "title: Test");
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	async function extractCommit(archivePath: string): Promise<string | undefined> {
		const result = await extractArchive(archivePath);
		await cleanupExtraction(result.extractDir);
		return result.commit;
	}

	it("reads the commit from the comment of a zip that git archive wrote", async () => {
		const zipPath = path.join(tempDir, "commented.zip");
		await createZipArchive(sourceDir, zipPath, SHA);

		expect(await extractCommit(zipPath)).toBe(SHA);
	});

	it("reads the commit from the pax global header of a tar.gz that git archive wrote", async () => {
		const tarPath = path.join(tempDir, "commented.tar.gz");
		await createTarWithGlobalComment(tarPath, SHA);

		expect(await extractCommit(tarPath)).toBe(SHA);
	});

	it("leaves the commit out when the archive has no comment", async () => {
		const zipPath = path.join(tempDir, "plain.zip");
		const tarPath = path.join(tempDir, "plain.tar.gz");
		await createZipArchive(sourceDir, zipPath);
		await createTarArchive(sourceDir, tarPath);

		expect(await extractCommit(zipPath)).toBeUndefined();
		expect(await extractCommit(tarPath)).toBeUndefined();
	});

	it("leaves the commit out when the comment is not a full commit", async () => {
		const zipPath = path.join(tempDir, "short.zip");
		await createZipArchive(sourceDir, zipPath, "abc1234");

		expect(await extractCommit(zipPath)).toBeUndefined();
	});

	it("ignores a comment that is not a full commit", () => {
		expect(parseArchiveCommit(undefined)).toBeUndefined();
		expect(parseArchiveCommit("")).toBeUndefined();
		expect(parseArchiveCommit("abc1234")).toBeUndefined();
		expect(parseArchiveCommit(`${SHA}0`)).toBeUndefined();
		expect(parseArchiveCommit("g123456789abcdef0123456789abcdef01234567")).toBeUndefined();
		expect(parseArchiveCommit(` ${SHA.toUpperCase()}\n`)).toBe(SHA);
	});
});

describe("security checks", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "security-test-"));
	});

	afterEach(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	it("rejects archives exceeding max size", async () => {
		const largeContent = "x".repeat(1024);
		const sourceDir = path.join(tempDir, "source");
		await fs.promises.mkdir(sourceDir);
		await fs.promises.writeFile(path.join(sourceDir, "large.txt"), largeContent);

		const zipPath = path.join(tempDir, "large.zip");
		await createZipArchive(sourceDir, zipPath);

		const destDir = path.join(tempDir, "dest");

		await expect(extractZip(zipPath, destDir, { maxSize: 100 })).rejects.toThrow(SecurityError);
	});
});

describe("resolveSubdirectoryRoot", () => {
	let tempDir: string;
	let archiveRoot: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-subdir-root-"));
		archiveRoot = path.join(tempDir, "repo");
		fs.mkdirSync(path.join(archiveRoot, "sub", "dir"), { recursive: true });
		fs.mkdirSync(path.join(tempDir, "outside"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("returns the real path of a subdirectory inside the archive root", async () => {
		const resolved = await resolveSubdirectoryRoot(archiveRoot, "sub/dir", "owner/repo@v1");

		expect(resolved).toBe(fs.realpathSync.native(path.join(archiveRoot, "sub", "dir")));
	});

	it("refuses a symbolic link that leads outside the archive root", async () => {
		fs.symlinkSync(path.join(tempDir, "outside"), path.join(archiveRoot, "escape"), "dir");

		await expect(resolveSubdirectoryRoot(archiveRoot, "escape", "owner/repo@v1")).rejects.toThrow(
			"Subdirectory not found in owner/repo@v1: escape",
		);
	});
});
