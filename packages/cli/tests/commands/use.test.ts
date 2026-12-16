import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { checkbox, confirm, select } from "@inquirer/prompts";
import { CancellationError, type UseBrandOptions, type UseOptions } from "@quarto-wizard/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUseBrandCommand, createUseTemplateCommand, type UseDeps } from "../../src/commands/use";
import { ExitCode } from "../../src/exitCodes";
import { run } from "../../src/main";
import { fakeIO, fakeInterrupt } from "../helpers";

vi.mock("@inquirer/prompts", () => ({
	confirm: vi.fn(async () => true),
	checkbox: vi.fn(async () => []),
	select: vi.fn(async () => "once"),
}));

const FIXTURES = path.join(__dirname, "..", "fixtures", "sources");

let root: string;
let project: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-use-"));
	project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	fs.writeFileSync(path.join(project, "_quarto.yml"), "project:\n  type: default\n");
	fs.cpSync(FIXTURES, path.join(root, "sources"), { recursive: true });
	for (const name of ["HOME", "USERPROFILE", "XDG_CACHE_HOME", "LOCALAPPDATA"]) {
		vi.stubEnv(name, path.join(root, "home"));
	}
	vi.mocked(confirm).mockReset().mockResolvedValue(true);
	vi.mocked(checkbox).mockReset().mockResolvedValue([]);
	vi.mocked(select).mockReset().mockResolvedValue("once");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	return { XDG_CONFIG_HOME: path.join(root, "xdg"), GITHUB_TOKEN: "test-token", PATH: "", ...extra };
}

function terminal() {
	return fakeIO({ env: env(), cwd: project, stdinIsTTY: true, stderrIsTTY: true });
}

function pipe() {
	return fakeIO({ env: env(), cwd: project });
}

function handlers(deps: Partial<UseDeps> = {}) {
	return { useTemplate: createUseTemplateCommand(deps), useBrand: createUseBrandCommand(deps) };
}

function exists(...parts: string[]): boolean {
	return fs.existsSync(path.join(project, ...parts));
}

