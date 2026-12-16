import { describe, it, expect } from "vitest";
import {
	DEFAULT_UPDATE_POLICY,
	applyUpdatePolicy,
	installedSourceLocator,
	shouldApplyUpdate,
	type InstalledExtension,
	type UpdateInfo,
	type UpdatePolicy,
} from "../src/index.js";

function update(id: string, source: string, overrides: Partial<UpdateInfo> = {}): UpdateInfo {
	const [owner, name] = id.split("/");
	return {
		extension: {
			id: { owner, name },
			manifest: { title: name, version: "1.0.0", source },
		} as InstalledExtension,
		projectDir: "/project",
		currentVersion: "1.0.0",
		latestVersion: "1.0.1",
		latestRef: "v1.0.1",
		refKind: "tag",
		checkedOn: "github",
		releaseUrl: null,
		target: { source: { type: "github", owner, repo: name }, track: "tag" },
		...overrides,
	} as UpdateInfo;
}

function policy(overrides: Partial<UpdatePolicy>): UpdatePolicy {
	return { ...DEFAULT_UPDATE_POLICY, ...overrides };
}

const ids = (updates: UpdateInfo[]) => updates.map((entry) => `${entry.extension.id.owner}/${entry.extension.id.name}`);

describe("shouldApplyUpdate", () => {
	it("patch allows 1.2.0 to 1.2.1 only", () => {
		expect(shouldApplyUpdate("1.2.0", "1.2.1", "patch")).toBe(true);
		expect(shouldApplyUpdate("1.2.0", "1.3.0", "patch")).toBe(false);
		expect(shouldApplyUpdate("1.2.0", "2.0.0", "patch")).toBe(false);
	});

	it("minor allows v1.2.0 to v1.3.0 and refuses 2.0.0", () => {
		expect(shouldApplyUpdate("v1.2.0", "v1.3.0", "minor")).toBe(true);
		expect(shouldApplyUpdate("v1.2.0", "v1.2.1", "minor")).toBe(true);
		expect(shouldApplyUpdate("v1.2.0", "2.0.0", "minor")).toBe(false);
	});

	it("a version that is not semver applies only under all", () => {
		expect(shouldApplyUpdate("1.0", "1.1", "minor")).toBe(false);
		expect(shouldApplyUpdate("1.0", "1.1", "patch")).toBe(false);
		expect(shouldApplyUpdate("1.0", "1.1", "all")).toBe(true);
	});

	it("patch allows a later prerelease of the same version and its release", () => {
		expect(shouldApplyUpdate("1.2.0-rc.1", "1.2.0-rc.2", "patch")).toBe(true);
		expect(shouldApplyUpdate("v1.2.3-rc.1", "v1.2.3", "patch")).toBe(true);
		expect(shouldApplyUpdate("1.2.0-rc.1", "1.2.0", "patch")).toBe(true);
		expect(shouldApplyUpdate("1.0.0-rc.1", "1.0.0", "patch")).toBe(true);
		expect(shouldApplyUpdate("1.2.0", "1.2.1-rc.1", "patch")).toBe(true);
		expect(shouldApplyUpdate("1.2.0", "1.3.0-rc.1", "patch")).toBe(false);
		expect(shouldApplyUpdate("1.2.0", "1.3.0-rc.1", "minor")).toBe(true);
		expect(shouldApplyUpdate("1.2.0-rc.1", "1.2.0-rc.2", "minor")).toBe(true);
		expect(shouldApplyUpdate("1.2.0", "2.0.0-rc.1", "minor")).toBe(false);
	});
});

