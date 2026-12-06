import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveToken } from "../src/config/token";
import { findExecutable } from "../src/executables";
import { fakeIO } from "./helpers";

describe("resolveToken", () => {
	it("falls back to gh and reports source gh", () => {
		const { io } = fakeIO({ env: {} });
		expect(resolveToken(io, () => "gho_abc")).toEqual({ token: "gho_abc", source: "gh" });
	});

	it("does not run gh when GITHUB_TOKEN is set", () => {
		const { io } = fakeIO({ env: { GITHUB_TOKEN: "t" } });
		const runGh = vi.fn(() => "gh-token");
		expect(resolveToken(io, runGh)).toEqual({ token: "t", source: "GITHUB_TOKEN" });
		expect(runGh).not.toHaveBeenCalled();
	});

	it("QUARTO_WIZARD_TOKEN wins over GH_TOKEN and GITHUB_TOKEN", () => {
		const { io } = fakeIO({ env: { QUARTO_WIZARD_TOKEN: "a", GH_TOKEN: "b", GITHUB_TOKEN: "c" } });
		expect(resolveToken(io, () => null).source).toBe("QUARTO_WIZARD_TOKEN");
	});

	it("reports none when gh is missing", () => {
		const { io } = fakeIO({ env: {} });
		expect(resolveToken(io, () => null)).toEqual({ source: "none" });
	});

	it("an empty gh answer is none", () => {
		const { io } = fakeIO({ env: {} });
		expect(resolveToken(io, () => "  \n")).toEqual({ source: "none" });
	});
});

describe("findExecutable", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-gh-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("skips a relative PATH entry, an empty entry and dot", () => {
		const relative = path.join(dir, "rel");
		fs.mkdirSync(relative);
		fs.writeFileSync(path.join(relative, "gh"), "");
		const found = findExecutable("gh", { PATH: [".", "", "rel"].join(path.delimiter) }, "linux");
		expect(found).toBeNull();
	});

	it("finds gh in an absolute PATH entry", () => {
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin);
		const file = process.platform === "win32" ? "gh.exe" : "gh";
		fs.writeFileSync(path.join(bin, file), "", { mode: 0o755 });
		expect(findExecutable("gh", { PATH: bin }, process.platform)).toBe(path.join(bin, file));
	});

	it("skips a folder with the name of the program and goes on to the next entry", () => {
		const file = process.platform === "win32" ? "gh.exe" : "gh";
		const first = path.join(dir, "first");
		const bin = path.join(dir, "bin");
		fs.mkdirSync(path.join(first, file), { recursive: true });
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, file), "", { mode: 0o755 });
		const PATH = [first, bin].join(path.delimiter);
		expect(findExecutable("gh", { PATH }, process.platform)).toBe(path.join(bin, file));
	});

	it.skipIf(process.platform === "win32")("skips a file that cannot run and goes on to the next entry", () => {
		const first = path.join(dir, "first");
		const bin = path.join(dir, "bin");
		fs.mkdirSync(first);
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(first, "gh"), "", { mode: 0o644 });
		fs.writeFileSync(path.join(bin, "gh"), "", { mode: 0o755 });
		const PATH = [first, bin].join(path.delimiter);
		expect(findExecutable("gh", { PATH }, process.platform)).toBe(path.join(bin, "gh"));
	});

	it.runIf(process.platform === "win32")("looks for gh.exe on win32", () => {
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, "gh.exe"), "");
		expect(findExecutable("gh", { PATH: bin }, "win32")).toBe(path.join(bin, "gh.exe"));
	});

	it("skips a win32 entry without a drive letter or a UNC root", () => {
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(bin, "gh.exe"), "");
		const driveRelative = process.platform === "win32" ? bin.slice(path.parse(bin).root.length - 1) : bin;
		expect(findExecutable("gh", { PATH: driveRelative }, "win32")).toBeNull();
	});
});
