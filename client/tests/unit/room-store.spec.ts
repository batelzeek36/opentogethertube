import type { ServerMessageSync } from "ott-common/models/messages";
import { describe, expect, it, vi } from "vitest";
import { buildNewStore } from "@/store";

/** What a guest's page does with the messages of a room that plays. */
describe("the room's moves", () => {
	const movie = { service: "direct", id: "a.json", length: 9000 };
	const sync = (message: Omit<ServerMessageSync, "action">) => ({ action: "sync", ...message });

	it("counts only what somebody did, not a join, a reconnect or a late message", async () => {
		vi.useFakeTimers({ now: 1_700_000_000_000 });
		const store = buildNewStore();
		const say = (message: Omit<ServerMessageSync, "action">) =>
			store.dispatch("room/sync", sync(message));
		const start = Date.now();
		await say({
			currentSource: movie,
			isPlaying: false,
			playbackPosition: 100,
			at: start,
		} as never);
		await say({ isPlaying: true, playbackPosition: 100, at: start });
		vi.advanceTimersByTime(45_000);
		// Somebody joins, and the message about it takes three seconds to get here.
		await say({ playbackPosition: 142, at: start + 42_000 });
		vi.advanceTimersByTime(10_000);
		await say({
			currentSource: { ...movie },
			isPlaying: true,
			playbackPosition: 155,
			at: start + 55_000,
		} as never);
		expect(store.state.room.moves).toBe(0);
		await say({ playbackPosition: 4000, at: start + 56_000 });
		expect(store.state.room.moves).toBe(1);
		await say({ isPlaying: false, playbackPosition: 4004, at: start + 60_000 });
		expect(store.state.room.moves).toBe(1);
		vi.useRealTimers();
	});
});
