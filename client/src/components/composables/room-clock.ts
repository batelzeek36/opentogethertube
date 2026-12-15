import { onUnmounted } from "vue";
import type { ServerMessageClock } from "ott-common/models/messages";
import { useConnection } from "@/plugins/connection";
import { useStore } from "@/store";
import { roomClock } from "@/util/room-clock";

/** Soon after connecting the movie has to be in place, so the first trips come close together. */
const FIRST_ASKS_MS = [0, 250, 500, 1000, 1500, 2500, 4000];
const ASK_EVERY_MS = 8000;

/** Keeps the room's clock right for as long as this component lives. Call start() on every connect. */
export function useRoomClockKeeper() {
	const connection = useConnection();
	const store = useStore();
	let timers: ReturnType<typeof setTimeout>[] = [];
	let interval: ReturnType<typeof setInterval> | null = null;

	function ask() {
		if (connection.connected.value) {
			connection.send({ action: "clock", sent: Date.now() });
		}
	}

	function stop() {
		timers.forEach(clearTimeout);
		timers = [];
		if (interval) {
			clearInterval(interval);
			interval = null;
		}
	}

	function start() {
		stop();
		roomClock.reconnected();
		timers = FIRST_ASKS_MS.map(wait => setTimeout(ask, wait));
		interval = setInterval(ask, ASK_EVERY_MS);
	}

	connection.addMessageHandler("clock", msg => {
		const { sent, server } = msg as ServerMessageClock;
		if (roomClock.answered(sent, server, Date.now())) {
			store.dispatch("room/retime");
		}
	});

	onUnmounted(stop);

	return { start };
}
