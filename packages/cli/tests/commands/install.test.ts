import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { checkbox, confirm, select } from "@inquirer/prompts";
import type { InstallOptions, InstallResult, InstallSource } from "@quarto-wizard/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInstallCommand, type InstallDeps } from "../../src/commands/install";
import type { Decider } from "../../src/decisions";
import { ExitCode } from "../../src/exitCodes";
import { run } from "../../src/main";
import { ensureTrusted } from "../../src/trustGate";
import { fakeIO } from "../helpers";

vi.mock("@inquirer/prompts", () => ({
	confirm: vi.fn(async () => true),
	checkbox: vi.fn(async () => []),
	select: vi.fn(async () => "once"),
}));

const FIXTURES = path.join(__dirname, "..", "fixtures", "sources");

let root: string;
let project: string;
let configDir: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-install-"));
	project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	fs.writeFileSync(path.join(project, "_quarto.yml"), "project:\n  type: default\n");
	fs.cpSync(FIXTURES, path.join(root, "sources"), { recursive: true });
	configDir = path.join(root, "xdg", "quarto-wizard");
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

function terminal(extra: NodeJS.ProcessEnv = {}) {
	return fakeIO({ env: env(extra), cwd: project, stdinIsTTY: true, stderrIsTTY: true });
}

function pipe(extra: NodeJS.ProcessEnv = {}) {
	return fakeIO({ env: env(extra), cwd: project });
}

function installed(id: string): string {
	return path.join(project, "_extensions", ...id.split("/"));
}

function fakeResult(source: InstallSource, id = "acme/remote"): InstallResult {
	const [owner, name] = id.split("/");
	return {
		success: true,
		extension: {
			id: { owner, name },
			manifest: { title: name, author: owner, version: "2.0.0", contributes: {} },
			manifestPath: path.join(installed(id), "_extension.yml"),
			directory: installed(id),
		},
		filesCreated: [],
		source: source.type === "github" ? `${source.owner}/${source.repo}` : "remote",
	} as unknown as InstallResult;
}

/** Raises the version of a fixture extension, so that an install replaces the installed copy. */
function bumpVersion(source: string, id: string): void {
	const manifest = path.join(root, "sources", source, "_extensions", ...id.split("/"), "_extension.yml");
	fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("version: 1.0.0", "version: 1.1.0"));
}

function command(deps: Partial<InstallDeps> = {}) {
	return { install: createInstallCommand(deps) };
}

function mockInstall() {
	return vi.fn(async (source: InstallSource, _options: InstallOptions) => fakeResult(source));
}

describe("install --track", () => {
	it("forwards the mode to core, and defaults to tag", async () => {
		const fake = mockInstall();
		expect(await run(["install", "../sources/demo", "--track", "branch"], pipe().io, command({ install: fake }))).toBe(
			0,
		);
		expect(await run(["install", "../sources/demo"], pipe().io, command({ install: fake }))).toBe(0);
		expect(fake.mock.calls[0][1].track).toBe("branch");
		expect(fake.mock.calls[1][1].track).toBe("tag");
	});
});

