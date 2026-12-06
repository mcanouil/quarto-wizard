import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expandHomePath, isHomePath } from "../src/filesystem/home.js";
import { parseInstallSource } from "../src/operations/install.js";

describe("isHomePath", () => {
	it("reads ~ and ~/ as the home directory on every platform", () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			expect(isHomePath("~", platform)).toBe(true);
			expect(isHomePath("~/demo", platform)).toBe(true);
		}
	});

	it("reads ~\\ as the home directory on Windows only", () => {
		expect(isHomePath("~\\demo", "win32")).toBe(true);
		expect(isHomePath("~\\demo", "linux")).toBe(false);
		expect(isHomePath("~\\demo", "darwin")).toBe(false);
	});

	it("does not read ~name or a later tilde as the home directory", () => {
		expect(isHomePath("~demo", "win32")).toBe(false);
		expect(isHomePath("demo/~/x", "linux")).toBe(false);
	});
});

describe("expandHomePath", () => {
	it("joins the rest of the path to the home directory", () => {
		expect(expandHomePath("~", "linux")).toBe(os.homedir());
		expect(expandHomePath("~/a/b", "linux")).toBe(path.join(os.homedir(), "a/b"));
		expect(expandHomePath("~\\a", "win32")).toBe(path.join(os.homedir(), "a"));
	});

	it("leaves any other path as it is", () => {
		expect(expandHomePath("~\\a", "linux")).toBe("~\\a");
		expect(expandHomePath("./a", "win32")).toBe("./a");
	});
});

describe("parseInstallSource with a home path", () => {
	it("reads a bare ~ as a local source", () => {
		expect(parseInstallSource("~")).toEqual({ type: "local", path: "~" });
	});

	it.runIf(process.platform === "win32")("reads ~\\ as a local source on Windows", () => {
		expect(parseInstallSource("~\\my-extension")).toEqual({ type: "local", path: "~\\my-extension" });
	});
});
