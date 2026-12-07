import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { confirm } from "@inquirer/prompts";
import {
	discoverInstalledExtensions,
	formatExtensionId,
	isSameExtensionId,
	parseInstallSource,
	type InstalledExtension,
	type UpdateCheckOptions,
	type UpdateCheckResult,
	type UpdateInfo,
	type UpdateOptions,
	type UpdateResult,
} from "@quarto-wizard/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUpdateCommand, type UpdateDeps } from "../../src/commands/update";
import { ExitCode } from "../../src/exitCodes";
import type { CliIO } from "../../src/io";
import type { Interrupt } from "../../src/interrupt";
import { run } from "../../src/main";
import { fakeIO } from "../helpers";

vi.mock("@inquirer/prompts", () => ({
	confirm: vi.fn(async () => true),
	checkbox: vi.fn(async () => []),
	select: vi.fn(async () => "once"),
}));

let root: string;
let project: string;

function writeExtension(base: string, id: string, version: string, source?: string): string {
	const dir = path.join(base, "_extensions", ...id.split("/"));
	fs.mkdirSync(dir, { recursive: true });
	const sourceLine = source === undefined ? "" : `source: ${source}\n`;
	fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${id}\nauthor: A\nversion: ${version}\n${sourceLine}`);
	return dir;
}

function manifestVersion(base: string, id: string): string {
	const text = fs.readFileSync(path.join(base, "_extensions", ...id.split("/"), "_extension.yml"), "utf8");
	return /version: (\S+)/.exec(text)![1];
}

function makeProject(dir: string): string {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "_quarto.yml"), "project:\n  type: default\n");
	return dir;
}

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qw-update-")));
	project = makeProject(path.join(root, "project"));
	vi.mocked(confirm).mockReset().mockResolvedValue(true);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	return { XDG_CONFIG_HOME: path.join(root, "xdg"), PATH: "", ...extra };
}

function pipe(cwd = project, extra: Partial<CliIO> = {}) {
	return fakeIO({ env: env(), cwd, ...extra });
}

function terminal(cwd = project) {
	return fakeIO({ env: env(), cwd, stdinIsTTY: true, stderrIsTTY: true });
}

type Extra = Partial<UpdateCheckResult> | ((dirs: string[]) => Partial<UpdateCheckResult>);

function toUpdate(extension: InstalledExtension, dir: string, latest: string): UpdateInfo {
	const base = extension.manifest.source!.split("@")[0];
	return {
		extension,
		projectDir: dir,
		currentVersion: extension.manifest.version!,
		latestVersion: latest,
		latestRef: `v${latest}`,
		refKind: "tag",
		checkedOn: "github",
		releaseUrl: `https://github.com/${base}/releases/tag/v${latest}`,
		target: { source: parseInstallSource(`${base}@v${latest}`), track: "tag" },
	};
}

/** A core check that offers `latest[id]` for each installed extension with a source. */
function fakeCheck(latest: Record<string, string>, extra: Extra = {}) {
	return vi.fn(async (options: UpdateCheckOptions): Promise<UpdateCheckResult> => {
		const updates: UpdateInfo[] = [];
		for (const dir of options.projectDirs) {
			const installed = await discoverInstalledExtensions(dir);
			updates.push(
				...installed
					.filter((extension) => extension.manifest.source && latest[formatExtensionId(extension.id)])
					.filter((extension) => !options.filter || options.filter(extension))
					.filter((extension) => !options.extension || isSameExtensionId(extension.id, options.extension))
					.map((extension) => toUpdate(extension, dir, latest[formatExtensionId(extension.id)])),
			);
		}
		return {
			checkedOn: "github",
			updates,
			repositoryFailures: [],
			extensionFailures: [],
			...(typeof extra === "function" ? extra(options.projectDirs) : extra),
		};
	});
}

interface ApplyBehaviour {
	fail?: string[];
	edited?: string[];
	/** Extensions whose new manifest has quarto-required >=99.0.0, checked as core does. */
	needsQuarto?: string[];
	before?: (options: UpdateOptions) => void;
}

