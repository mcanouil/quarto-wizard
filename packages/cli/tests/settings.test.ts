import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userConfigDir } from "../src/config/paths";
import { resolveSettings } from "../src/config/settings";
import { fakeIO } from "./helpers";

let root: string;
let configHome: string;
let project: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-settings-"));
	configHome = path.join(root, "xdg");
	project = path.join(root, "project");
	fs.mkdirSync(path.join(configHome, "quarto-wizard"), { recursive: true });
	fs.mkdirSync(project, { recursive: true });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function userFile(content: string): void {
	fs.writeFileSync(path.join(configHome, "quarto-wizard", "config.yml"), content);
}

function projectFile(content: string): void {
	fs.writeFileSync(path.join(project, ".quarto-wizard.yml"), content);
}

function settingsWith(env: NodeJS.ProcessEnv = {}, flags = {}) {
	const { io } = fakeIO({ env: { XDG_CONFIG_HOME: configHome, ...env } });
	return resolveSettings(io, project, flags);
}

describe("userConfigDir", () => {
	it("XDG_CONFIG_HOME wins on win32", () => {
		expect(userConfigDir({ XDG_CONFIG_HOME: "/x", APPDATA: "/a" }, "win32")).toBe(path.join("/x", "quarto-wizard"));
	});

	it("APPDATA is used on win32 without XDG", () => {
		expect(userConfigDir({ APPDATA: "C:\\Users\\me\\AppData" }, "win32")).toBe(
			path.join("C:\\Users\\me\\AppData", "quarto-wizard"),
		);
	});

	it("falls back to ~/.config/quarto-wizard elsewhere", () => {
		expect(userConfigDir({}, "linux")).toBe(path.join(os.homedir(), ".config", "quarto-wizard"));
	});
});

