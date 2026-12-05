import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addTrustedAuthor, readTrustedAuthors } from "../src/config/trust";

let dir: string;

beforeEach(() => {
	dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "qw-trust-")), "quarto-wizard");
});

afterEach(() => {
	fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

describe("trusted authors", () => {
	it("readTrustedAuthors returns nothing when no file exists", () => {
		expect(readTrustedAuthors(dir)).toEqual([]);
	});

	it("addTrustedAuthor never rewrites config.yml", () => {
		fs.mkdirSync(dir, { recursive: true });
		const config = "# my comment\ntrust:\n  authors: [mcanouil]\n";
		fs.writeFileSync(path.join(dir, "config.yml"), config);
		addTrustedAuthor(dir, "quarto-ext");
		expect(fs.readFileSync(path.join(dir, "config.yml"), "utf8")).toBe(config);
		expect(fs.readFileSync(path.join(dir, "trusted-authors.yml"), "utf8")).toContain("quarto-ext");
	});

	it("addTrustedAuthor creates the directory", () => {
		addTrustedAuthor(dir, "mcanouil");
		expect(readTrustedAuthors(dir)).toEqual(["mcanouil"]);
	});

	it("readTrustedAuthors merges both files case-insensitively", () => {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "trusted-authors.yml"), "authors:\n  - mcanouil\n  - Quarto-Ext\n");
		expect(readTrustedAuthors(dir, { trust: { authors: ["MCanouil"] } })).toEqual(["MCanouil", "Quarto-Ext"]);
	});

	it("addTrustedAuthor does not add an author twice", () => {
		addTrustedAuthor(dir, "mcanouil");
		addTrustedAuthor(dir, "MCanouil");
		expect(readTrustedAuthors(dir)).toEqual(["mcanouil"]);
	});

	it("an invalid trusted-authors.yml is an error that names the file", () => {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "trusted-authors.yml"), "authors: [\n");
		expect(() => readTrustedAuthors(dir)).toThrow(/trusted-authors\.yml/);
	});

	it("addTrustedAuthor refuses to overwrite a file it cannot parse", () => {
		fs.mkdirSync(dir, { recursive: true });
		const broken = "authors:\n\t- mcanouil\n";
		fs.writeFileSync(path.join(dir, "trusted-authors.yml"), broken);
		expect(() => addTrustedAuthor(dir, "quarto-ext")).toThrow(/trusted-authors\.yml/);
		expect(fs.readFileSync(path.join(dir, "trusted-authors.yml"), "utf8")).toBe(broken);
	});
});