/** A core apply that writes the new version into the manifest. */
function fakeApply(behaviour: ApplyBehaviour = {}) {
	return vi.fn(async (updates: UpdateInfo[], options: UpdateOptions): Promise<UpdateResult> => {
		behaviour.before?.(options);
		const result: UpdateResult = { updated: [], skipped: [], failed: [] };
		for (const update of updates) {
			const id = formatExtensionId(update.extension.id);
			if (behaviour.fail?.includes(id)) {
				result.failed.push({ extension: update.extension, error: "download failed" });
				continue;
			}
			if (
				behaviour.needsQuarto?.includes(id) &&
				options.validateQuartoVersion &&
				!(await options.validateQuartoVersion(">=99.0.0", update.extension.manifest))
			) {
				result.skipped.push({ extension: update.extension, reason: "quarto-version" });
				continue;
			}
			if (behaviour.edited?.includes(id)) {
				result.skipped.push({
					extension: update.extension,
					reason: "local-edits",
					edits: [{ path: "filter.lua", change: "modified" }],
				});
				continue;
			}
			const file = path.join(update.extension.directory, "_extension.yml");
			fs.writeFileSync(
				file,
				fs.readFileSync(file, "utf8").replace(`version: ${update.currentVersion}`, `version: ${update.latestVersion}`),
			);
			result.updated.push({
				extension: update.extension,
				previousVersion: update.currentVersion,
				newVersion: update.latestVersion,
			});
		}
		return result;
	});
}

function command(deps: Partial<UpdateDeps>) {
	return {
		update: createUpdateCommand({
			fetchRegistry: vi.fn(async () => ({})),
			...deps,
		}),
	};
}

function json(text: string) {
	return JSON.parse(text);
}

describe("update: which projects", () => {
	it("acts on the project only, not on projects below it", async () => {
		writeExtension(project, "acme/top", "1.0.0", "acme/quarto-top@v1.0.0");
		const below = makeProject(path.join(project, "sub"));
		writeExtension(below, "acme/below", "1.0.0", "acme/quarto-below@v1.0.0");
		const check = fakeCheck({ "acme/top": "1.1.0", "acme/below": "1.1.0" });
		const apply = fakeApply();
		expect(await run(["update"], pipe().io, command({ checkForUpdates: check, applyUpdates: apply }))).toBe(0);
		expect(check).toHaveBeenCalledTimes(1);
		expect(manifestVersion(project, "acme/top")).toBe("1.1.0");
		expect(manifestVersion(below, "acme/below")).toBe("1.0.0");
	});

	it("ignores update.directories", async () => {
		writeExtension(project, "acme/top", "1.0.0", "acme/quarto-top@v1.0.0");
		const other = path.join(project, "examples");
		writeExtension(other, "acme/other", "1.0.0", "acme/quarto-other@v1.0.0");
		fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), "update:\n  directories: [examples]\n");
		const check = fakeCheck({ "acme/top": "1.1.0", "acme/other": "1.1.0" });
		expect(await run(["update"], pipe().io, command({ checkForUpdates: check, applyUpdates: fakeApply() }))).toBe(0);
		expect(check.mock.calls.map((call) => call[0].projectDirs)).toEqual([[project]]);
	});

	it("-r makes one check for every project", async () => {
		const dirs = ["a", "b", "c"].map((name) => path.join(root, name));
		for (const dir of dirs) {
			writeExtension(dir, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		}
		const check = fakeCheck({});
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command({ checkForUpdates: check }))).toBe(0);
		expect(check).toHaveBeenCalledTimes(1);
		expect(check.mock.calls[0][0].projectDirs).toEqual(dirs);
	});

	it("-r walks the tree and prunes node_modules and _site", async () => {
		const a = path.join(root, "a");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(path.join(root, "node_modules", "x"), "acme/hidden", "1.0.0", "acme/quarto-hidden@v1.0.0");
		writeExtension(path.join(root, "a", "_site"), "acme/built", "1.0.0", "acme/quarto-built@v1.0.0");
		const check = fakeCheck({});
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command({ checkForUpdates: check }))).toBe(0);
		expect(check.mock.calls.map((call) => call[0].projectDirs[0])).toEqual([a]);
	});

	it("-r labels a nested project with forward slashes on every platform", async () => {
		writeExtension(path.join(root, "one", "two"), "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const fake = pipe(root);
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: fakeApply() };
		expect(await run(["update", "-r", "--yes"], fake.io, command(deps))).toBe(0);
		expect(fake.stdout()).toContain("one/two: acme/one 1.0.0 -> 1.1.0 (updated)");
	});

	it("-r finds a project four levels down", async () => {
		const deep = path.join(root, "one", "two", "three", "four");
		writeExtension(deep, "acme/deep", "1.0.0", "acme/quarto-deep@v1.0.0");
		const fake = pipe(root);
		expect(
			await run(["update", "-r", "--dry-run", "--json"], fake.io, command({ checkForUpdates: fakeCheck({}) })),
		).toBe(0);
		expect(json(fake.stdout()).projects.map((each: { dir: string }) => each.dir)).toEqual([deep]);
	});

	it("-r skips an embedded extension of an installed parent", async () => {
		const parent = writeExtension(project, "acme/parent", "1.0.0", "acme/quarto-parent@v1.0.0");
		writeExtension(parent, "acme/child", "1.0.0", "acme/quarto-child@v1.0.0");
		const check = fakeCheck({});
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command({ checkForUpdates: check }))).toBe(0);
		expect(check.mock.calls.map((call) => call[0].projectDirs[0])).toEqual([project]);
	});

	it("a directory argument sets where the walk starts, relative to -C", async () => {
		const a = path.join(root, "work", "a");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = fakeCheck({});
		const fake = fakeIO({ env: env(), cwd: os.tmpdir() });
		expect(await run(["-C", root, "update", "-r", "work", "--yes"], fake.io, command({ checkForUpdates: check }))).toBe(
			0,
		);
		expect(check.mock.calls.map((call) => call[0].projectDirs[0])).toEqual([a]);
		expect(fake.stdout()).toContain("1 project");
	});

	it("a directory argument without -r acts on that directory, not on the enclosing project", async () => {
		writeExtension(project, "acme/top", "1.0.0", "acme/quarto-top@v1.0.0");
		const examples = path.join(project, "examples");
		writeExtension(examples, "acme/ex", "1.0.0", "acme/quarto-ex@v1.0.0");
		const check = fakeCheck({});
		expect(await run(["update", "examples"], pipe().io, command({ checkForUpdates: check }))).toBe(0);
		expect(check.mock.calls.map((call) => call[0].projectDirs)).toEqual([[examples]]);
	});

	it("a directory argument that does not exist is a bad argument: exit 2", async () => {
		writeExtension(project, "acme/top", "1.0.0", "acme/quarto-top@v1.0.0");
		const check = fakeCheck({});
		const fake = pipe();
		expect(await run(["update", "exmaples"], fake.io, command({ checkForUpdates: check }))).toBe(ExitCode.Usage);
		expect(fake.stderr()).toContain("exmaples");
		expect(check).not.toHaveBeenCalled();
	});

	it("a folder with no installed extensions is an error", async () => {
		const fake = pipe();
		expect(await run(["update"], fake.io, command({ checkForUpdates: fakeCheck({}) }))).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("No installed extensions");
	});
});

