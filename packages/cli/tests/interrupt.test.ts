import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createInterrupt, type SignalSource } from "../src/interrupt";
import { ExitCode } from "../src/exitCodes";

function fakeProcess(): SignalSource & EventEmitter & { exit: ReturnType<typeof vi.fn> } {
	const emitter = new EventEmitter() as SignalSource & EventEmitter & { exit: ReturnType<typeof vi.fn> };
	emitter.exit = vi.fn();
	return emitter;
}

describe("interrupt", () => {
	it("installs nothing before arm", () => {
		const proc = fakeProcess();
		createInterrupt(proc);
		expect(proc.listenerCount("SIGINT")).toBe(0);
		expect(proc.listenerCount("SIGTERM")).toBe(0);
	});

	it("arm installs the handlers once and the first SIGINT aborts the signal and records 130", () => {
		const proc = fakeProcess();
		const interrupt = createInterrupt(proc);
		interrupt.arm();
		interrupt.arm();
		expect(proc.listenerCount("SIGINT")).toBe(1);
		expect(proc.listenerCount("SIGTERM")).toBe(1);
		expect(interrupt.exitCode()).toBeNull();
		proc.emit("SIGINT");
		expect(interrupt.signal.aborted).toBe(true);
		expect(interrupt.exitCode()).toBe(ExitCode.Interrupted);
		expect(proc.exit).not.toHaveBeenCalled();
	});

	it("SIGTERM records 143", () => {
		const proc = fakeProcess();
		const interrupt = createInterrupt(proc);
		interrupt.arm();
		proc.emit("SIGTERM");
		expect(interrupt.signal.aborted).toBe(true);
		expect(interrupt.exitCode()).toBe(ExitCode.Terminated);
	});

	it("a second signal exits at once with the recorded code", () => {
		const proc = fakeProcess();
		const interrupt = createInterrupt(proc);
		interrupt.arm();
		proc.emit("SIGTERM");
		proc.emit("SIGINT");
		expect(proc.exit).toHaveBeenCalledWith(ExitCode.Terminated);
		expect(interrupt.exitCode()).toBe(ExitCode.Terminated);
	});
});
