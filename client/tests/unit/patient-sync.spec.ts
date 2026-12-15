import { beforeEach, describe, expect, it } from "vitest";
import {
	catchUpRate,
	FILL_IDLE_MS,
	FILL_SECONDS,
	JUMP_AGAIN_MS,
	JUMP_FROM_SECONDS,
	type PatientInput,
	PatientSync,
} from "@/util/patient-sync";

const TICK_MS = 250;

describe("PatientSync", () => {
	let sync: PatientSync;
	const input = (over: Partial<PatientInput>): PatientInput => ({
		drift: 0,
		roomSpeed: 1,
		roomPlaying: true,
		blocked: false,
		ahead: 30,
		roomIsLoaded: true,
		moved: false,
		now: 0,
		...over,
	});
	beforeEach(() => {
		sync = new PatientSync();
		// Past the first start, which has rules of its own.
		sync.step(input({}));
	});

	it.each([1.5, 4, 10, JUMP_FROM_SECONDS - 1])(
		"plays a gap of %d s away, never jumps it",
		drift => {
			for (let now = 0; now < 60_000; now += TICK_MS) {
				const step = sync.step(input({ drift, now }));
				expect(step.seek).toBe(false);
				expect(step.hold).toBe(false);
				expect(step.rate).toBeGreaterThan(1);
				expect(step.rate).toBeLessThanOrEqual(1.08);
			}
		},
	);

	it("goes faster for a larger gap, within what still sounds right", () => {
		expect([1, 3, 12].map(catchUpRate)).toEqual([0.03, 0.05, 0.08]);
	});

	it("jumps a large gap, once, and gives that time to work out", () => {
		const far = { drift: 40, roomIsLoaded: false };
		expect(sync.step(input({ ...far, now: 1000 })).seek).toBe(true);
		for (let now = 1250; now < JUMP_AGAIN_MS; now += TICK_MS) {
			expect(sync.step(input({ ...far, ahead: 0, now })).seek).toBe(false);
		}
	});

	it("jumps at once when somebody moved the movie, and says so once", () => {
		const step = sync.step(input({ drift: 5, moved: true, roomIsLoaded: false }));
		expect(step).toMatchObject({ seek: true, hold: true, state: "filling" });
		expect(step.lead).toBeGreaterThan(0);
		expect(sync.step(input({ drift: -9, ahead: 1, now: 250 })).seek).toBe(false);
	});

	it("fills first after a jump, and starts when the room gets there", () => {
		sync.step(input({ drift: 300, moved: true, roomIsLoaded: false }));
		expect(sync.step(input({ drift: -8, ahead: 4, now: 2000 })).hold).toBe(true);
		expect(sync.step(input({ drift: -3, ahead: FILL_SECONDS + 1, now: 7000 })).hold).toBe(true);
		const go = sync.step(input({ drift: 0, ahead: 20, now: 10_000 }));
		expect(go).toMatchObject({ hold: false, seek: false, rate: 1, state: "in-step" });
	});

	it("starts with less when no more comes for a while", () => {
		sync.step(input({ drift: 300, moved: true, roomIsLoaded: false }));
		expect(sync.step(input({ drift: 0, ahead: 5, now: 1000 })).hold).toBe(true);
		expect(sync.step(input({ drift: 5, ahead: 5, now: 6000 })).hold).toBe(true);
		expect(sync.step(input({ drift: 6, ahead: 5, now: 7500 })).hold).toBe(false);
	});

	it("starts with nothing loaded when a paused player loads nothing, instead of waiting for ever", () => {
		sync.step(input({ drift: 300, moved: true, roomIsLoaded: false }));
		expect(sync.step(input({ drift: -4, ahead: 0, now: 1000 })).hold).toBe(true);
		expect(sync.step(input({ drift: -1, ahead: 0, now: FILL_IDLE_MS - 1000 })).hold).toBe(true);
		const go = sync.step(input({ drift: 0, ahead: 0, now: FILL_IDLE_MS + 500 }));
		expect(go).toMatchObject({ hold: false, seek: false });
	});

	it("doesn't jump and wait again and again while a paused player loads nothing", () => {
		// Such a browser loads only while the movie plays, here a little faster than it plays.
		const fresh = new PatientSync();
		let room = 900;
		let position = 0;
		let ahead = 0;
		let held = 0;
		let jumps = 0;
		let lastPlayed = 0;
		const end = 300_000;
		const tick = TICK_MS / 1000;
		for (let now = 0; now < end; now += TICK_MS) {
			const step = fresh.step(
				input({ drift: room - position, ahead, roomIsLoaded: false, now }),
			);
			if (step.seek) {
				jumps++;
				position = room + step.lead;
				ahead = 0;
			}
			if (step.hold) {
				held += TICK_MS;
			} else {
				const played = Math.min(ahead, tick * step.rate);
				position += played;
				ahead += tick * 1.5 - played;
				lastPlayed = now;
			}
			room += tick;
		}
		expect(jumps).toBeLessThanOrEqual(2);
		expect(held).toBeLessThan(30_000);
		expect(lastPlayed).toBe(end - TICK_MS);
		expect(Math.abs(room - position)).toBeLessThan(2);
	});

	it("leaves the waiting to a browser that never shows what it loaded", () => {
		const fresh = new PatientSync();
		let room = 900;
		let position = 0;
		let held = 0;
		let jumps = 0;
		const tick = TICK_MS / 1000;
		for (let now = 0; now < 300_000; now += TICK_MS) {
			const step = fresh.step(
				input({ drift: room - position, ahead: 0, roomIsLoaded: false, now }),
			);
			if (step.seek) {
				jumps++;
				position = room + step.lead;
			}
			if (step.hold) {
				held += TICK_MS;
			} else {
				position += tick * step.rate;
			}
			room += tick;
		}
		expect(jumps).toBe(1);
		expect(held).toBeLessThan(20_000);
		expect(Math.abs(room - position)).toBeLessThan(1);
	});

	it("fills again when it ran dry, where it is", () => {
		const dry = sync.step(input({ drift: 2, ahead: 0.1, now: 1000 }));
		expect(dry).toMatchObject({ hold: true, seek: false, state: "filling" });
		expect(sync.step(input({ drift: 6, ahead: 5, now: 5000 })).hold).toBe(true);
		expect(sync.step(input({ drift: 12, ahead: 16, now: 11_000 }))).toMatchObject({
			hold: false,
			seek: false,
			state: "catching-up",
		});
	});

	it("doesn't hurry when there is little loaded, and not on and off around the edge", () => {
		expect(sync.step(input({ drift: 4, ahead: 3, now: 250 })).rate).toBe(1);
		expect(sync.step(input({ drift: 4, ahead: 6, now: 500 })).rate).toBe(1);
		expect(sync.step(input({ drift: 4, ahead: 9, now: 750 })).rate).toBe(1.05);
		expect(sync.step(input({ drift: 4, ahead: 6, now: 1000 })).rate).toBe(1.05);
	});

	it("waits for the room when it is ahead", () => {
		expect(sync.step(input({ drift: -3 }))).toMatchObject({ hold: true, seek: false });
		expect(sync.step(input({ drift: -0.4 })).rate).toBeLessThan(1);
	});

	it("follows a paused room only where that costs nothing", () => {
		const paused = { roomPlaying: false, drift: 4 };
		expect(sync.step(input({ ...paused, roomIsLoaded: true })).seek).toBe(true);
		expect(sync.step(input({ ...paused, roomIsLoaded: false })).seek).toBe(false);
		expect(sync.step(input({ ...paused, roomIsLoaded: false, moved: true })).seek).toBe(true);
	});

	it("leaves the player alone while the browser wants a tap", () => {
		expect(sync.step(input({ blocked: true, drift: 50, moved: true }))).toMatchObject({
			seek: false,
			hold: false,
			rate: 1,
		});
	});

	it("takes its first start from where the room will be, and fills", () => {
		const fresh = new PatientSync();
		const first = fresh.step(input({ drift: 900, ahead: 0, roomIsLoaded: false }));
		expect(first).toMatchObject({ seek: true, hold: true, state: "filling" });
	});

	it.each([0.5, 1, 2])("scales with a room speed of %s", roomSpeed => {
		expect(sync.step(input({ drift: 4, roomSpeed })).rate).toBeCloseTo(roomSpeed * 1.05);
	});
});