describe("use template", () => {
	it("copies the --file matches only", async () => {
		const fake = pipe();
		const code = await run(["use", "template", "../sources/template", "--file", "*.qmd"], fake.io, handlers());
		expect(code).toBe(ExitCode.Success);
		expect(exists("template.qmd")).toBe(true);
		expect(exists("notes.txt")).toBe(false);
		expect(fake.stdout()).toContain("template.qmd");
	});

	it("exits 1 and names the patterns when --file matches no template file", async () => {
		const fake = pipe();
		const code = await run(["use", "template", "../sources/template", "--file", "nomatch*"], fake.io, handlers());
		expect(code).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("nomatch*");
		expect(exists("template.qmd")).toBe(false);
	});

	it("--all-files wins over a --file pattern that matches nothing", async () => {
		const args = ["use", "template", "../sources/needs-quarto", "--file", "nomatch*", "--all-files"];
		expect(await run(args, pipe().io, handlers())).toBe(ExitCode.Success);
		expect(exists("_extensions", "acme", "modern", "_extension.yml")).toBe(true);
	});

	it("installs every extension of a template that holds several", async () => {
		const extra = path.join(root, "sources", "template", "_extensions", "acme", "extra");
		fs.cpSync(path.join(root, "sources", "multi", "_extensions", "acme", "two"), extra, { recursive: true });
		expect(await run(["use", "template", "../sources/template", "--all-files"], pipe().io, handlers())).toBe(0);
		expect(exists("_extensions", "acme", "tpl", "_extension.yml")).toBe(true);
		expect(exists("_extensions", "acme", "extra", "_extension.yml")).toBe(true);

		fs.rmSync(path.join(project, "_extensions"), { recursive: true });
		vi.mocked(checkbox).mockResolvedValue(["template.qmd"] as never);
		expect(await run(["use", "template", "../sources/template", "--yes"], terminal().io, handlers())).toBe(0);
		expect(exists("_extensions", "acme", "tpl", "_extension.yml")).toBe(true);
		expect(exists("_extensions", "acme", "extra", "_extension.yml")).toBe(true);
	});

	it("copies every file with --all-files", async () => {
		const fake = pipe();
		expect(await run(["use", "template", "../sources/template", "--all-files"], fake.io, handlers())).toBe(0);
		expect(exists("template.qmd")).toBe(true);
		expect(exists("notes.txt")).toBe(true);
	});

	it("without a TTY and without --file or --all-files exits 3", async () => {
		const fake = pipe();
		const code = await run(["use", "template", "../sources/template"], fake.io, handlers());
		expect(code).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--file");
		expect(exists("template.qmd")).toBe(false);
		expect(exists("_extensions")).toBe(false);
	});

	it("asks which files to copy in a terminal", async () => {
		vi.mocked(checkbox).mockResolvedValue(["notes.txt"] as never);
		const fake = terminal();
		expect(await run(["use", "template", "../sources/template"], fake.io, handlers())).toBe(0);
		expect(exists("notes.txt")).toBe(true);
		expect(exists("template.qmd")).toBe(false);
	});

	it("--into puts files in that subdirectory", async () => {
		const fake = pipe();
		const args = ["use", "template", "../sources/template", "--file", "*.qmd", "--into", "docs"];
		expect(await run(args, fake.io, handlers())).toBe(0);
		expect(exists("docs", "template.qmd")).toBe(true);
		expect(exists("template.qmd")).toBe(false);
	});

	it("overwrites an existing file only with --yes, and exits 3 without it", async () => {
		fs.writeFileSync(path.join(project, "template.qmd"), "mine\n");
		const refused = pipe();
		const args = ["use", "template", "../sources/template", "--file", "*.qmd"];
		expect(await run(args, refused.io, handlers())).toBe(ExitCode.InputNeeded);
		expect(fs.readFileSync(path.join(project, "template.qmd"), "utf8")).toBe("mine\n");

		const accepted = pipe();
		expect(await run([...args, "--yes"], accepted.io, handlers())).toBe(0);
		expect(fs.readFileSync(path.join(project, "template.qmd"), "utf8")).toContain("Template");
		expect(accepted.stdout()).toContain("Overwritten");
	});

	it("every overwrite prompt defaults to no", async () => {
		const fake = vi.fn(async (_source: unknown, options: UseOptions) => {
			await options.confirmOverwriteBatch?.(["template.qmd"]);
			await options.confirmLocalEdits?.([{ id: { owner: "acme", name: "demo" }, edits: [] }]);
			return { install: {} as never, templateFiles: [], skippedFiles: [] };
		});
		const args = ["use", "template", "../sources/template", "--all-files"];
		expect(await run(args, terminal().io, handlers({ use: fake as never }))).toBe(0);

		vi.mocked(checkbox).mockResolvedValue(["template.qmd"] as never);
		const picked = vi.fn(async (_source: unknown, options: UseOptions) => {
			await options.selectFiles?.(["template.qmd"], ["template.qmd"], []);
			return { install: {} as never, templateFiles: [], skippedFiles: [] };
		});
		expect(
			await run(["use", "template", "../sources/template"], terminal().io, handlers({ use: picked as never })),
		).toBe(0);

		const brand = vi.fn(async (_source: unknown, options: UseBrandOptions) => {
			await options.confirmOverwrite?.(["_brand/_brand.yml"]);
			return { success: true, created: [], overwritten: [], skipped: [], cleaned: [], source: "x" };
		});
		expect(await run(["use", "brand", "../sources/brand"], terminal().io, handlers({ useBrand: brand as never }))).toBe(
			0,
		);

		const prompts = vi.mocked(confirm).mock.calls.map((call) => call[0]);
		expect(prompts).toHaveLength(4);
		for (const prompt of prompts) {
			expect(prompt).toMatchObject({ default: false });
		}
	});

	it("passes --force to core as UseOptions.force", async () => {
		const fake = vi.fn(async (_source: unknown, _options: UseOptions) => ({
			install: {} as never,
			templateFiles: [],
			skippedFiles: [],
		}));
		const io = pipe();
		const args = ["use", "template", "../sources/template", "--all-files", "--force"];
		expect(await run(args, io.io, handlers({ use: fake as never }))).toBe(0);
		expect(fake.mock.calls[0][1].force).toBe(true);
		expect(fake.mock.calls[0][1].signal).toBe(io.io.interrupt.signal);
	});

	const edits = [{ path: "demo.lua", change: "modified" as const }];
	const edited = { owner: "acme", name: "demo" };
	const done = { install: {} as never, templateFiles: [], skippedFiles: [] };

	it("exits 3 and names --force when a locally edited extension would be replaced", async () => {
		const fake = vi.fn(async (_source: unknown, options: UseOptions) => {
			await options.confirmLocalEdits?.([{ id: edited, edits }]);
			return done;
		});
		const refused = pipe();
		const args = ["use", "template", "../sources/template", "--all-files"];
		expect(await run(args, refused.io, handlers({ use: fake as never }))).toBe(ExitCode.InputNeeded);
		expect(refused.stderr()).toContain("--force");
		expect(refused.stderr()).toContain("demo.lua");
	});

	it("asks in a terminal through the core callback, and core runs once", async () => {
		const fake = vi.fn(async (_source: unknown, options: UseOptions) => {
			expect(await options.confirmLocalEdits?.([{ id: edited, edits }])).toBe(true);
			return done;
		});
		const args = ["use", "template", "../sources/template", "--all-files"];
		expect(await run(args, terminal().io, handlers({ use: fake as never }))).toBe(0);
		expect(fake).toHaveBeenCalledTimes(1);
		expect(fake.mock.calls[0][1].force).toBe(false);
	});

	it("a refused replacement cancels the template copy and exits 1", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		const fake = vi.fn(async (_source: unknown, options: UseOptions) => {
			await options.confirmLocalEdits?.([{ id: edited, edits }]);
			return done;
		});
		const io = terminal();
		const args = ["use", "template", "../sources/template", "--all-files"];
		expect(await run(args, io.io, handlers({ use: fake as never }))).toBe(ExitCode.Error);
		expect(io.stderr()).toContain("Template copy cancelled.");
	});

	it("exits 2 when --into leaves the project, and installs nothing", async () => {
		const fake = pipe();
		const args = ["use", "template", "../sources/template", "--all-files", "--into", "../elsewhere"];
		expect(await run(args, fake.io, handlers())).toBe(ExitCode.Usage);
		expect(fake.stderr()).toContain("not inside the project");
		expect(exists("_extensions")).toBe(false);
	});

	it("exits 1 when the file picker selects nothing", async () => {
		const fake = terminal();
		const code = await run(["use", "template", "../sources/template"], fake.io, handlers());
		expect(code).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("cancelled");
		expect(exists("_extensions")).toBe(false);
	});

	it("an aborted signal stops use template and returns 130", async () => {
		const controller = new AbortController();
		const interrupt = {
			...fakeInterrupt(),
			signal: controller.signal,
			exitCode: () => (controller.signal.aborted ? 130 : null),
		};
		const fake = fakeIO({ env: env(), cwd: project, interrupt });
		const use = vi.fn(async () => {
			controller.abort();
			throw new CancellationError();
		});
		const code = await run(
			["use", "template", "../sources/template", "--all-files"],
			fake.io,
			handlers({ use: use as never }),
		);
		expect(code).toBe(ExitCode.Interrupted);
	});

	it("refuses an untrusted GitHub author without a TTY and names --trust", async () => {
		const fake = pipe();
		const code = await run(["use", "template", "acme/some-template"], fake.io, handlers({ use: vi.fn() as never }));
		expect(code).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--trust");
	});
});