describe("update: Quarto check", () => {
	function setup() {
		writeExtension(project, "acme/top", "1.0.0", "acme/quarto-top@v1.0.0");
		const quarto = vi.fn(async () => "1.4.0");
		const deps = {
			checkForUpdates: fakeCheck({ "acme/top": "1.1.0" }),
			applyUpdates: fakeApply({ needsQuarto: ["acme/top"] }),
			detectQuarto: () => quarto,
		};
		return { quarto, deps };
	}

	it("a mismatch without a TTY exits 3, names --ignore-quarto-version and writes nothing", async () => {
		const { deps } = setup();
		const fake = pipe();
		expect(await run(["update", "--yes"], fake.io, command(deps))).toBe(ExitCode.InputNeeded);
		expect(fake.stderr()).toContain("--ignore-quarto-version");
		expect(manifestVersion(project, "acme/top")).toBe("1.0.0");
	});

	it("--ignore-quarto-version updates and never runs quarto", async () => {
		const { quarto, deps } = setup();
		expect(await run(["update", "--yes", "--ignore-quarto-version"], pipe().io, command(deps))).toBe(0);
		expect(quarto).not.toHaveBeenCalled();
		expect(manifestVersion(project, "acme/top")).toBe("1.1.0");
	});

	it("asks in a terminal, and a refusal skips the update", async () => {
		const { deps } = setup();
		vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const fake = terminal();
		expect(await run(["update"], fake.io, command(deps))).toBe(0);
		expect(vi.mocked(confirm).mock.calls[1][0].message).toContain(">=99.0.0");
		expect(fake.stdout()).toContain("acme/top skipped: Quarto does not satisfy quarto-required");
		expect(manifestVersion(project, "acme/top")).toBe("1.0.0");
	});
});

