import { beforeEach, describe, expect, it } from "vitest";
import {
	CORRECT_AGAIN_MS,
	FreeRun,
	type FreeRunInput,
	OFF_FOR_MS,
	OFF_FROM_SECONDS,
} from "@/util/free-run";

const TICK_MS = 250;

describe("FreeRun", () => {
	let run: FreeRun;
	const input = (over: Partial<FreeRunInput>): FreeRunInput => ({
		drift: 0,
		roomPlaying: true,
		moves: 0,
		landed: true,
		running: true,
		blocked: false,
		now: 0,
		...over,
	});
	/** Runs for a while and returns every jump it asked for. */
	function runFor(ms: number, over: (now: number) => Partial<FreeRunInput>, from = 0) {
		const jumps: { now: number; why: string }[] = [];
		for (let now = from; now < from + ms; now += TICK_MS) {
			const step = run.step(input({ ...over(now), now }));
			if (step) {
				jumps.push({ now, why: step.why });
			}
		}
		return jumps;
	}

	beforeEach(() => {
		run = new FreeRun();
		run.step(input({}));
	});

	it("leaves a player alone for an hour, however its readings swing", () => {
		const swing = (now: number) => ({ drift: Math.sin(now / 700) * (OFF_FROM_SECONDS - 0.1) });
		expect(runFor(3_600_000, swing)).toEqual([]);
	});

	it("isn't moved by a gap that closes again within ten seconds", () => {
		const spikes = (now: number) => ({ drift: now % 12_000 < 9000 ? 8 : 0.2 });
		expect(runFor(600_000, spikes)).toEqual([]);
	});

	it("jumps once for a gap that stays, and at most once a minute", () => {
		const jumps = runFor(CORRECT_AGAIN_MS * 3, () => ({ drift: 5 }));
		expect(jumps.map(j => j.why)).toEqual(["off", "off", "off"]);
		expect(jumps[0].now).toBe(OFF_FOR_MS);
		expect(jumps[1].now - jumps[0].now).toBeGreaterThanOrEqual(CORRECT_AGAIN_MS);
	});

	it("follows a moved movie once, however long the jump takes to land", () => {
		const jumps = runFor(8000, now => ({
			moves: 1,
			drift: now === 0 ? 900 : 1.4,
			landed: now === 0 || now > 5000,
		}));
		expect(jumps).toEqual([{ now: 0, why: "moved" }]);
	});

	it("doesn't lose a move that comes while another jump is landing", () => {
		expect(run.step(input({ moves: 1, landed: false, now: 250 }))).toBeNull();
		expect(run.step(input({ moves: 1, drift: 60, now: 500 }))?.why).toBe("moved");
	});

	it("waits a little ahead of a paused room, with one jump", () => {
		const jumps = runFor(20_000, () => ({ roomPlaying: false, running: false, drift: -0.5 }));
		expect(jumps).toEqual([{ now: 0, why: "paused" }]);
	});

	it("starts without a jump after a pause", () => {
		runFor(5000, () => ({ roomPlaying: false, running: false }));
		expect(runFor(60_000, () => ({ drift: 0.4 }), 5000)).toEqual([]);
	});

	it("learns how late this device starts, and waits that much further ahead", () => {
		const pause = (from: number) =>
			run.step(input({ roomPlaying: false, drift: -2, now: from }));
		expect(pause(0)?.lead).toBeCloseTo(0.3);
		runFor(5000, () => ({ drift: 0.5 }), 1000);
		expect(pause(10_000)?.lead).toBeCloseTo(0.8);
		runFor(5000, () => ({ drift: 0 }), 11_000);
		expect(pause(20_000)?.lead).toBeCloseTo(0.8);
	});

	it("aims by what was measured before it has learned anything", () => {
		const known = { messageDelay: 0.4, landingTime: 1.5 };
		expect(run.step(input({ ...known, roomPlaying: false, drift: -1 }))?.lead).toBeCloseTo(0.5);
		expect(run.step(input({ ...known, moves: 1, drift: 500, now: 250 }))?.lead).toBeCloseTo(
			1.5,
		);
	});

	it("learns how long a jump takes to land, and aims ahead by it", () => {
		expect(run.step(input({ moves: 1, drift: 500, now: 1000 }))?.lead).toBeCloseTo(0.3);
		runFor(6000, () => ({ moves: 1, drift: 1.2 }), 1250);
		expect(run.step(input({ moves: 2, drift: 500, now: 9000 }))?.lead).toBeCloseTo(1.5);
	});

	it("goes to a paused room again when somebody moves it", () => {
		runFor(2000, () => ({ roomPlaying: false }));
		expect(run.step(input({ roomPlaying: false, moves: 1, drift: 60, now: 2500 }))?.why).toBe(
			"paused",
		);
	});

	it("comes in with one jump when the room already plays, and after a tap", () => {
		const fresh = new FreeRun();
		expect(fresh.step(input({ drift: 40, blocked: true }))).toBeNull();
		expect(fresh.step(input({ drift: 41, now: 250 }))?.why).toBe("joined");
		expect(fresh.step(input({ drift: 2, now: 3000 }))).toBeNull();
	});
});