describe("use template: Quarto check", () => {
	it("a mismatch without a TTY exits 3, names --ignore-quarto-version and writes nothing", async () => {
		const quarto = vi.fn(async () => "1.4.0");
		const fake = pipe();
		const args = ["use", "template", "../sources/needs-quarto", "--all-files"];
		expect(await run(args, fake.io, handlers({ detectQuarto: () => quarto }))).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--ignore-quarto-version");
		expect(exists("_extensions")).toBe(false);
	});

	it("--ignore-quarto-version installs and never runs quarto", async () => {
		const quarto = vi.fn(async () => "1.4.0");
		const args = ["use", "template", "../sources/needs-quarto", "--all-files", "--ignore-quarto-version"];
		expect(await run(args, pipe().io, handlers({ detectQuarto: () => quarto }))).toBe(0);
		expect(quarto).not.toHaveBeenCalled();
		expect(exists("_extensions", "acme", "modern", "_extension.yml")).toBe(true);
	});

	it("a refusal in a terminal cancels and writes nothing", async () => {
		vi.mocked(confirm).mockResolvedValueOnce(false);
		vi.mocked(checkbox).mockResolvedValue([] as never);
		const quarto = vi.fn(async () => "1.4.0");
		const fake = terminal();
		const args = ["use", "template", "../sources/needs-quarto", "--all-files"];
		expect(await run(args, fake.io, handlers({ detectQuarto: () => quarto }))).toBe(ExitCode.Error);
		expect(vi.mocked(confirm).mock.calls[0][0].message).toContain(">=1.5.0");
		expect(exists("_extensions")).toBe(false);
	});
});