describe("update: decisions", () => {
	it("-r without a TTY and without --yes exits 3 and changes nothing", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = fakeCheck({ "acme/one": "1.1.0" });
		const apply = fakeApply();
		const fake = pipe(root);
		expect(await run(["update", "-r"], fake.io, command({ checkForUpdates: check, applyUpdates: apply }))).toBe(
			ExitCode.InputNeeded,
		);
		expect(fake.stderr()).toContain("--yes");
		expect(fake.stderr()).toContain("1 project");
		expect(check).not.toHaveBeenCalled();
		expect(apply).not.toHaveBeenCalled();
		expect(manifestVersion(project, "acme/one")).toBe("1.0.0");
	});

	it("a pty with CI=true never prompts and exits 3 on -r without --yes", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const fake = fakeIO({ env: env({ CI: "true" }), cwd: root, stdinIsTTY: true, stderrIsTTY: true });
		expect(await run(["update", "-r"], fake.io, command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }) }))).toBe(
			ExitCode.InputNeeded,
		);
		expect(confirm).not.toHaveBeenCalled();
	});

	it("a non-recursive run without a TTY applies without asking", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		expect(
			await run(
				["update"],
				pipe().io,
				command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: fakeApply() }),
			),
		).toBe(0);
		expect(manifestVersion(project, "acme/one")).toBe("1.1.0");
	});

	it("asks once in a terminal with the plan, and a refusal changes nothing", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(project, "acme/two", "2.0.0", "acme/quarto-two@v2.0.0");
		vi.mocked(confirm).mockResolvedValueOnce(false);
		const apply = fakeApply();
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0", "acme/two": "2.0.1" }), applyUpdates: apply };
		expect(await run(["update"], terminal().io, command(deps))).toBe(ExitCode.Error);
		expect(confirm).toHaveBeenCalledTimes(1);
		const question = vi.mocked(confirm).mock.calls[0][0].message;
		expect(question).toContain("acme/one 1.0.0 -> 1.1.0");
		expect(question).toContain("Apply 2 updates?");
		expect(apply).not.toHaveBeenCalled();
	});

	it("--yes skips the question in a terminal", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: fakeApply() };
		expect(await run(["update", "--yes"], terminal().io, command(deps))).toBe(0);
		expect(confirm).not.toHaveBeenCalled();
	});
});