describe("install from a local source", () => {
	it("installs a local ./ fixture without a trust prompt", async () => {
		const fake = terminal();
		expect(await run(["install", "../sources/demo"], fake.io, command())).toBe(ExitCode.Success);
		expect(fs.existsSync(path.join(installed("acme/demo"), "demo.lua"))).toBe(true);
		expect(select).not.toHaveBeenCalled();
		expect(fake.stdout()).toContain("acme/demo 1.0.0");
	});

	it("expands ~/ and resolves a relative local source against -C", async () => {
		fs.cpSync(path.join(FIXTURES, "demo"), path.join(root, "home", "demo"), { recursive: true });
		const fromHome = pipe();
		expect(await run(["install", "~/demo"], fromHome.io, command())).toBe(ExitCode.Success);
		fs.rmSync(path.join(project, "_extensions"), { recursive: true });

		const fromRoot = fakeIO({ env: env(), cwd: root });
		expect(await run(["-C", "project", "install", "../sources/demo"], fromRoot.io, command())).toBe(ExitCode.Success);
		expect(fs.existsSync(installed("acme/demo"))).toBe(true);
	});

	it.runIf(process.platform === "win32")("expands ~\\ on Windows", async () => {
		fs.cpSync(path.join(FIXTURES, "demo"), path.join(root, "home", "demo"), { recursive: true });
		expect(await run(["install", "~\\demo"], pipe().io, command())).toBe(ExitCode.Success);
		expect(fs.existsSync(installed("acme/demo"))).toBe(true);
	});

	it("a multi-extension source without a TTY needs --all or --extension, exit 3", async () => {
		const fake = pipe();
		expect(await run(["install", "../sources/multi"], fake.io, command())).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--all");
		expect(fs.existsSync(path.join(project, "_extensions"))).toBe(false);

		expect(await run(["install", "../sources/multi", "--extension", "acme/two"], pipe().io, command())).toBe(
			ExitCode.Success,
		);
		expect(fs.existsSync(installed("acme/two"))).toBe(true);
		expect(fs.existsSync(installed("acme/one"))).toBe(false);

		expect(await run(["install", "../sources/multi", "--all"], pipe().io, command())).toBe(ExitCode.Success);
		expect(fs.existsSync(installed("acme/one"))).toBe(true);
	});

	it("--extension that a single-extension source lacks fails before anything is written", async () => {
		for (const args of [[], ["--json"]]) {
			const fake = pipe();
			const code = await run(["install", "../sources/demo", "--extension", "other/thing", ...args], fake.io, command());
			expect(code).toBe(ExitCode.Error);
			expect(fake.stderr()).toContain(args.length > 0 ? "EXTENSION_NOT_FOUND" : "other/thing");
			expect(fake.stdout()).toBe("");
			expect(fs.existsSync(path.join(project, "_extensions"))).toBe(false);
		}
		expect(await run(["install", "../sources/demo", "--extension", "demo"], pipe().io, command())).toBe(0);
		expect(fs.existsSync(installed("acme/demo"))).toBe(true);
	});

	it("--force reinstalls an edited copy at the same version", async () => {
		await run(["install", "../sources/demo"], pipe().io, command());
		fs.writeFileSync(path.join(installed("acme/demo"), "demo.lua"), "-- edited\n");
		expect(await run(["install", "../sources/demo", "--force"], pipe().io, command())).toBe(ExitCode.Success);
		expect(fs.readFileSync(path.join(installed("acme/demo"), "demo.lua"), "utf8")).toBe("return {}\n");
	});

	it("add is an alias of install", async () => {
		expect(await run(["add", "../sources/demo"], pipe().io, command())).toBe(ExitCode.Success);
		expect(fs.existsSync(installed("acme/demo"))).toBe(true);
	});

	it("a same-version install reports unchanged", async () => {
		await run(["install", "../sources/demo"], pipe().io, command());
		const fake = pipe();
		expect(await run(["install", "../sources/demo", "--json"], fake.io, command())).toBe(ExitCode.Success);
		const result = JSON.parse(fake.stdout());
		expect(result.installed[0].extensions[0]).toMatchObject({ id: "acme/demo", version: "1.0.0", unchanged: true });
	});

	it("reports the installed path with forward slashes on every platform", async () => {
		const fake = pipe();
		expect(await run(["install", "../sources/demo", "--json"], fake.io, command())).toBe(ExitCode.Success);
		expect(JSON.parse(fake.stdout()).installed[0].extensions[0].path).toBe("_extensions/acme/demo");
	});
});

