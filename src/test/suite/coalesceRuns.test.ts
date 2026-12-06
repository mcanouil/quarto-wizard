import * as assert from "assert";
import { coalesceRuns } from "../../utils/coalesceRuns";

suite("Coalesce Runs Test Suite", () => {
	function gatedRun(): { run: (label: string) => Promise<string>; started: string[]; release: () => void } {
		const started: string[] = [];
		const gates: (() => void)[] = [];
		return {
			started,
			run: (label: string) => {
				started.push(label);
				return new Promise<string>((resolve) => gates.push(() => resolve(label)));
			},
			release: () => {
				for (const open of gates.splice(0)) {
					open();
				}
			},
		};
	}

	test("a call while a run is in flight starts one new run after it", async () => {
		const gated = gatedRun();
		const coalesced = coalesceRuns(gated.run);

		const first = coalesced("first");
		const second = coalesced("second");
		const third = coalesced("third");
		assert.deepStrictEqual(gated.started, ["first"]);

		gated.release();
		assert.strictEqual(await first, "first");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepStrictEqual(gated.started, ["first", "second"]);

		gated.release();
		assert.strictEqual(await second, "second");
		assert.strictEqual(await third, "second");
		assert.deepStrictEqual(gated.started, ["first", "second"]);
	});

	test("a call after a run ends starts a new run", async () => {
		const gated = gatedRun();
		const coalesced = coalesceRuns(gated.run);

		const first = coalesced("first");
		gated.release();
		await first;
		const second = coalesced("second");
		gated.release();

		assert.strictEqual(await second, "second");
		assert.deepStrictEqual(gated.started, ["first", "second"]);
	});

	test("a failed run still lets the queued run start", async () => {
		let calls = 0;
		const coalesced = coalesceRuns(async () => {
			calls++;
			if (calls === 1) {
				throw new Error("first run failed");
			}
			return calls;
		});

		const first = coalesced();
		const second = coalesced();

		await assert.rejects(first, /first run failed/);
		assert.strictEqual(await second, 2);
	});

	test("a call made as the run ends joins the queued run", async () => {
		const gated = gatedRun();
		const coalesced = coalesceRuns(gated.run);

		const first = coalesced("first");
		const queued = coalesced("second");
		const late = first.then(() => coalesced("late"));
		gated.release();
		await first;
		await new Promise((resolve) => setTimeout(resolve, 0));
		gated.release();

		assert.strictEqual(await late, await queued);
		assert.deepStrictEqual(gated.started, ["first", "second"]);
	});
});
