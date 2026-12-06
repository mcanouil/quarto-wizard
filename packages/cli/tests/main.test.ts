import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RateLimitError } from "@quarto-wizard/core";
import { describe, expect, it } from "vitest";
import { run } from "../src/main";
import { CliError } from "../src/errors";
import { ExitCode } from "../src/exitCodes";
import { fakeIO } from "./helpers";
import packageJson from "../package.json";

describe("run", () => {
	it("returns 2 on an unknown command and suggests the nearest one", async () => {
		const fake = fakeIO();
		const code = await run(["instal"], fake.io);
		expect(code).toBe(ExitCode.Usage);
		expect(fake.stderr()).toContain("install");
		expect(fake.stdout()).toBe("");
	});

	it("maps a core error thrown by a command to exit 1 with its code and the reset time", async () => {
		const fake = fakeIO();
		const resetAt = new Date("2030-01-02T03:04:05Z");
		const handlers = {
			list: async () => {
				throw new RateLimitError("GitHub rate limit reached.", { statusCode: 403, resetAt });
			},
		};
		expect(await run(["list", "--json"], fake.io, handlers)).toBe(ExitCode.Error);
		const body = JSON.parse(fake.stderr());
		expect(body.error.code).not.toBe("UNEXPECTED");
		expect(body.error.message).toContain("2030-01-02T03:04:05.000Z");
	});

	it("returns 2 when -C names a folder that does not exist, and runs no command", async () => {
		const fake = fakeIO();
		let called = false;
		const handlers = {
			list: async () => {
				called = true;
				return 0;
			},
		};
		const missing = path.resolve(fake.io.cwd, "nonexistent-qw-folder");
		expect(await run(["-C", missing, "list"], fake.io, handlers)).toBe(ExitCode.Usage);
		expect(fake.stderr()).toContain(missing);
		expect(called).toBe(false);
	});

	it("returns 2 on an unknown flag", async () => {
		const fake = fakeIO();
		expect(await run(["list", "--nope"], fake.io)).toBe(ExitCode.Usage);
	});

	it("--version prints the version and the Node version and returns 0", async () => {
		const fake = fakeIO();
		const code = await run(["--version"], fake.io);
		expect(code).toBe(ExitCode.Success);
		expect(fake.stdout()).toContain(`quarto-wizard ${packageJson.version} (Node ${process.version})`);
	});

	it("-V prints the version and returns 0", async () => {
		const fake = fakeIO();
		expect(await run(["-V"], fake.io)).toBe(ExitCode.Success);
		expect(fake.stdout()).toContain(`quarto-wizard ${packageJson.version}`);
	});

	it("-v after a subcommand is an unknown flag, exits 2 and never runs the command", async () => {
		for (const name of ["install", "update"] as const) {
			let called = false;
			const handlers = {
				[name]: async () => {
					called = true;
					return 0;
				},
			};
			const fake = fakeIO();
			const args = name === "install" ? ["install", "acme/demo", "-v"] : ["update", "-v"];
			expect(await run(args, fake.io, handlers)).toBe(ExitCode.Usage);
			expect(fake.stdout()).not.toContain("quarto-wizard ");
			expect(called).toBe(false);
		}
	});

	it("--help lists every command of the spec and returns 0", async () => {
		const fake = fakeIO();
		const code = await run(["--help"], fake.io);
		expect(code).toBe(ExitCode.Success);
		const help = fake.stdout();
		for (const command of ["install|add", "use", "list", "update", "remove", "search", "info", "config"]) {
			expect(help).toContain(command);
		}
		const useFake = fakeIO();
		expect(await run(["use", "--help"], useFake.io)).toBe(ExitCode.Success);
		expect(useFake.stdout()).toContain("template");
		expect(useFake.stdout()).toContain("brand");
		const configFake = fakeIO();
		expect(await run(["config", "--help"], configFake.io)).toBe(ExitCode.Success);
		expect(configFake.stdout()).toContain("path");
		expect(configFake.stdout()).toContain("list");
	});

	it("--help and --version work with a malformed proxy variable", async () => {
		const env = { HTTPS_PROXY: "proxy.corp:8080" };
		const helpFake = fakeIO({ env });
		expect(await run(["--help"], helpFake.io)).toBe(ExitCode.Success);
		expect(helpFake.stdout()).toContain("install");
		const versionFake = fakeIO({ env });
		expect(await run(["--version"], versionFake.io)).toBe(ExitCode.Success);
		expect(versionFake.stdout()).toContain("quarto-wizard");
	});

	it("returns 2 and runs no command when a proxy variable is malformed", async () => {
		const fake = fakeIO({ env: { HTTPS_PROXY: "proxy.corp:8080" } });
		let ran = false;
		const code = await run(["search", "foo"], fake.io, {
			search: async () => {
				ran = true;
				return ExitCode.Success;
			},
		});
		expect(code).toBe(ExitCode.Usage);
		expect(ran).toBe(false);
		expect(fake.stderr()).toContain("HTTPS_PROXY");
	});

	it("runs the commands that use no network with a malformed proxy variable", async () => {
		const env = { HTTP_PROXY: "proxy.corp:8080" };
		const ran: string[] = [];
		const handler = (name: string) => async () => {
			ran.push(name);
			return ExitCode.Success;
		};
		const handlers = {
			list: handler("list"),
			remove: handler("remove"),
			configPath: handler("configPath"),
			configList: handler("configList"),
		};
		for (const argv of [["list"], ["remove", "x"], ["config", "path"], ["config", "list"]]) {
			expect(await run(argv, fakeIO({ env }).io, handlers)).toBe(ExitCode.Success);
		}
		expect(ran).toEqual(["list", "remove", "configPath", "configList"]);
	});

	it("reports a malformed proxy variable as a USAGE error under --json", async () => {
		const fake = fakeIO({ env: { HTTPS_PROXY: "proxy.corp:8080" } });
		const code = await run(["--json", "search", "foo"], fake.io, { search: async () => ExitCode.Success });
		expect(code).toBe(ExitCode.Usage);
		const parsed = JSON.parse(fake.stderr().trim().split("\n")[0]);
		expect(parsed.error.code).toBe("USAGE");
		expect(parsed.error.message).toContain("HTTPS_PROXY");
	});

	it("writes a usage error as JSON on stderr under --json", async () => {
		const fake = fakeIO();
		const code = await run(["--json", "instal"], fake.io);
		expect(code).toBe(ExitCode.Usage);
		expect(fake.stdout()).toBe("");
		const lines = fake.stderr().trim().split("\n");
		expect(lines).toHaveLength(1);
		const parsed = JSON.parse(lines[0]);
		expect(parsed.schemaVersion).toBe(1);
		expect(parsed.error.code).toBe("USAGE");
		expect(parsed.error.message).toContain("instal");
	});

	it("returns the exit code of a CliError thrown by a command", async () => {
		const fake = fakeIO();
		const code = await run(["search", "foo"], fake.io, {
			search: async () => {
				throw new CliError("Registry unreachable.", ExitCode.Error, "Try again later.", "NETWORK");
			},
		});
		expect(code).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("Registry unreachable.");
		expect(fake.stderr()).toContain("Try again later.");
	});

	it("returns 1 and prints the message of an unexpected error", async () => {
		const fake = fakeIO();
		const code = await run(["search", "foo"], fake.io, {
			search: async () => {
				throw new Error("boom");
			},
		});
		expect(code).toBe(ExitCode.Error);
		expect(fake.stderr()).toContain("boom");
	});

	it("returns the code a command returns", async () => {
		const fake = fakeIO();
		const code = await run(["update"], fake.io, { update: async () => ExitCode.UpdatesAvailable });
		expect(code).toBe(ExitCode.UpdatesAvailable);
	});

	it("resolves -C against the working directory", async () => {
		const work = fs.mkdtempSync(path.join(os.tmpdir(), "qw-main-"));
		fs.mkdirSync(path.join(work, "sub"));
		try {
			const fake = fakeIO({ cwd: work });
			let seen = "";
			await run(["-C", "sub", "list"], fake.io, {
				list: async (ctx) => {
					seen = ctx.cwd;
					return ExitCode.Success;
				},
			});
			expect(seen).toBe(path.join(work, "sub"));
		} finally {
			fs.rmSync(work, { recursive: true, force: true });
		}
	});

	it("returns the interrupt code when a signal arrived during the command", async () => {
		const fake = fakeIO();
		fake.io.interrupt = { ...fake.io.interrupt, exitCode: () => ExitCode.Interrupted };
		const code = await run(["list"], fake.io, { list: async () => ExitCode.Success });
		expect(code).toBe(ExitCode.Interrupted);
	});

	it("a command group without a subcommand returns 2 and not 0", async () => {
		for (const argv of [[], ["config"], ["use"]]) {
			const fake = fakeIO();
			expect(await run(argv, fake.io)).toBe(ExitCode.Usage);
		}
	});

	it("an explicit help request still returns 0", async () => {
		for (const argv of [["--help"], ["config", "--help"], ["help"]]) {
			const fake = fakeIO();
			expect(await run(argv, fake.io)).toBe(ExitCode.Success);
		}
	});

	it("a command group without a subcommand under --json writes one JSON error to stderr", async () => {
		const fake = fakeIO();
		expect(await run(["--json", "config"], fake.io)).toBe(ExitCode.Usage);
		const error = JSON.parse(fake.stderr()).error;
		expect(error.code).toBe("USAGE");
		expect(error.message).toBe("Missing subcommand for config.");
		expect(fake.stdout()).toBe("");
	});
});