describe("local edits", () => {
	beforeEach(async () => {
		expect(await run(["install", "../sources/demo"], pipe().io, command())).toBe(ExitCode.Success);
		fs.writeFileSync(path.join(installed("acme/demo"), "demo.lua"), "-- edited\n");
		bumpVersion("demo", "acme/demo");
	});

	it("an edited installed extension without a TTY exits 3 and lists its files", async () => {
		const fake = pipe();
		expect(await run(["install", "../sources/demo"], fake.io, command())).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("demo.lua (modified)");
		expect(fake.stderr()).toContain("--force");
		expect(fs.readFileSync(path.join(installed("acme/demo"), "demo.lua"), "utf8")).toBe("-- edited\n");
	});

	it("an edited extension asks before it replaces the copy in a terminal", async () => {
		const fake = terminal();
		const code = await run(["install", "../sources/demo"], fake.io, command());
		expect(fake.stderr()).toContain("demo.lua (modified)");
		expect(code).toBe(ExitCode.Success);
		expect(confirm).toHaveBeenCalledWith(
			expect.objectContaining({ message: expect.stringContaining("edited") }),
			expect.anything(),
		);
		expect(fs.readFileSync(path.join(installed("acme/demo"), "demo.lua"), "utf8")).toBe("return {}\n");
	});

	it("asks through the core callback, so core installs once", async () => {
		const edits = [{ path: "demo.lua", change: "modified" as const }];
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			expect(await options.confirmLocalEdits?.([{ id: { owner: "acme", name: "demo" }, edits }])).toBe(true);
			return fakeResult(source);
		});
		const io = terminal();
		expect(await run(["install", "../sources/demo"], io.io, command({ install: fake }))).toBe(ExitCode.Success);
		expect(fake).toHaveBeenCalledTimes(1);
		expect(fake.mock.calls[0][1].force).toBe(false);
		expect(io.stderr()).toContain("demo.lua (modified)");
		expect(confirm).toHaveBeenCalledWith(
			expect.objectContaining({ message: expect.stringContaining("Replace the edited copy") }),
			expect.anything(),
		);
	});

	it("the replacement prompts default to no, and the install prompt does not", async () => {
		const edits = [{ path: "demo.lua", change: "modified" as const }];
		const extension = { id: { owner: "acme", name: "demo" } } as never;
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			await options.confirmLocalEdits?.([{ id: { owner: "acme", name: "demo" }, edits }]);
			await options.confirmOverwrite?.(extension);
			return fakeResult(source);
		});
		expect(await run(["install", "../sources/demo"], terminal().io, command({ install: fake }))).toBe(0);
		const prompts = vi.mocked(confirm).mock.calls.map((call) => call[0]);
		expect(prompts).toHaveLength(3);
		expect(prompts[0]).not.toHaveProperty("default");
		expect(prompts[1]).toMatchObject({ message: expect.stringContaining("edited copy"), default: false });
		expect(prompts[2]).toMatchObject({ message: expect.stringContaining("Replace the installed"), default: false });
	});

	it("a refused replacement cancels the install and exits 1", async () => {
		// The first question confirms the install, the second one is the replacement.
		vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const edits = [{ path: "demo.lua", change: "modified" as const }];
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			await options.confirmLocalEdits?.([{ id: { owner: "acme", name: "demo" }, edits }]);
			return fakeResult(source);
		});
		const io = terminal();
		expect(await run(["install", "../sources/demo"], io.io, command({ install: fake }))).toBe(ExitCode.Error);
		expect(fake).toHaveBeenCalledTimes(1);
		expect(io.stderr()).toContain("Installation cancelled.");
	});

	it("without a terminal the callback stops the run with exit 3 and names --force", async () => {
		const edits = [{ path: "demo.lua", change: "modified" as const }];
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			await options.confirmLocalEdits?.([{ id: { owner: "acme", name: "demo" }, edits }]);
			return fakeResult(source);
		});
		const io = pipe();
		expect(await run(["install", "../sources/demo"], io.io, command({ install: fake }))).toBe(ExitCode.InputNeeded);
		expect(io.stderr()).toContain("--force");
	});

	it("lists every edited extension in one warning and asks once", async () => {
		const edited = [
			{ id: { owner: "acme", name: "demo" }, edits: [{ path: "demo.lua", change: "modified" as const }] },
			{ id: { owner: "acme", name: "other" }, edits: [{ path: "other.lua", change: "deleted" as const }] },
		];
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			expect(await options.confirmLocalEdits?.(edited)).toBe(true);
			return fakeResult(source);
		});
		vi.mocked(confirm).mockClear();
		const io = terminal();
		expect(await run(["install", "../sources/demo"], io.io, command({ install: fake }))).toBe(ExitCode.Success);
		expect(io.stderr()).toContain("acme/demo has local changes: demo.lua (modified).");
		expect(io.stderr()).toContain("acme/other has local changes: other.lua (deleted).");
		const replaceQuestions = vi
			.mocked(confirm)
			.mock.calls.filter(([question]) => question.message.includes("Replace the edited"));
		expect(replaceQuestions).toHaveLength(1);
		expect(replaceQuestions[0][0].message).toContain("Replace the edited copies");
	});

	it("without a terminal names every edited extension and --force", async () => {
		const edited = [
			{ id: { owner: "acme", name: "demo" }, edits: [{ path: "demo.lua", change: "modified" as const }] },
			{ id: { owner: "acme", name: "other" }, edits: [{ path: "other.lua", change: "deleted" as const }] },
		];
		const fake = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			await options.confirmLocalEdits?.(edited);
			return fakeResult(source);
		});
		const io = pipe();
		expect(await run(["install", "../sources/demo"], io.io, command({ install: fake }))).toBe(ExitCode.InputNeeded);
		expect(io.stderr()).toContain("acme/demo (demo.lua (modified)); acme/other (other.lua (deleted))");
		expect(io.stderr()).toContain("--force");
	});

	it("--force replaces an edited extension and reinstalls the same version", async () => {
		expect(await run(["install", "../sources/demo", "--force"], pipe().io, command())).toBe(ExitCode.Success);
		expect(fs.readFileSync(path.join(installed("acme/demo"), "demo.lua"), "utf8")).toBe("return {}\n");
	});
});

