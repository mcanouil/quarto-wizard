import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuartoDetector } from "../src/quarto";
import { fakeIO } from "./helpers";

let dir: string;
let bin: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "qw-quarto-"));
	bin = path.join(dir, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "quarto"), "");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("createQuartoDetector", () => {
	it("skips a relative PATH entry", async () => {
		const relative = path.relative(process.cwd(), bin);
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: relative } }).io, { platform: "linux", run });
		expect(await detect()).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	it("returns the trimmed version", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: "linux", run });
		expect(await detect()).toBe("1.8.25");
	});

	it("returns null on a failure", async () => {
		const run = vi.fn(async () => {
			throw new Error("spawn failed");
		});
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: "linux", run });
		expect(await detect()).toBeNull();
	});

	it("returns null when the output is not a version", async () => {
		const run = vi.fn(async () => "command not found\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: "linux", run });
		expect(await detect()).toBeNull();
	});

	it("runs once", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: "linux", run });
		await detect();
		await detect();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("passes a home cwd and shell false", async () => {
		const run = vi.fn(async () => "1.8.25\n");
		const detect = createQuartoDetector(fakeIO({ env: { PATH: bin } }).io, { platform: "linux", run });
		await detect();
		expect(run).toHaveBeenCalledWith(
			path.join(bin, "quarto"),
			["--version"],
			expect.objectContaining({ shell: false, cwd: os.homedir(), timeout: 5000 }),
		);
	});
});
