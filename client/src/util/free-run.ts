/**
 * Follows the room with a movie that is on the device. Such a movie plays by itself without a hitch,
 * so every correction is a hitch that wasn't there. The player runs free: it goes where the room
 * goes when somebody presses play or pause or moves the movie, and is otherwise left alone.
 *
 * What would be corrected while it plays is prevented while it stands still. Every start comes a
 * little late, by the time the message takes and the time the player takes. So a paused movie waits
 * that much ahead of the room, where nobody sees the difference, and starts in step.
 */

/** Further off than this for this long is worth one jump, and not another for a good while. */
export const OFF_FROM_SECONDS = 3;
export const OFF_FOR_MS = 10_000;
export const CORRECT_AGAIN_MS = 60_000;
/** Coming in while the movie plays: closer than this is close enough to stay. */
const JOIN_FROM_SECONDS = 1;
const PAUSED_OFF_SECONDS = 0.05;
/** A start is judged once it has settled. */
const JUDGE_AFTER_MS = 3000;
/** What a player takes to start, on top of the time the message took. */
const START_TAKES_SECONDS = 0.1;
const START_DELAY_FIRST_SECONDS = 0.3;
const START_DELAY_MAX_SECONDS = 2.5;
const LANDING_FIRST_SECONDS = 0.3;
const LANDING_MAX_SECONDS = 5;

export type FreeRunReason = "moved" | "paused" | "joined" | "off";

export interface FreeRunInput {
	/** Where the room is minus where this player is. Positive means this player is behind. */
	drift: number;
	roomPlaying: boolean;
	/** How often the movie has been moved so far. */
	moves: number;
	/** The player knows its movie and isn't in the middle of a jump. */
	landed: boolean;
	/** The player is really playing. */
	running: boolean;
	/** The browser is waiting for a tap. */
	blocked: boolean;
	/** How long a message takes to get here, and a jump to land, in seconds, where known. */
	messageDelay?: number | null;
	landingTime?: number | null;
	now: number;
}

/** A jump to make, aimed this far past the room's position, or null to leave the player alone. */
export type FreeRunStep = { lead: number; why: FreeRunReason } | null;

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

export class FreeRun {
	private moves: number | null = null;
	private joined = false;
	private wasPlaying = false;
	private usedStartDelay = 0;
	/** This pause has had its one jump. */
	private placed = false;
	private offSince: number | null = null;
	private lastCorrection = Number.NEGATIVE_INFINITY;
	/** What the next look at a settled player teaches: how late starts are, or how long jumps take. */
	private lesson: { about: "start" | "landing"; used: number; from: number } | null = null;
	/** Learned from how starts and jumps came out. Until then the parts that can be measured do. */
	private startDelay: number | null = null;
	private landing: number | null = null;

	/** Another movie, or another copy. How late this device starts and lands stays known. */
	reset(): void {
		this.moves = null;
		this.joined = false;
		this.wasPlaying = false;
		this.placed = false;
		this.offSince = null;
		this.lastCorrection = Number.NEGATIVE_INFINITY;
		this.lesson = null;
	}

	step(input: FreeRunInput): FreeRunStep {
		const { roomPlaying, moves, landed, blocked, now } = input;
		const moved = this.moves !== null && moves !== this.moves;
		if (!landed) {
			return null;
		}
		this.moves = moves;
		if (moved) {
			this.placed = false;
		}
		if (!roomPlaying) {
			this.wasPlaying = false;
			this.offSince = null;
			this.lesson = null;
			return this.place(input);
		}
		if (blocked) {
			// After the tap it comes in anew.
			this.joined = false;
			return null;
		}
		const starting = !this.wasPlaying;
		this.wasPlaying = true;
		if (moved) {
			return this.jump("moved", input);
		}
		if (starting && this.placed) {
			this.placed = false;
			this.joined = true;
			this.lesson = { about: "start", used: this.usedStartDelay, from: now };
			return null;
		}
		if (!this.joined) {
			this.joined = true;
			return Math.abs(input.drift) > JOIN_FROM_SECONDS ? this.jump("joined", input) : null;
		}
		this.learn(input);
		return this.correct(input);
	}

	private expectedStartDelay({ messageDelay }: FreeRunInput): number {
		const measured =
			messageDelay == null ? START_DELAY_FIRST_SECONDS : messageDelay + START_TAKES_SECONDS;
		return clamp(this.startDelay ?? measured, START_DELAY_MAX_SECONDS);
	}

	private expectedLanding({ landingTime }: FreeRunInput): number {
		return clamp(this.landing ?? landingTime ?? LANDING_FIRST_SECONDS, LANDING_MAX_SECONDS);
	}

	private place(input: FreeRunInput): FreeRunStep {
		if (this.placed) {
			return null;
		}
		this.placed = true;
		this.joined = true;
		const lead = this.expectedStartDelay(input);
		this.usedStartDelay = lead;
		return Math.abs(input.drift + lead) > PAUSED_OFF_SECONDS ? { lead, why: "paused" } : null;
	}

	private jump(why: FreeRunReason, input: FreeRunInput): FreeRunStep {
		const { now } = input;
		const lead = this.expectedLanding(input);
		this.offSince = null;
		this.lastCorrection = now;
		this.lesson = { about: "landing", used: lead, from: now };
		return { lead, why };
	}

	/** Once a start or a jump has settled, what is left of the gap tells how well it was aimed. */
	private learn({ drift, running, now }: FreeRunInput): void {
		if (!this.lesson || !running || now - this.lesson.from < JUDGE_AFTER_MS) {
			return;
		}
		const { about, used } = this.lesson;
		this.lesson = null;
		if (about === "start") {
			this.startDelay = clamp(used + drift, START_DELAY_MAX_SECONDS);
		} else {
			this.landing = clamp(used + drift, LANDING_MAX_SECONDS);
		}
	}

	private correct(input: FreeRunInput): FreeRunStep {
		const { drift, running, now } = input;
		if (Math.abs(drift) <= OFF_FROM_SECONDS) {
			this.offSince = null;
			return null;
		}
		this.offSince ??= now;
		const longEnough = now - this.offSince >= OFF_FOR_MS;
		const rested = now - this.lastCorrection >= CORRECT_AGAIN_MS;
		return running && longEnough && rested ? this.jump("off", input) : null;
	}
}