describe("update: exit codes", () => {
	it("--dry-run exits 10 when updates exist and 0 when none", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const apply = fakeApply();
		expect(
			await run(
				["update", "--dry-run"],
				pipe().io,
				command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: apply }),
			),
		).toBe(ExitCode.UpdatesAvailable);
		expect(apply).not.toHaveBeenCalled();
		expect(manifestVersion(project, "acme/one")).toBe("1.0.0");
		expect(await run(["update", "--dry-run"], pipe().io, command({ checkForUpdates: fakeCheck({}) }))).toBe(0);
	});

	it("--dry-run with updates and a failed check on another project exits 4", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck(
			{ "acme/one": "1.1.0" },
			{ repositoryFailures: [{ repository: "acme/quarto-two", message: "not found", projectDirs: [b] }] },
		);
		expect(await run(["update", "-r", "--dry-run"], pipe(root).io, command({ checkForUpdates: check }))).toBe(
			ExitCode.PartialFailure,
		);
	});

	it("a check failure that names its projects leaves the other projects applied", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck(
			{ "acme/one": "1.1.0" },
			{ checkFailure: { kind: "network", message: "HTTP 500", projectDirs: [b] } },
		);
		const fake = pipe(root);
		expect(
			await run(["update", "-r", "--yes"], fake.io, command({ checkForUpdates: check, applyUpdates: fakeApply() })),
		).toBe(ExitCode.PartialFailure);
		expect(manifestVersion(a, "acme/one")).toBe("1.1.0");
		expect(fake.stdout()).toContain("b: the update check failed (network): HTTP 500");
	});

	it("only the projects that fell back report the registry", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck(
			{},
			{ checkedOn: "registry", fallbackReason: { kind: "rate-limited", message: "limit", projectDirs: [b] } },
		);
		const fake = pipe(root);
		expect(await run(["update", "-r", "--dry-run", "--json"], fake.io, command({ checkForUpdates: check }))).toBe(0);
		const projects = json(fake.stdout()).projects;
		expect(projects.map((project: { checkedOn: string }) => project.checkedOn)).toEqual(["github", "registry"]);
		expect(projects[0].fallbackReason).toBeNull();
		expect(projects[1].fallbackReason).toMatchObject({ kind: "rate-limited", message: "limit" });
	});

	it("a check failure applies to every project of the run", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck(
			{ "acme/one": "1.1.0", "acme/two": "1.1.0" },
			{ checkFailure: { kind: "rate-limited", message: "limit" } },
		);
		const apply = fakeApply();
		const fake = pipe(root);
		const deps = { checkForUpdates: check, applyUpdates: apply };
		expect(await run(["update", "-r", "--yes", "--json"], fake.io, command(deps))).toBe(ExitCode.Error);
		expect(apply).not.toHaveBeenCalled();
		const kinds = json(fake.stdout()).projects.map(
			(each: { checkFailure: { kind: string } }) => each.checkFailure.kind,
		);
		expect(kinds).toEqual(["rate-limited", "rate-limited"]);
	});

	it("unchecked repositories are listed on each of their projects", async () => {
		const dirs = ["a", "b", "c"].map((name) => path.join(root, name));
		for (const dir of dirs) {
			writeExtension(dir, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		}
		const check = fakeCheck(
			{},
			{
				repositoryFailures: [{ repository: "acme/quarto-one", message: "not found", projectDirs: [dirs[0], dirs[1]] }],
			},
		);
		const fake = pipe(root);
		await run(["update", "-r", "--dry-run", "--json"], fake.io, command({ checkForUpdates: check }));
		const counts = json(fake.stdout()).projects.map((each: { unchecked: unknown[] }) => each.unchecked.length);
		expect(counts).toEqual([1, 1, 0]);
	});

	it("a single project whose check failed exits 1 and is not applied", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = fakeCheck({ "acme/one": "1.1.0" }, { checkFailure: { kind: "network", message: "offline" } });
		const apply = fakeApply();
		const fake = pipe();
		expect(await run(["update"], fake.io, command({ checkForUpdates: check, applyUpdates: apply }))).toBe(
			ExitCode.Error,
		);
		expect(apply).not.toHaveBeenCalled();
		expect(fake.stdout()).toContain("the update check failed (network): offline");
		expect(fake.stdout()).toContain("not applied, because the update check did not complete");
	});

	it("a check that throws is reported with kind error and exits 1", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = vi.fn(async (): Promise<UpdateCheckResult> => {
			throw new Error("manifest unreadable");
		});
		const fake = pipe();
		expect(await run(["update", "--json"], fake.io, command({ checkForUpdates: check }))).toBe(ExitCode.Error);
		expect(json(fake.stdout()).projects[0].checkFailure).toEqual({
			kind: "error",
			message: "manifest unreadable",
			resetAt: null,
		});
	});

	it("run from a subfolder, the lines are labelled with the project, not ..", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const posts = path.join(project, "posts");
		fs.mkdirSync(posts);
		const fake = pipe(posts);
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: fakeApply() };
		expect(await run(["update"], fake.io, command(deps))).toBe(0);
		expect(fake.stdout()).toContain(".: acme/one 1.0.0 -> 1.1.0 (updated)");
		expect(fake.stdout()).not.toContain("..:");
	});

	it("the summary counts the updates of a project whose check failed part way", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = fakeCheck({ "acme/one": "1.1.0" }, { checkFailure: { kind: "rate-limited", message: "limit" } });
		const fake = pipe();
		expect(await run(["update"], fake.io, command({ checkForUpdates: check, applyUpdates: fakeApply() }))).toBe(
			ExitCode.Error,
		);
		expect(fake.stdout()).toContain("1 project, 1 update available, 0 updated, 0 failed.");
	});

	it("every project failing exits 1", async () => {
		writeExtension(path.join(root, "a"), "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(path.join(root, "b"), "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck({}, { checkFailure: { kind: "unauthorised", message: "bad token" } });
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command({ checkForUpdates: check }))).toBe(
			ExitCode.Error,
		);
	});

	it("every write failing exits 1", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const deps = {
			checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }),
			applyUpdates: fakeApply({ fail: ["acme/one"] }),
		};
		const fake = pipe();
		expect(await run(["update"], fake.io, command(deps))).toBe(ExitCode.Error);
		expect(fake.stdout()).toContain("acme/one failed: download failed");
	});

	it("some projects failing and others updated exits 4", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const deps = {
			checkForUpdates: fakeCheck({ "acme/one": "1.1.0", "acme/two": "1.1.0" }),
			applyUpdates: fakeApply({ fail: ["acme/two"] }),
		};
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command(deps))).toBe(ExitCode.PartialFailure);
		expect(manifestVersion(a, "acme/one")).toBe("1.1.0");
	});

	it("unchecked repositories are listed and give 4 when something else updated", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(project, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck(
			{ "acme/one": "1.1.0" },
			{ repositoryFailures: [{ repository: "acme/quarto-two", message: "not found", projectDirs: [project] }] },
		);
		const plain = pipe();
		expect(await run(["update"], plain.io, command({ checkForUpdates: check, applyUpdates: fakeApply() }))).toBe(
			ExitCode.PartialFailure,
		);
		expect(plain.stdout()).toContain("acme/quarto-two not checked: not found");
		expect(manifestVersion(project, "acme/one")).toBe("1.1.0");
	});

	it("lists repository and extension failures in unchecked, each with its kind", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const broken = path.join(project, "_extensions", "acme", "broken");
		const check = fakeCheck(
			{},
			{
				repositoryFailures: [{ repository: "acme/quarto-two", message: "not found", projectDirs: [project] }],
				extensionFailures: [
					{ extension: "demo", projectDir: project, message: "ambiguous" },
					{
						extension: "acme/broken",
						projectDir: project,
						directory: broken,
						message: `The manifest in ${broken} cannot be read.`,
					},
				],
			},
		);

		const asJson = pipe();
		expect(await run(["update", "--json"], asJson.io, command({ checkForUpdates: check }))).toBe(
			ExitCode.PartialFailure,
		);
		expect(json(asJson.stdout()).projects[0].unchecked).toEqual([
			{ kind: "repository", repository: "acme/quarto-two", extension: null, directory: null, message: "not found" },
			{ kind: "extension", repository: null, extension: "demo", directory: null, message: "ambiguous" },
			{
				kind: "extension",
				repository: null,
				extension: "acme/broken",
				directory: broken,
				message: `The manifest in ${broken} cannot be read.`,
			},
		]);

		const plain = pipe();
		expect(await run(["update"], plain.io, command({ checkForUpdates: check }))).toBe(ExitCode.PartialFailure);
		expect(plain.stdout()).toContain("acme/quarto-two not checked: not found");
		expect(plain.stdout()).toContain("demo not checked: ambiguous");
		expect(plain.stdout()).toContain(`acme/broken not checked: The manifest in ${broken} cannot be read.`);
		expect(plain.stdout().split(broken)).toHaveLength(2);
	});

	it("a rate-limited check names the reset time", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const resetAt = new Date("2030-01-02T03:04:05Z");
		const check = fakeCheck({}, { checkFailure: { kind: "rate-limited", message: "rate limited", resetAt } });
		const plain = pipe();
		expect(await run(["update"], plain.io, command({ checkForUpdates: check }))).toBe(ExitCode.Error);
		expect(plain.stdout()).toContain("The limit resets at 2030-01-02T03:04:05.000Z.");

		const asJson = pipe();
		await run(["update", "--json"], asJson.io, command({ checkForUpdates: check }));
		expect(json(asJson.stdout()).projects[0].checkFailure).toEqual({
			kind: "rate-limited",
			message: "rate limited",
			resetAt: "2030-01-02T03:04:05.000Z",
		});
	});
});