describe("one edited extension in a multi-extension selection", () => {
	it("leaves the project untouched", async () => {
		await run(["install", "../sources/multi", "--extension", "acme/one"], pipe().io, command());
		fs.writeFileSync(path.join(installed("acme/one"), "one.lua"), "-- edited\n");
		bumpVersion("multi", "acme/one");
		const fake = pipe();
		expect(await run(["install", "../sources/multi", "--all"], fake.io, command())).toBe(ExitCode.InputNeeded);
		expect(fs.existsSync(installed("acme/two"))).toBe(false);
		expect(fs.readFileSync(path.join(installed("acme/one"), "one.lua"), "utf8")).toBe("-- edited\n");
	});
});

describe("trust", () => {
	it("refuses an untrusted GitHub author without a TTY and names --trust, exit 3", async () => {
		const install = mockInstall();
		const fake = pipe();
		expect(await run(["install", "acme/remote"], fake.io, command({ install }))).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--trust");
		expect(install).not.toHaveBeenCalled();
	});

	it("--trust installs without saving the author", async () => {
		const install = mockInstall();
		expect(await run(["install", "acme/remote", "--trust"], pipe().io, command({ install }))).toBe(ExitCode.Success);
		expect(install).toHaveBeenCalledTimes(1);
		expect(fs.existsSync(path.join(configDir, "trusted-authors.yml"))).toBe(false);
	});

	it('"always" saves the author to trusted-authors.yml', async () => {
		vi.mocked(select).mockResolvedValue("always");
		const install = mockInstall();
		expect(await run(["install", "acme/remote", "--yes"], terminal().io, command({ install }))).toBe(ExitCode.Success);
		expect(fs.readFileSync(path.join(configDir, "trusted-authors.yml"), "utf8")).toContain("acme");

		const again = pipe();
		expect(await run(["install", "acme/remote"], again.io, command({ install }))).toBe(ExitCode.Success);
	});

	it("--yes does not imply --trust", async () => {
		const install = mockInstall();
		const fake = pipe();
		expect(await run(["install", "acme/remote", "--yes"], fake.io, command({ install }))).toBe(ExitCode.InputNeeded);
		expect(install).not.toHaveBeenCalled();
	});

	it("a github.com URL is keyed on its owner, and a plain host is never offered always", async () => {
		const trust = vi.fn(async () => "once" as const);
		const decider: Decider = { confirm: vi.fn(), select: vi.fn(), trust };
		const ctx = { decider, trustFlag: false, configDir };

		await ensureTrusted({ type: "url", url: "https://github.com/acme/demo/archive/v1.zip" }, { ...ctx, trusted: [] });
		expect(trust).toHaveBeenLastCalledWith("acme", { always: true });

		await ensureTrusted(
			{ type: "url", url: "https://raw.githubusercontent.com/acme/demo/main/x.zip" },
			{ ...ctx, trusted: [] },
		);
		expect(trust).toHaveBeenLastCalledWith("acme", { always: true });

		await ensureTrusted({ type: "url", url: "https://example.com/files/x.zip" }, { ...ctx, trusted: [] });
		expect(trust).toHaveBeenLastCalledWith("example.com", { always: false });

		await ensureTrusted({ type: "url", url: "https://example.com/files/x.zip" }, { ...ctx, trusted: ["Example.COM"] });
		expect(trust).toHaveBeenCalledTimes(4);

		await ensureTrusted(
			{ type: "url", url: "https://example.com/files/x.zip" },
			{ ...ctx, trusted: ["host:Example.COM"] },
		);
		expect(trust).toHaveBeenCalledTimes(4);
	});

	it("a trusted GitHub owner does not trust a host of the same name, and a host is asked once per run", async () => {
		const trust = vi.fn(async () => "once" as const);
		const decider: Decider = { confirm: vi.fn(), select: vi.fn(), trust };
		const trusted = ["acme"];
		const ctx = { decider, trustFlag: false, configDir, trusted };

		await ensureTrusted({ type: "url", url: "https://acme/files/x.zip" }, ctx);
		expect(trust).toHaveBeenCalledTimes(1);

		await ensureTrusted({ type: "url", url: "https://acme/files/y.zip" }, ctx);
		expect(trust).toHaveBeenCalledTimes(1);
	});

	it("asks once for two sources of one author in a run", async () => {
		const install = mockInstall();
		const fake = terminal();
		expect(await run(["install", "acme/one", "acme/two"], fake.io, command({ install }))).toBe(0);
		expect(select).toHaveBeenCalledTimes(1);
		expect(install).toHaveBeenCalledTimes(2);
	});

	it('"no" cancels the installation', async () => {
		vi.mocked(select).mockResolvedValue("no");
		const install = mockInstall();
		const fake = terminal();
		expect(await run(["install", "acme/remote"], fake.io, command({ install }))).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("Installation cancelled.");
		expect(install).not.toHaveBeenCalled();
	});
});

