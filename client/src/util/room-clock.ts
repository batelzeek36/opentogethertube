/**
 * Tells what time it is on the server. Messages say where the movie was at a server time, so this is
 * what keeps a slow connection from becoming an offset: without it, everything a message says is
 * taken as of when it arrived, and a viewer 400 ms away from the server plays 400 ms late.
 *
 * The way there and back is measured, and the server is assumed to have answered halfway. Waiting in
 * a queue makes a trip longer in one direction only, so the quickest recent trip is the one to trust.
 */

/** How many recent trips to choose from. */
export const CLOCK_SAMPLES = 16;
/** A new estimate has to differ by this much to be worth moving the movie for. */
export const CLOCK_MIN_CHANGE_MS = 15;

interface Trip {
	roundTrip: number;
	offset: number;
}

export class RoomClock {
	private trips: Trip[] = [];
	/** The server's clock minus this one, or null until something is known. */
	private offset: number | null = null;

	/** A new connection can take another way, with other delays. What is known so far stays in use. */
	reconnected(): void {
		this.trips = [];
	}

	/**
	 * Takes in an answer. Returns whether the estimate changed.
	 * @param sent This device's time when it asked
	 * @param server The server's time when it answered
	 * @param now This device's time when the answer arrived
	 */
	answered(sent: number, server: number, now: number): boolean {
		const roundTrip = now - sent;
		if (!(roundTrip >= 0) || !Number.isFinite(server)) {
			return false;
		}
		this.trips.push({ roundTrip, offset: server - (sent + now) / 2 });
		if (this.trips.length > CLOCK_SAMPLES) {
			this.trips.shift();
		}
		const best = this.trips.reduce((a, b) => (b.roundTrip < a.roundTrip ? b : a));
		if (this.offset !== null && Math.abs(best.offset - this.offset) < CLOCK_MIN_CHANGE_MS) {
			return false;
		}
		this.offset = best.offset;
		return true;
	}

	/** How long a message from the server usually takes, in seconds, or null if unknown. */
	messageSeconds(): number | null {
		if (this.trips.length === 0) {
			return null;
		}
		const sorted = this.trips.map(t => t.roundTrip).sort((a, b) => a - b);
		return sorted[sorted.length >> 1] / 2000;
	}

	/** When the given server time was on this device's clock, or null if that isn't known yet. */
	toLocal(serverTime: number): number | null {
		return this.offset === null ? null : serverTime - this.offset;
	}
}

/** One per tab, as there is one server. */
export const roomClock = new RoomClock();