describe("use brand", () => {
	it("copies the brand files", async () => {
		const fake = pipe();
		expect(await run(["use", "brand", "../sources/brand"], fake.io, handlers())).toBe(0);
		expect(exists("_brand", "_brand.yml")).toBe(true);
	});

	it("keeps extra files without --prune (cleanupExtra returns false)", async () => {
		const useBrand = vi.fn(async (_source: unknown, options: UseBrandOptions) => {
			expect(await options.cleanupExtra?.(["_brand/old.png"])).toBe(false);
			return { success: true, created: [], overwritten: [], skipped: [], cleaned: [], source: "x" };
		});
		const fake = pipe();
		expect(await run(["use", "brand", "../sources/brand"], fake.io, handlers({ useBrand: useBrand as never }))).toBe(0);
		expect(useBrand).toHaveBeenCalledOnce();
	});

	it("--prune removes them (cleanupExtra returns true)", async () => {
		const useBrand = vi.fn(async (_source: unknown, options: UseBrandOptions) => {
			expect(await options.cleanupExtra?.(["_brand/old.png"])).toBe(true);
			return { success: true, created: [], overwritten: [], skipped: [], cleaned: ["_brand/old.png"], source: "x" };
		});
		const fake = pipe();
		const args = ["use", "brand", "../sources/brand", "--prune"];
		expect(await run(args, fake.io, handlers({ useBrand: useBrand as never }))).toBe(0);
		expect(fake.stdout()).toContain("Removed");
	});

	it("has no --force option and exits 2 when given it", async () => {
		const fake = pipe();
		expect(await run(["use", "brand", "../sources/brand", "--force"], fake.io, handlers())).toBe(ExitCode.Usage);
	});

	it("checks trust like install", async () => {
		const fake = pipe();
		const code = await run(["use", "brand", "acme/some-brand"], fake.io, handlers({ useBrand: vi.fn() as never }));
		expect(code).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--trust");
	});

	it("reports the JSON shape", async () => {
		const fake = pipe();
		expect(await run(["--json", "use", "brand", "../sources/brand"], fake.io, handlers())).toBe(0);
		const json = JSON.parse(fake.stdout());
		expect(json.brand).toBe("../sources/brand");
		expect(Object.keys(json.files)).toEqual(["created", "overwritten", "skipped", "removed"]);
	});
});

describe("use into an installed extension", () => {
	/** An installed `acme/parent` with a source, which ships its own `_quarto.yml`, so the CLI finds it as the project. */
	function installedParent(): string {
		const parentDir = path.join(project, "_extensions", "acme", "parent");
		fs.mkdirSync(parentDir, { recursive: true });
		fs.writeFileSync(
			path.join(parentDir, "_extension.yml"),
			"title: Parent\nversion: 1.0.0\nsource: acme/parent@v1.0.0\n",
		);
		fs.writeFileSync(path.join(parentDir, "_quarto.yml"), "project:\n  type: default\n");
		return parentDir;
	}

	it.each(["template", "brand"])("refuses a %s in an installed extension, before the trust prompt", async (kind) => {
		const parentDir = installedParent();
		const fake = fakeIO({ env: env(), cwd: parentDir, stdinIsTTY: true, stderrIsTTY: true });

		expect(await run(["use", kind, "acme/thing"], fake.io, handlers())).toBe(ExitCode.Error);
		expect(select).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();
		expect(fake.stderr()).toContain("inside an installed extension");
		expect(fs.readdirSync(parentDir).sort()).toEqual(["_extension.yml", "_quarto.yml"]);
	});
});
