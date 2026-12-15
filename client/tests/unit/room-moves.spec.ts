import dayjs from "dayjs";
import type { QueueItem } from "ott-common/models/video";
import { describe, expect, it } from "vitest";
import { wasMoved } from "@/stores/room";

const AT = 1_700_000_000_000;
const room = {
	isPlaying: true,
	playbackPosition: 100,
	playbackSpeed: 1,
	playbackAt: AT,
	playbackStartTime: dayjs(),
	currentSource: { service: "direct", id: "a.json" } as QueueItem,
};

describe("wasMoved", () => {
	it("sees the movie playing on, however late the message comes", () => {
		expect(wasMoved(room, { playbackPosition: 160.2, at: AT + 60_000 })).toBe(false);
		expect(
			wasMoved({ ...room, playbackSpeed: 2 }, { playbackPosition: 220, at: AT + 60_000 }),
		).toBe(false);
	});

	it("sees somebody moving it, both ways and while paused", () => {
		expect(wasMoved(room, { playbackPosition: 170, at: AT + 60_000 })).toBe(true);
		expect(wasMoved(room, { playbackPosition: 150, at: AT + 60_000 })).toBe(true);
		const paused = { ...room, isPlaying: false };
		expect(wasMoved(paused, { playbackPosition: 100, at: AT + 60_000 })).toBe(false);
		expect(wasMoved(paused, { playbackPosition: 130, at: AT + 60_000 })).toBe(true);
	});

	it("allows for the trip when the server doesn't say its time", () => {
		const untimed = { ...room, playbackAt: null, playbackStartTime: dayjs().subtract(10, "s") };
		expect(wasMoved(untimed, { playbackPosition: 107 })).toBe(false);
		expect(wasMoved(untimed, { playbackPosition: 130 })).toBe(true);
	});

	it("isn't fooled by a reconnect, which brings the same movie again", () => {
		const same = { ...room.currentSource };
		const after = (playbackPosition: number) =>
			wasMoved(room, { playbackPosition, at: AT + 60_000, currentSource: same });
		expect([after(160), after(900)]).toEqual([false, true]);
	});

	it("doesn't take another movie, or a message about something else, for a move", () => {
		expect(wasMoved(room, { playbackPosition: 0, at: AT + 1000, currentSource: null })).toBe(
			false,
		);
		expect(wasMoved(room, {})).toBe(false);
	});
});
