import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProjects } from "../src/projects";

let root: string;

function writeExtension(base: string, id: string, extra = ""): string {
	const dir = path.join(base, "_extensions", ...id.split("/"));
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${id}\nversion: 1.0.0\n${extra}`);
	return dir;
}

function at(...parts: string[]): string {
	return path.join(root, ...parts);
}

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qw-projects-")));
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("findProjects", () => {
	it("without recursive, returns only the project that holds the folder", () => {
		fs.writeFileSync(at("_quarto.yml"), "project:\n  type: default\n");
		writeExtension(root, "acme/top");
		writeExtension(at("sub"), "acme/below");
		fs.mkdirSync(at("posts"));
		expect(findProjects(at("posts"), false)).toEqual([root]);
	});

	it("without recursive, returns nothing when the project has no _extensions folder", () => {
		writeExtension(at("sub"), "acme/below");
		expect(findProjects(root, false)).toEqual([]);
	});

	it("with recursive, walks the tree and prunes node_modules and _site", () => {
		writeExtension(at("a"), "acme/one");
		writeExtension(at("node_modules", "pkg"), "acme/hidden");
		writeExtension(at("site", "_site"), "acme/built");
		writeExtension(at("b", "_freeze"), "acme/frozen");
		writeExtension(at("b", ".quarto"), "acme/cache");
		expect(findProjects(root, true)).toEqual([at("a")]);
	});

	it("with recursive, finds a project four levels down", () => {
		writeExtension(at("one", "two", "three", "four"), "acme/deep");
		expect(findProjects(root, true)).toEqual([at("one", "two", "three", "four")]);
	});

	it("with recursive, skips an embedded extension of an installed parent", () => {
		const parent = writeExtension(at("p"), "acme/parent", "source: acme/quarto-parent@v1.0.0\n");
		writeExtension(parent, "acme/child");
		expect(findProjects(root, true)).toEqual([at("p")]);
	});

	it("with recursive, keeps a folder with _quarto.yml only when it has extensions", () => {
		fs.mkdirSync(at("plain"));
		fs.writeFileSync(at("plain", "_quarto.yml"), "project:\n  type: default\n");
		writeExtension(at("with"), "acme/one");
		expect(findProjects(root, true)).toEqual([at("with")]);
	});
});