describe("update: policy", () => {
	it("a project with strategy: patch skips a minor update and reports it as skipped", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), "update:\n  strategy: patch\n");
		const apply = fakeApply();
		const fake = pipe();
		expect(
			await run(
				["update", "--json"],
				fake.io,
				command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: apply }),
			),
		).toBe(0);
		expect(apply).not.toHaveBeenCalled();
		const report = json(fake.stdout()).projects[0];
		expect(report.updates).toEqual([]);
		expect(report.skipped).toEqual([{ id: "acme/one", reason: "strategy" }]);
		expect(report.configPath).toBe(path.join(project, ".quarto-wizard.yml"));
	});

	it("include matches the source repository", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(project, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), "update:\n  include: [acme/quarto-one]\n");
		const deps = {
			checkForUpdates: fakeCheck({ "acme/one": "1.1.0", "acme/two": "1.1.0" }),
			applyUpdates: fakeApply(),
		};
		expect(await run(["update"], pipe().io, command(deps))).toBe(0);
		expect(manifestVersion(project, "acme/one")).toBe("1.1.0");
		expect(manifestVersion(project, "acme/two")).toBe("1.0.0");
	});

	it("each project in -r uses its own .quarto-wizard.yml", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		fs.writeFileSync(path.join(a, ".quarto-wizard.yml"), "update:\n  strategy: patch\n");
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: fakeApply() };
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command(deps))).toBe(0);
		expect(manifestVersion(a, "acme/one")).toBe("1.0.0");
		expect(manifestVersion(b, "acme/one")).toBe("1.1.0");
	});

	it("an unreadable .quarto-wizard.yml fails the project and applies nothing", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), "update: [unclosed\n");
		const check = fakeCheck({});
		const apply = fakeApply();
		const fake = pipe();
		expect(await run(["update", "--yes"], fake.io, command({ checkForUpdates: check, applyUpdates: apply }))).toBe(
			ExitCode.Error,
		);
		expect(check).not.toHaveBeenCalled();
		expect(apply).not.toHaveBeenCalled();
		expect(fake.stderr()).toContain(".quarto-wizard.yml");
	});

	it("a strategy that cannot be used fails the project and applies nothing", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), "update:\n  strategy: Patch\n");
		const check = fakeCheck({});
		const apply = fakeApply();
		expect(await run(["update", "--yes"], pipe().io, command({ checkForUpdates: check, applyUpdates: apply }))).toBe(
			ExitCode.Error,
		);
		expect(apply).not.toHaveBeenCalled();
	});

	it("a broken project file does not stop the other projects", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		fs.writeFileSync(path.join(a, ".quarto-wizard.yml"), "update: [unclosed\n");
		const check = fakeCheck({ "acme/one": "1.1.0" });
		const deps = { checkForUpdates: check, applyUpdates: fakeApply() };
		expect(await run(["update", "-r", "--yes"], pipe(root).io, command(deps))).toBe(ExitCode.PartialFailure);
		expect(check.mock.calls.map((call) => call[0].projectDirs)).toEqual([[b]]);
		expect(manifestVersion(a, "acme/one")).toBe("1.0.0");
		expect(manifestVersion(b, "acme/one")).toBe("1.1.0");
	});
});

