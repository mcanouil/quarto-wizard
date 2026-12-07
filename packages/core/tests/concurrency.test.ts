import { describe, it, expect } from "vitest";
import { createLimiter } from "../src/concurrency.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("createLimiter", () => {
	it("runs at most limit tasks at once", async () => {
		const limit = createLimiter(2);
		const gates = Array.from({ length: 5 }, () => deferred());
		let running = 0;
		let peak = 0;
		const results = gates.map((gate, index) =>
			limit(async () => {
				running++;
				peak = Math.max(peak, running);
				await gate.promise;
				running--;
				return index;
			}),
		);
		await tick();
		expect(running).toBe(2);
		for (const gate of gates) {
			gate.resolve();
			await tick();
		}
		expect(await Promise.all(results)).toEqual([0, 1, 2, 3, 4]);
		expect(peak).toBe(2);
	});

	it("starts a queued task when a running one rejects", async () => {
		const limit = createLimiter(1);
		const first = limit(async () => {
			throw new Error("boom");
		});
		const second = limit(async () => "ok");
		await expect(first).rejects.toThrow("boom");
		await expect(second).resolves.toBe("ok");
	});

	it("keeps the order of starts", async () => {
		const limit = createLimiter(1);
		const starts: number[] = [];
		await Promise.all(
			[0, 1, 2].map((index) =>
				limit(async () => {
					starts.push(index);
				}),
			),
		);
		expect(starts).toEqual([0, 1, 2]);
	});
});