describe("applyUpdatePolicy", () => {
	it("minor refuses a commit update", () => {
		const commit = update("acme/x", "acme/x@abc1234", {
			currentVersion: "abc1234",
			latestVersion: "def5678",
			refKind: "commit",
		});

		const result = applyUpdatePolicy([commit], policy({ strategy: "minor" }));

		expect(result.kept).toEqual([]);
		expect(result.skipped).toEqual([{ update: commit, reason: "strategy" }]);
	});

	it("all allows a commit update", () => {
		const commit = update("acme/x", "acme/x@abc1234", { refKind: "commit" });

		expect(applyUpdatePolicy([commit], policy({ strategy: "all" })).kept).toEqual([commit]);
	});

	it("exclude wins over include", () => {
		const result = applyUpdatePolicy(
			[update("acme/x", "acme/x@v1.0.0")],
			policy({ include: ["acme/x"], exclude: ["acme/x"] }),
		);

		expect(result.kept).toEqual([]);
		expect(result.skipped.map((entry) => entry.reason)).toEqual(["excluded"]);
	});

	it("include limits to the listed ids", () => {
		const result = applyUpdatePolicy(
			[update("acme/x", "acme/x@v1.0.0"), update("acme/y", "acme/y@v1.0.0")],
			policy({ include: ["ACME/X"] }),
		);

		expect(ids(result.kept)).toEqual(["acme/x"]);
		expect(ids(result.skipped.map((entry) => entry.update))).toEqual(["acme/y"]);
	});

	it("include matches the source repository, not only the installed id", () => {
		const result = applyUpdatePolicy(
			[update("mcanouil/iconify", "mcanouil/quarto-iconify@v1.0.0")],
			policy({ include: ["mcanouil/quarto-iconify"] }),
		);

		expect(ids(result.kept)).toEqual(["mcanouil/iconify"]);
	});

	it("matches the repository of a source with a subdirectory", () => {
		const result = applyUpdatePolicy(
			[update("acme/inner", "acme/monorepo/extensions/inner@v1.0.0")],
			policy({ exclude: ["acme/monorepo"] }),
		);

		expect(result.kept).toEqual([]);
	});

	it("matches the full source of a subdirectory install", () => {
		const result = applyUpdatePolicy(
			[update("acme/inner", "acme/monorepo/extensions/inner@v1.0.0")],
			policy({ exclude: ["Acme/Monorepo/extensions/inner/"] }),
		);

		expect(result.kept).toEqual([]);
	});

	it("a name without a slash matches under any owner", () => {
		const result = applyUpdatePolicy(
			[
				update("mcanouil/iconify", "mcanouil/quarto-iconify@v1.0.0"),
				update("other/iconify", "other/quarto-iconify@v1.0.0"),
				update("acme/y", "acme/y@v1.0.0"),
			],
			policy({ exclude: ["quarto-iconify"] }),
		);

		expect(ids(result.kept)).toEqual(["acme/y"]);
	});

	it("skipped entries carry their reason", () => {
		const major = update("acme/major", "acme/major@v1.0.0", { latestVersion: "2.0.0" });
		const excluded = update("acme/excluded", "acme/excluded@v1.0.0");
		const other = update("acme/other", "acme/other@v1.0.0");
		const kept = update("acme/kept", "acme/kept@v1.0.0");

		const result = applyUpdatePolicy(
			[major, excluded, other, kept],
			policy({ strategy: "minor", include: ["acme/major", "acme/excluded", "acme/kept"], exclude: ["acme/excluded"] }),
		);

		expect(result.kept).toEqual([kept]);
		expect(result.skipped).toEqual([
			{ update: major, reason: "strategy" },
			{ update: excluded, reason: "excluded" },
			{ update: other, reason: "not-included" },
		]);
	});
});

describe("installedSourceLocator", () => {
	function installed(source?: string): InstalledExtension {
		return {
			id: { owner: "acme", name: "iconify" },
			manifest: { title: "iconify", version: "1.0.0", source },
		} as InstalledExtension;
	}

	it("lower-cases the repository and drops the version suffix", () => {
		expect(installedSourceLocator(installed("Acme/Quarto-Iconify@v1.0.0"))).toMatchObject({
			owner: "acme",
			repo: "quarto-iconify",
		});
	});

	it("returns null without a source", () => {
		expect(installedSourceLocator(installed())).toBeNull();
	});

	it("returns null for a local path source", () => {
		expect(installedSourceLocator(installed("/home/user/extensions/iconify"))).toBeNull();
	});
});