describe("update: sources", () => {
	it("--source quarto-iconify matches any owner", async () => {
		writeExtension(project, "mcanouil/iconify", "1.0.0", "mcanouil/quarto-iconify@v1.0.0");
		writeExtension(project, "other/iconify", "1.0.0", "other/quarto-iconify@v1.0.0");
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const check = fakeCheck({});
		expect(
			await run(["update", "--source", "quarto-iconify@v2.0.0"], pipe().io, command({ checkForUpdates: check })),
		).toBe(0);
		expect(check).toHaveBeenCalledTimes(1);
		const kept = (await discoverInstalledExtensions(project))
			.filter(check.mock.calls[0][0].filter!)
			.map((extension) => formatExtensionId(extension.id))
			.sort();
		expect(kept).toEqual(["mcanouil/iconify", "other/iconify"]);
	});

	it("--source checks only the projects with a match", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const check = fakeCheck({});
		const fake = pipe(root);
		const args = ["update", "-r", "--yes", "--source", "acme/quarto-two", "--json"];
		expect(await run(args, fake.io, command({ checkForUpdates: check }))).toBe(0);
		expect(check.mock.calls.map((call) => call[0].projectDirs)).toEqual([[b]]);
		expect(json(fake.stdout()).projects.map((each: { dir: string }) => each.dir)).toEqual([b]);
	});

	it("a --source that matches no installed extension is an error", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const fake = pipe();
		expect(await run(["update", "--source", "acme/one"], fake.io, command({ checkForUpdates: fakeCheck({}) }))).toBe(
			ExitCode.Error,
		);
		expect(fake.stderr()).toContain("acme/one");
	});

	it("a bad --source is a usage error", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		expect(await run(["update", "--source", "a/b/c"], pipe().io, command({ checkForUpdates: fakeCheck({}) }))).toBe(
			ExitCode.Usage,
		);
	});

	it("a subdirectory-installed extension is updated and keeps its subdirectory", async () => {
		writeExtension(project, "acme/a", "1.0.0", "acme/mono/ext-a@v1.0.0");
		const apply = fakeApply();
		expect(
			await run(
				["update", "--source", "acme/mono"],
				pipe().io,
				command({ checkForUpdates: fakeCheck({ "acme/a": "1.1.0" }), applyUpdates: apply }),
			),
		).toBe(0);
		expect(apply.mock.calls[0][0][0].target.source).toEqual(parseInstallSource("acme/mono/ext-a@v1.1.0"));
		expect(manifestVersion(project, "acme/a")).toBe("1.1.0");
	});

	it("--verbose lists extensions with no recorded source and names the token source", async () => {
		writeExtension(project, "acme/local", "1.0.0");
		const fake = fakeIO({ env: env({ GH_TOKEN: "secret" }), cwd: project });
		expect(await run(["update", "--verbose"], fake.io, command({ checkForUpdates: fakeCheck({}) }))).toBe(0);
		expect(fake.stdout()).toContain("acme/local skipped, no recorded source");
		expect(fake.stderr()).toContain("GH_TOKEN");
		expect(fake.stdout() + fake.stderr()).not.toContain("secret");
	});

	it("-r without a token warns once about the anonymous limit", async () => {
		writeExtension(path.join(root, "a"), "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(path.join(root, "b"), "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const fake = pipe(root);
		await run(["update", "-r", "--yes"], fake.io, command({ checkForUpdates: fakeCheck({}) }));
		expect(fake.stderr().match(/60 requests an hour/g)).toHaveLength(1);
	});

	it("--refresh fetches the registry once before the checks", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const fetchRegistry = vi.fn(async () => ({}));
		await run(["update", "--refresh"], pipe().io, command({ checkForUpdates: fakeCheck({}), fetchRegistry }));
		expect(fetchRegistry).toHaveBeenCalledTimes(1);
		expect(fetchRegistry.mock.calls[0]).toEqual([expect.objectContaining({ forceRefresh: true, allowStale: false })]);
	});
});