describe("progress", () => {
	it("prints one line for each phase, not each download chunk", async () => {
		const install = vi.fn(async (source: InstallSource, options: InstallOptions) => {
			options.onProgress?.({ phase: "resolving", message: "Resolving extension source..." });
			options.onProgress?.({ phase: "downloading", message: "Downloading acme/remote@v2.0.0..." });
			options.onProgress?.({ phase: "downloading", message: "Downloading... 1.0 KB" });
			options.onProgress?.({ phase: "downloading", message: "Downloading... 2.0 KB" });
			options.onProgress?.({ phase: "installing", message: "Installing extension..." });
			return fakeResult(source);
		});
		const fake = pipe();
		expect(await run(["install", "acme/remote", "--trust"], fake.io, command({ install }))).toBe(ExitCode.Success);
		expect(fake.stderr().trim().split("\n")).toEqual([
			"Resolving extension source...",
			"Downloading acme/remote@v2.0.0...",
			"Installing extension...",
		]);
	});
});

describe("several sources", () => {
	it("two sources where one fails exit 4 and the JSON lists both", async () => {
		const fake = pipe();
		expect(await run(["install", "../sources/demo", "../sources/missing", "--json"], fake.io, command())).toBe(
			ExitCode.PartialFailure,
		);
		const result = JSON.parse(fake.stdout());
		expect(result.installed).toHaveLength(1);
		expect(result.installed[0].extensions[0].id).toBe("acme/demo");
		expect(result.failed).toEqual([
			{
				source: "../sources/missing",
				error: { code: expect.any(String), message: expect.stringContaining("not found") },
			},
		]);
	});
});

