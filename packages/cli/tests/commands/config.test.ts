import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configListCommand, configPathCommand } from "../../src/commands/config";
import { run } from "../../src/main";
import { fakeIO } from "../helpers";

let root: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-config-"));
	fs.mkdirSync(path.join(root, "project"), { recursive: true });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

const handlers = { configPath: configPathCommand, configList: configListCommand };

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	return { XDG_CONFIG_HOME: path.join(root, "xdg"), ...extra };
}

describe("config path", () => {
	it("prints the user configuration file path", async () => {
		const fake = fakeIO({ env: env(), cwd: path.join(root, "project") });
		expect(await run(["config", "path"], fake.io, handlers)).toBe(0);
		expect(fake.stdout().trim()).toBe(path.join(root, "xdg", "quarto-wizard", "config.yml"));
	});

	it("does not run gh", async () => {
		const fake = fakeIO({ env: env({ PATH: "" }), cwd: path.join(root, "project") });
		expect(await run(["config", "path"], fake.io, handlers)).toBe(0);
	});
});

describe("default handlers", () => {
	it("config path and config list are wired without injected handlers", async () => {
		const path1 = fakeIO({ env: env(), cwd: path.join(root, "project") });
		expect(await run(["config", "path"], path1.io)).toBe(0);
		expect(path1.stdout().trim()).toBe(path.join(root, "xdg", "quarto-wizard", "config.yml"));
		const list = fakeIO({ env: env({ GH_TOKEN: "tok" }), cwd: path.join(root, "project") });
		expect(await run(["config", "list", "--json"], list.io)).toBe(0);
		expect(JSON.parse(list.stdout()).tokenSource).toBe("GH_TOKEN");
	});
});

describe("config list", () => {
	it("never prints the token", async () => {
		const fake = fakeIO({ env: env({ GH_TOKEN: "secret-token-value" }), cwd: path.join(root, "project") });
		expect(await run(["config", "list"], fake.io, handlers)).toBe(0);
		expect(fake.stdout()).not.toContain("secret-token-value");
		expect(fake.stdout()).toContain("GH_TOKEN");
		expect(fake.stderr()).not.toContain("secret-token-value");
	});

	it("--json carries the source of each setting", async () => {
		const fake = fakeIO({
			env: env({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "9", GH_TOKEN: "tok" }),
			cwd: path.join(root, "project"),
		});
		expect(await run(["config", "list", "--json"], fake.io, handlers)).toBe(0);
		const out = JSON.parse(fake.stdout());
		expect(out.schemaVersion).toBe(1);
		expect(out.settings["cache.ttlMinutes"]).toEqual({ value: 9, source: "env" });
		expect(out.settings["registry.url"].source).toBe("default");
		expect(out.settings["update.strategy"].source).toBe("default");
		expect(out.tokenSource).toBe("GH_TOKEN");
		expect(out.projectConfig).toBeNull();
		expect(fake.stdout()).not.toContain('tok"');
	});

	it("reports the project file and the project warnings", async () => {
		fs.writeFileSync(path.join(root, "project", ".quarto-wizard.yml"), "update:\n  strategy: minor\nregistry: x\n");
		const fake = fakeIO({ env: env({ GH_TOKEN: "tok" }), cwd: path.join(root, "project") });
		expect(await run(["config", "list", "--json"], fake.io, handlers)).toBe(0);
		const out = JSON.parse(fake.stdout());
		expect(out.projectConfig).toBe(path.join(root, "project", ".quarto-wizard.yml"));
		expect(out.settings["update.strategy"]).toEqual({ value: "minor", source: "project" });
		expect(out.warnings.length).toBeGreaterThan(0);
	});
});
