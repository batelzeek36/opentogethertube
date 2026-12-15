import { beforeEach, describe, expect, it } from "vitest";
import { CLOCK_MIN_CHANGE_MS, RoomClock } from "@/util/room-clock";

/** This device's clock runs this far behind the server's. */
const OFFSET = 5000;

describe("RoomClock", () => {
	let clock: RoomClock;
	beforeEach(() => {
		clock = new RoomClock();
	});

	/** Asks at a local time, with the given trip there and back. */
	const ask = (at: number, there: number, back: number) =>
		clock.answered(at, at + there + OFFSET, at + there + back);

	it("knows nothing before the first answer", () => {
		expect(clock.toLocal(1_000_000)).toBeNull();
	});

	it("doesn't turn a steady 800 ms round trip into an offset", () => {
		expect(ask(1000, 400, 400)).toBe(true);
		expect(clock.toLocal(1_000_000)).toBe(1_000_000 - OFFSET);
	});

	it("trusts the quickest trip, as a wait in a queue only lengthens one way", () => {
		ask(1000, 400, 1900);
		ask(2000, 400, 400);
		ask(3000, 1200, 400);
		expect(clock.toLocal(1_000_000)).toBe(1_000_000 - OFFSET);
	});

	it("reports a change only when it is worth moving the movie for", () => {
		expect(ask(1000, 400, 400)).toBe(true);
		expect(ask(2000, 399, 399)).toBe(false);
		expect(ask(3000, 300 + CLOCK_MIN_CHANGE_MS, 300 - CLOCK_MIN_CHANGE_MS)).toBe(true);
	});

	it("forgets old trips, so a clock that drifts is followed", () => {
		ask(0, 10, 10);
		for (let i = 0; i < 20; i++) {
			clock.answered(i * 1000, i * 1000 + 100 + OFFSET + 300, i * 1000 + 200);
		}
		expect(clock.toLocal(1_000_000)).toBe(1_000_000 - OFFSET - 300);
	});

	it("keeps its estimate through a reconnect until a better one comes", () => {
		ask(1000, 50, 50);
		clock.reconnected();
		expect(clock.toLocal(1_000_000)).toBe(1_000_000 - OFFSET);
	});

	it.each([
		["from the future", 2000, 1000, 1000],
		["without a time", 1000, Number.NaN, 1100],
	])("ignores an answer %s", (_name, sent, server, now) => {
		expect(clock.answered(sent, server, now)).toBe(false);
		expect(clock.toLocal(0)).toBeNull();
	});
});
