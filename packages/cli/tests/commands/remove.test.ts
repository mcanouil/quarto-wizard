import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { confirm } from "@inquirer/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExitCode } from "../../src/exitCodes";
import { run } from "../../src/main";
import { fakeIO } from "../helpers";

vi.mock("@inquirer/prompts", () => ({
	confirm: vi.fn(async () => true),
	checkbox: vi.fn(async () => []),
	select: vi.fn(async () => "once"),
}));

let root: string;
let project: string;

function writeExtension(base: string, id: string, extra = ""): void {
	const dir = path.join(base, "_extensions", ...id.split("/"));
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${id}\nauthor: A\nversion: 1.0.0\n${extra}`);
}

function exists(...parts: string[]): boolean {
	return fs.existsSync(path.join(project, ...parts));
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-remove-"));
	project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	fs.writeFileSync(path.join(project, "_quarto.yml"), "project:\n  type: default\n");
	fs.writeFileSync(path.join(root, "keep.txt"), "outside the project\n");
	vi.mocked(confirm).mockReset().mockResolvedValue(true);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function env(): NodeJS.ProcessEnv {
	return { XDG_CONFIG_HOME: path.join(root, "xdg"), PATH: "" };
}

function terminal() {
	return fakeIO({ env: env(), cwd: project, stdinIsTTY: true, stderrIsTTY: true });
}

function pipe() {
	return fakeIO({ env: env(), cwd: project });
}

describe("remove", () => {
	it("removes an extension whose manifest cannot be parsed", async () => {
		writeExtension(project, "acme/demo");
		fs.writeFileSync(path.join(project, "_extensions", "acme", "demo", "_extension.yml"), "title: [\n");
		const fake = pipe();
		expect(await run(["remove", "acme/demo", "--yes"], fake.io)).toBe(ExitCode.Success);
		expect(exists("_extensions", "acme", "demo")).toBe(false);
	});

	it("without a TTY and without --yes exits 3 and deletes nothing", async () => {
		writeExtension(project, "acme/demo");
		const fake = pipe();
		expect(await run(["remove", "acme/demo"], fake.io)).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--yes");
		expect(fake.stderr()).toContain("1 extension");
		expect(exists("_extensions", "acme", "demo", "_extension.yml")).toBe(true);
	});

	it("--yes deletes the extension directory", async () => {
		writeExtension(project, "acme/demo");
		writeExtension(project, "acme/other");
		const fake = pipe();
		expect(await run(["remove", "acme/demo", "--yes"], fake.io)).toBe(ExitCode.Success);
		expect(exists("_extensions", "acme", "demo")).toBe(false);
		expect(exists("_extensions", "acme", "other", "_extension.yml")).toBe(true);
		expect(fake.stdout()).toContain("Removed acme/demo");
	});

	it("an invalid id is a bad argument: exit 2, and nothing is removed", async () => {
		writeExtension(project, "acme/demo");
		const fake = pipe();
		expect(await run(["remove", "acme/demo", "../x", "--yes", "--json"], fake.io)).toBe(ExitCode.Usage);
		expect(JSON.parse(fake.stderr()).error.code).toBe("USAGE");
		expect(fake.stderr()).toContain("../x");
		expect(exists("_extensions", "acme", "demo", "_extension.yml")).toBe(true);
	});

	it("the removal prompt defaults to no", async () => {
		writeExtension(project, "acme/demo");
		expect(await run(["remove", "acme/demo"], terminal().io)).toBe(ExitCode.Success);
		expect(vi.mocked(confirm).mock.calls[0][0]).toMatchObject({ default: false });
	});

	it("asks once in a terminal, and a refusal deletes nothing", async () => {
		writeExtension(project, "acme/one");
		writeExtension(project, "acme/two");
		vi.mocked(confirm).mockResolvedValueOnce(false);
		expect(await run(["remove", "acme/one", "acme/two"], terminal().io)).toBe(ExitCode.Error);
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(exists("_extensions", "acme", "one")).toBe(true);

		expect(await run(["remove", "acme/one", "acme/two"], terminal().io)).toBe(ExitCode.Success);
		expect(confirm).toHaveBeenCalledTimes(2);
		expect(exists("_extensions", "acme")).toBe(false);
	});

	it("an ambiguous bare name exits 1 and deletes nothing", async () => {
		writeExtension(project, "acme/demo");
		writeExtension(project, "other/demo");
		const fake = pipe();
		expect(await run(["remove", "demo", "--yes"], fake.io)).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("ambiguous");
		expect(exists("_extensions", "acme", "demo")).toBe(true);
		expect(exists("_extensions", "other", "demo")).toBe(true);
	});

	it("an unknown id exits 1", async () => {
		const fake = pipe();
		expect(await run(["remove", "acme/missing", "--yes"], fake.io)).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("acme/missing");
	});

	it("a mix of known and unknown ids removes the known one and exits 4", async () => {
		writeExtension(project, "acme/demo");
		const fake = pipe();
		expect(await run(["--json", "remove", "acme/demo", "acme/missing", "--yes"], fake.io)).toBe(
			ExitCode.PartialFailure,
		);
		const result = JSON.parse(fake.stdout());
		expect(result.removed).toEqual([{ id: "acme/demo", path: path.join("_extensions", "acme", "demo") }]);
		expect(result.failed).toHaveLength(1);
		expect(result.failed[0].id).toBe("acme/missing");
		expect(exists("_extensions", "acme", "demo")).toBe(false);
	});

	it("an embedded extension is refused and names its parent", async () => {
		writeExtension(project, "acme/parent", "source: acme/parent\n");
		writeExtension(path.join(project, "_extensions", "acme", "parent"), "acme/child");
		const fake = pipe();
		expect(await run(["remove", "acme/child", "--yes"], fake.io)).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("embedded in acme/parent");
		expect(exists("_extensions", "acme", "parent", "_extensions", "acme", "child", "_extension.yml")).toBe(true);
	});

	it("an extension embedded in a parent with no source is not said to belong to the parent", async () => {
		writeExtension(project, "acme/parent");
		writeExtension(path.join(project, "_extensions", "acme", "parent"), "acme/child");
		const fake = pipe();
		expect(await run(["remove", "acme/child", "--yes"], fake.io)).toBe(ExitCode.Error);
		expect(fake.stderr()).not.toContain("embedded in");
		expect(fake.stderr()).toContain("Extension not found: acme/child");
	});

	it("an interrupt before the deletions removes nothing and exits 130", async () => {
		writeExtension(project, "acme/one");
		writeExtension(project, "acme/two");
		const controller = new AbortController();
		let code: number | null = null;
		const fake = fakeIO({
			env: env(),
			cwd: project,
			stdinIsTTY: true,
			stderrIsTTY: true,
			interrupt: { signal: controller.signal, arm: () => undefined, exitCode: () => code },
		});
		vi.mocked(confirm).mockImplementationOnce(async () => {
			code = ExitCode.Interrupted;
			controller.abort();
			return true;
		});
		expect(await run(["remove", "acme/one", "acme/two"], fake.io)).toBe(ExitCode.Interrupted);
		expect(exists("_extensions", "acme", "one", "_extension.yml")).toBe(true);
		expect(exists("_extensions", "acme", "two", "_extension.yml")).toBe(true);
	});

	it("remove ../foo exits 2 and deletes nothing outside _extensions", async () => {
		writeExtension(project, "acme/demo");
		fs.mkdirSync(path.join(project, "foo"));
		const fake = pipe();
		expect(await run(["remove", "../foo", "--yes"], fake.io)).toBe(ExitCode.Usage);
		expect(fs.existsSync(path.join(root, "keep.txt"))).toBe(true);
		expect(exists("foo")).toBe(true);
		expect(exists("_extensions", "acme", "demo", "_extension.yml")).toBe(true);
	});

	it("remove ./.. exits 2 and the project folder survives", async () => {
		writeExtension(project, "acme/demo");
		const fake = pipe();
		expect(await run(["remove", "./..", "--yes"], fake.io)).toBe(ExitCode.Usage);
		expect(fs.existsSync(path.join(root, "keep.txt"))).toBe(true);
		expect(exists("_quarto.yml")).toBe(true);
		expect(exists("_extensions", "acme", "demo", "_extension.yml")).toBe(true);
	});
});