describe("Quarto check", () => {
	it("an extension with quarto-required installs with a warning when Quarto is not found", async () => {
		const fake = pipe();
		const quarto = vi.fn(async () => null);
		expect(await run(["install", "../sources/needs-quarto"], fake.io, command({ detectQuarto: () => quarto }))).toBe(
			ExitCode.Success,
		);
		expect(fake.stderr()).toContain("Quarto");
		expect(fs.existsSync(installed("acme/modern"))).toBe(true);
	});

	it("a satisfied quarto-required passes without a prompt", async () => {
		const fake = terminal();
		const quarto = vi.fn(async () => "1.8.25");
		expect(
			await run(["install", "../sources/needs-quarto", "--yes"], fake.io, command({ detectQuarto: () => quarto })),
		).toBe(ExitCode.Success);
		expect(confirm).not.toHaveBeenCalled();
	});

	it("a mismatch without a TTY exits 3 and names --ignore-quarto-version", async () => {
		const fake = pipe();
		const quarto = vi.fn(async () => "1.4.0");
		expect(await run(["install", "../sources/needs-quarto"], fake.io, command({ detectQuarto: () => quarto }))).toBe(
			ExitCode.InputNeeded,
		);
		expect(fake.stderr()).toContain("--ignore-quarto-version");
		expect(fs.existsSync(installed("acme/modern"))).toBe(false);
	});

	it("--ignore-quarto-version never runs quarto", async () => {
		const quarto = vi.fn(async () => "1.4.0");
		expect(
			await run(
				["install", "../sources/needs-quarto", "--ignore-quarto-version"],
				pipe().io,
				command({ detectQuarto: () => quarto }),
			),
		).toBe(ExitCode.Success);
		expect(quarto).not.toHaveBeenCalled();
	});
});

describe("install into an installed extension", () => {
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

	it("refuses to install into an installed extension, once and before any prompt", async () => {
		const parentDir = installedParent();
		const demo = path.join(root, "sources", "demo");
		const fake = fakeIO({ env: env(), cwd: parentDir, stdinIsTTY: true, stderrIsTTY: true });

		expect(await run(["install", demo, demo], fake.io, command())).toBe(ExitCode.Error);
		expect(confirm).not.toHaveBeenCalled();
		expect(select).not.toHaveBeenCalled();
		expect(fake.stderr().split("inside an installed extension")).toHaveLength(2);
		expect(fs.existsSync(path.join(parentDir, "_extensions"))).toBe(false);
	});

	it("reports the refusal code in JSON output", async () => {
		const parentDir = installedParent();
		const fake = fakeIO({ env: env(), cwd: parentDir });

		expect(await run(["install", path.join(root, "sources", "demo"), "--json"], fake.io, command())).toBe(
			ExitCode.Error,
		);
		expect(fake.stderr()).toContain("INSIDE_INSTALLED_EXTENSION");
	});
});
