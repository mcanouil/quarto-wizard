import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Decider } from "../src/decisions";
import { Output } from "../src/output";
import { createQuartoDetector, createQuartoVersionCheck } from "../src/quarto";
import { fakeIO } from "./helpers";

const quartoFile = process.platform === "win32" ? "quarto.exe" : "quarto";
let dir: string;
let bin: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-quarto-"));
	bin = path.join(dir, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, quartoFile), "", { mode: 0o755 });
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("createQuartoDetector", () => {
	it("skips a relative PATH entry", async () => {
		const local = fs.mkdtempSync(path.join(process.cwd(), "qw-relative-"));
		try {
			fs.writeFileSync(path.join(local, quartoFile), "", { mode: 0o755 });
			const run = vi.fn(async () => "1.8.25\n");
			const env = { PATH: path.basename(local) };
			const detect = createQuartoDetector(fakeIO({ env }).io, { platform: process.platform, run });
			expect(await detect()).toBeNull();
			expect(run).not.toHaveBeenCalled();
		} finally {
			fs.rmSync(local, { recursive: true, force: true });
		}
	});

	it("returns the trimmed version", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
		expect(await detect()).toBe("1.8.25");
	});

	it("runs quarto in the temporary folder when the home folder does not exist", async () => {
		const missing = path.join(dir, "no-home");
		vi.stubEnv("HOME", missing);
		vi.stubEnv("USERPROFILE", missing);
		try {
			const run = vi.fn(async () => "1.8.25\n");
			const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
			expect(await detect()).toBe("1.8.25");
			expect(run.mock.calls[0][2].cwd).toBe(os.tmpdir());
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("returns null on a failure", async () => {
		const run = vi.fn(async () => {
			throw new Error("spawn failed");
		});
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
		expect(await detect()).toBeNull();
	});

	it("returns null when the output is not a version", async () => {
		const run = vi.fn(async () => "command not found\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
		expect(await detect()).toBeNull();
	});

	it("runs once", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
		await detect();
		await detect();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("passes a home cwd and shell false", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: process.platform, run });
		await detect();
		expect(run).toHaveBeenCalledWith(
			path.join(bin, quartoFile),
			["--version"],
			expect.objectContaining({ shell: false, cwd: os.homedir(), timeout: 5000 }),
		);
	});
});

describe("createQuartoVersionCheck", () => {
	it("asks once for a requirement that it already accepted in the run", async () => {
		const confirm = vi.fn(async () => true);
		const decider = { confirm } as unknown as Decider;
		const output = new Output(fakeIO().io, { json: false, quiet: true, colour: false });
		const check = createQuartoVersionCheck({
			detectQuarto: async () => "1.4.0",
			output,
			decider,
			interactive: true,
			ignore: false,
			action: "Install",
		});
		const manifest = { title: "a" } as never;
		expect(await check(">=1.5.0", manifest)).toBe(true);
		expect(await check(">=1.5.0", manifest)).toBe(true);
		expect(await check(">=1.6.0", manifest)).toBe(true);
		expect(confirm).toHaveBeenCalledTimes(2);
	});
});