describe("update: results", () => {
	it("a locally edited extension is skipped with reason local-edits and its files in the JSON", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const deps = {
			checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }),
			applyUpdates: fakeApply({ edited: ["acme/one"] }),
		};
		const asJson = pipe();
		expect(await run(["update", "--json"], asJson.io, command(deps))).toBe(ExitCode.PartialFailure);
		const report = json(asJson.stdout()).projects[0];
		expect(report.skipped).toEqual([
			{ id: "acme/one", reason: "local-edits", edits: [{ path: "filter.lua", change: "modified" }] },
		]);
		expect(report.updates[0].applied).toBe(false);

		const plain = pipe();
		await run(["update"], plain.io, command(deps));
		expect(plain.stdout()).toContain("acme/one skipped: local edits in filter.lua (modified)");
	});

	it("the JSON of a dry run has applied: false and the fields above", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const fake = pipe();
		expect(
			await run(
				["update", "--dry-run", "--json"],
				fake.io,
				command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }) }),
			),
		).toBe(ExitCode.UpdatesAvailable);
		expect(json(fake.stdout())).toEqual({
			schemaVersion: 1,
			dryRun: true,
			tokenSource: "none",
			warnings: [],
			projects: [
				{
					dir: project,
					configPath: null,
					checkedOn: "github",
					checkFailure: null,
					fallbackReason: null,
					unchecked: [],
					updates: [
						{
							id: "acme/one",
							from: "1.0.0",
							to: "1.1.0",
							refKind: "tag",
							releaseUrl: "https://github.com/acme/quarto-one/releases/tag/v1.1.0",
							applied: false,
						},
					],
					skipped: [],
					failed: [],
				},
			],
		});
	});

	it("a closed stdout does not stop applyUpdates and the exit code is 0", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(project, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const fake = pipe();
		const apply = fakeApply({
			before: () => {
				const error = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
				fake.io.stdout.emit("error", error);
			},
		});
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0", "acme/two": "1.1.0" }), applyUpdates: apply };
		expect(await run(["update", "--yes"], fake.io, command(deps))).toBe(0);
		expect(manifestVersion(project, "acme/one")).toBe("1.1.0");
		expect(manifestVersion(project, "acme/two")).toBe("1.1.0");
		expect(fake.stdout()).toBe("");
	});
});

describe("update: interrupts", () => {
	function controllableInterrupt(events: string[] = []) {
		const controller = new AbortController();
		let code: number | null = null;
		const interrupt: Interrupt = {
			signal: controller.signal,
			arm: () => {
				events.push("arm");
			},
			exitCode: () => code,
		};
		return {
			interrupt,
			fire: (exitCode: number) => {
				code = exitCode;
				controller.abort();
			},
		};
	}

	it("installs the signal handlers after discovery, before the first check", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const events: string[] = [];
		const { interrupt } = controllableInterrupt(events);
		const check = fakeCheck({});
		check.mockImplementationOnce(async (options) => {
			events.push("check");
			expect(options.signal).toBe(interrupt.signal);
			return { checkedOn: "github", updates: [], repositoryFailures: [], extensionFailures: [] };
		});
		expect(await run(["update"], pipe(project, { interrupt }).io, command({ checkForUpdates: check }))).toBe(0);
		expect(events).toEqual(["arm", "check"]);
	});

	it("an aborted signal during applyUpdates returns 130", async () => {
		writeExtension(project, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		const { interrupt, fire } = controllableInterrupt();
		const apply = fakeApply({
			before: (options) => {
				fire(ExitCode.Interrupted);
				expect(options.signal?.aborted).toBe(true);
			},
		});
		const fake = pipe(project, { interrupt });
		expect(
			await run(
				["update"],
				fake.io,
				command({ checkForUpdates: fakeCheck({ "acme/one": "1.1.0" }), applyUpdates: apply }),
			),
		).toBe(ExitCode.Interrupted);
		expect(fake.stderr()).toContain("Interrupted.");
		expect(fake.stdout()).toContain("acme/one 1.0.0 -> 1.1.0 (updated)");
	});

	it("SIGTERM returns 143", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		writeExtension(a, "acme/one", "1.0.0", "acme/quarto-one@v1.0.0");
		writeExtension(b, "acme/two", "1.0.0", "acme/quarto-two@v1.0.0");
		const { interrupt, fire } = controllableInterrupt();
		const apply = fakeApply({ before: () => fire(ExitCode.Terminated) });
		const deps = { checkForUpdates: fakeCheck({ "acme/one": "1.1.0", "acme/two": "1.1.0" }), applyUpdates: apply };
		const fake = pipe(root, { interrupt });
		expect(await run(["update", "-r", "--yes", "--json"], fake.io, command(deps))).toBe(ExitCode.Terminated);
		expect(apply).toHaveBeenCalledTimes(1);
		const report = json(fake.stdout());
		expect(report.projects.map((each: { updates: { applied: boolean }[] }) => each.updates[0].applied)).toEqual([
			true,
			false,
		]);
		expect(report.warnings.join(" ")).toContain("Interrupted");
	});
});