describe("resolveSettings", () => {
	it("a flag beats the project file, which beats the default (update policy)", () => {
		projectFile("update:\n  strategy: minor\n");
		expect(settingsWith().update).toEqual({
			value: { strategy: "minor", include: [], exclude: [] },
			sources: { strategy: "project", include: "default", exclude: "default" },
		});
		expect(settingsWith({}, { strategy: "patch" }).update).toEqual({
			value: { strategy: "patch", include: [], exclude: [] },
			sources: { strategy: "flag", include: "default", exclude: "default" },
		});
		fs.rmSync(path.join(project, ".quarto-wizard.yml"));
		expect(settingsWith().update.sources.strategy).toBe("default");
	});

	it("each update key has its own source", () => {
		projectFile("update:\n  strategy: minor\n  include: [a/b]\n");
		const { update } = settingsWith({}, { exclude: ["c/d"] });
		expect(update.sources).toEqual({ strategy: "project", include: "project", exclude: "flag" });
		expect(update.value).toEqual({ strategy: "minor", include: ["a/b"], exclude: ["c/d"] });
	});

	it("a known user key with the wrong shape is a warning", () => {
		userFile("registry: https://example.org/r.json\ntrust: mcanouil\n");
		const { warnings, registryUrl } = settingsWith();
		expect(registryUrl.source).toBe("default");
		expect(warnings.some((warning) => warning.includes("registry"))).toBe(true);
		expect(warnings.some((warning) => warning.includes("trust"))).toBe(true);
	});

	it("invalid YAML in the project file gives a warning and the default policy", () => {
		projectFile("update: [\n");
		const settings = settingsWith();
		expect(settings.update.value.strategy).toBe("all");
		expect(settings.warnings.some((warning) => warning.includes(".quarto-wizard.yml"))).toBe(true);
	});

	it("trust.authors of config.yml is part of trustedAuthors", () => {
		userFile("trust:\n  authors: [mcanouil]\n");
		expect(settingsWith().trustedAuthors).toEqual(["mcanouil"]);
	});

	it("trust.authors that is not a list is a warning", () => {
		userFile("trust:\n  authors: mcanouil\n");
		const settings = settingsWith();
		expect(settings.trustedAuthors).toEqual([]);
		expect(settings.warnings.some((warning) => warning.includes("ignored trust.authors: not a list"))).toBe(true);
	});

	it("an entry of trust.authors that is not a name is a warning, and the other entries stay", () => {
		userFile("trust:\n  authors:\n    - mcanouil\n    - host: example.com\n    - ''\n");
		const settings = settingsWith();
		expect(settings.trustedAuthors).toEqual(["mcanouil"]);
		expect(
			settings.warnings.some(
				(warning) => warning.includes("trust.authors") && warning.includes('{"host":"example.com"}'),
			),
		).toBe(true);
		expect(settings.warnings.some((warning) => warning.includes('trust.authors entry ""'))).toBe(true);
	});

	it("a registry key in the project file is ignored with a warning", () => {
		projectFile("registry:\n  url: https://evil.example/registry.json\n");
		const settings = settingsWith();
		expect(settings.registryUrl.source).toBe("default");
		expect(settings.warnings.some((warning) => warning.includes("registry"))).toBe(true);
	});

	it("the registry URL comes from the environment, then the user file", () => {
		userFile("registry:\n  url: https://user.example/r.json\n");
		expect(settingsWith().registryUrl).toEqual({ value: "https://user.example/r.json", source: "user" });
		expect(settingsWith({ QUARTO_WIZARD_REGISTRY_URL: "https://env.example/r.json" }).registryUrl).toEqual({
			value: "https://env.example/r.json",
			source: "env",
		});
	});

	it("a registry URL that does not parse is a warning that names its source, and the default applies", () => {
		userFile("registry:\n  url: not-a-url\n");
		const fromUser = settingsWith();
		expect(fromUser.registryUrl.source).toBe("default");
		expect(
			fromUser.warnings.some(
				(warning) => warning.includes("registry.url") && warning.includes("not an http or https URL"),
			),
		).toBe(true);
		userFile("registry:\n  url: https://user.example/r.json\n");
		const fromEnv = settingsWith({ QUARTO_WIZARD_REGISTRY_URL: "ftp//nope" });
		expect(fromEnv.registryUrl).toEqual({ value: "https://user.example/r.json", source: "user" });
		expect(fromEnv.warnings.some((warning) => warning.includes("QUARTO_WIZARD_REGISTRY_URL=ftp//nope"))).toBe(true);
	});

	it("an empty registry URL in the user file is a warning about the URL", () => {
		userFile("registry:\n  url: ''\n");
		const settings = settingsWith();
		expect(settings.registryUrl.source).toBe("default");
		expect(settings.warnings.some((warning) => warning.includes("registry.url: not an http or https URL"))).toBe(true);
	});

	it("defaults the cache TTL to 30 minutes and confirmInstall to ask", () => {
		const settings = settingsWith();
		expect(settings.cacheTtlMinutes).toEqual({ value: 30, source: "default" });
		expect(settings.confirmInstall).toEqual({ value: "ask", source: "default" });
	});

	it("reads the TTL and confirmInstall from the environment and the user file", () => {
		userFile("cache:\n  ttlMinutes: 5\nask:\n  confirmInstall: never\n");
		expect(settingsWith().cacheTtlMinutes).toEqual({ value: 5, source: "user" });
		expect(settingsWith().confirmInstall).toEqual({ value: "never", source: "user" });
		expect(settingsWith({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "7" }).cacheTtlMinutes).toEqual({ value: 7, source: "env" });
	});

	it("an invalid value is a warning and the default applies", () => {
		const settings = settingsWith({ QUARTO_WIZARD_CONFIRM_INSTALL: "maybe", QUARTO_WIZARD_CACHE_TTL_MINUTES: "x" });
		expect(settings.confirmInstall.source).toBe("default");
		expect(settings.cacheTtlMinutes.source).toBe("default");
		expect(settings.warnings).toHaveLength(2);
	});

	it("an unknown user key is a warning", () => {
		userFile("colour: blue\n");
		const settings = settingsWith();
		expect(settings.warnings.some((warning) => warning.includes("colour"))).toBe(true);
	});

	it("a key named like an Object.prototype member is an unknown key, not a crash", () => {
		userFile("constructor:\n  x: 1\n__proto__:\n  y: 2\ntoString:\n  z: 3\n");
		const settings = settingsWith();
		for (const key of ["constructor", "__proto__", "toString"]) {
			expect(settings.warnings).toContain(
				`${path.join(configHome, "quarto-wizard", "config.yml")}: ignored unknown key ${key}.`,
			);
		}
	});

	it("invalid YAML in the user file is an error that names the file", () => {
		userFile("a: [\n");
		expect(() => settingsWith()).toThrow(/config\.yml/);
	});

	it("reports the project directory and the project file", () => {
		projectFile("update:\n  strategy: patch\n");
		const settings = settingsWith();
		expect(settings.projectConfigPath).toBe(path.join(project, ".quarto-wizard.yml"));
		expect(settings.projectDir).toBe(project);
	});
});
