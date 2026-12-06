import { confirm } from "@inquirer/prompts";
import { describe, expect, it, vi } from "vitest";
import { createDecider } from "../src/decisions";
import { CliError, InputNeededError } from "../src/errors";
import { ExitCode } from "../src/exitCodes";
import { fakeIO } from "./helpers";

vi.mock("@inquirer/prompts", () => {
	class ExitPromptError extends Error {
		override name = "ExitPromptError";
	}
	return {
		confirm: vi.fn(async () => {
			throw new ExitPromptError("User force closed the prompt with SIGINT");
		}),
		checkbox: vi.fn(async () => ["a"]),
		select: vi.fn(async () => "always"),
	};
});

describe("non-interactive decider", () => {
	const decider = createDecider(fakeIO().io, false);

	it("throws InputNeededError naming the flag, exit 3", async () => {
		const error = await decider.confirm("Remove 2 extensions?", "--yes").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(InputNeededError);
		expect((error as InputNeededError).exitCode).toBe(ExitCode.InputNeeded);
		expect((error as InputNeededError).message).toContain("--yes");
		expect((error as InputNeededError).message).toContain("Remove 2 extensions?");
	});

	it("throws for select and trust as well", async () => {
		await expect(decider.select("Which extensions?", [{ name: "a", value: "a" }], "--all")).rejects.toThrow(/--all/);
		await expect(decider.trust("acme")).rejects.toThrow(/--trust/);
	});
});

describe("interactive decider", () => {
	const decider = createDecider(fakeIO().io, true);

	it("turns a Ctrl-C in a prompt into exit 130", async () => {
		const error = await decider.confirm("Go on?", "--yes").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).exitCode).toBe(ExitCode.Interrupted);
	});

	it("passes the default answer to the prompt, and leaves the prompt default without one", async () => {
		vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		expect(await decider.confirm("Remove acme/demo?", "--yes", { default: false })).toBe(false);
		expect(vi.mocked(confirm).mock.calls.at(-1)?.[0]).toEqual({ message: "Remove acme/demo?", default: false });
		expect(await decider.confirm("Install acme/demo?", "--yes")).toBe(true);
		expect(vi.mocked(confirm).mock.calls.at(-1)?.[0]).toEqual({ message: "Install acme/demo?" });
	});

	it("returns the answers of the prompts", async () => {
		expect(await decider.select("Which?", [{ name: "a", value: "a" }], "--all")).toEqual(["a"]);
		expect(await decider.trust("acme")).toBe("always");
	});
});
