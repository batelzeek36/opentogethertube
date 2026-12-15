/**
 * Keeps a player on a slow connection with the room without fighting the connection.
 *
 * On such a line a jump throws away what was loaded and asks for something else. By the time that
 * arrives the room has moved on, so a player that is jumped for every small gap never plays at all.
 * Here a gap is played away instead: a little faster than the room while there is enough loaded, and
 * nothing is jumped unless the gap is large or somebody moved the movie. Before it starts, and after
 * a jump, the player waits until a stretch of the movie is there.
 */

/** A gap this large would take minutes to play away, so it is jumped. */
export const JUMP_FROM_SECONDS = 20;
/** Somebody moved the movie. Less than this is the room's clock being read more exactly. */
export const MOVED_FROM_SECONDS = 1;
/** How much of the movie has to be there before it starts. */
export const FILL_SECONDS = 15;
/**
 * Loading can stop short of that, and some browsers load nothing at all into a paused player. When
 * nothing more has come for this long, it starts with whatever is there and loads as it plays.
 */
export const FILL_IDLE_MS = 6000;
/** However little there is, waiting longer than this helps nobody. */
const FILL_MAX_MS = 60_000;
/** Below this there is nothing left to play. */
const DRY_SECONDS = 0.3;
/** Playing faster uses up what is loaded, so it starts and stops well away from running dry. */
export const CATCH_UP_WITH_SECONDS = 8;
export const CATCH_UP_UNTIL_SECONDS = 4;
const IN_STEP_FROM_SECONDS = 0.25;
const IN_STEP_UNTIL_SECONDS = 0.05;
/** Ahead of the room by more than this, it waits for the room. That costs nothing, and loads more. */
const WAIT_FOR_ROOM_SECONDS = 0.6;
/** Where to aim the first jump, before it is known how long filling takes here. */
export const FIRST_LEAD_SECONDS = 10;
const LEAD_MIN_SECONDS = 2;
const LEAD_MAX_SECONDS = 30;
/** A jump for a large gap has this long to work out before another may follow. */
export const JUMP_AGAIN_MS = 45_000;

export type PatientState = "in-step" | "catching-up" | "filling" | "idle";

export interface PatientInput {
	/** Where the room is minus where this player is. Positive means this player is behind. */
	drift: number;
	roomSpeed: number;
	roomPlaying: boolean;
	/** The browser is waiting for a tap. */
	blocked: boolean;
	/** Seconds of the movie that are loaded past the current spot. */
	ahead: number;
	/** The spot the room is on is loaded, so getting there throws nothing away. */
	roomIsLoaded: boolean;
	/** Somebody moved the movie since the last time. */
	moved: boolean;
	now: number;
}

export interface PatientStep {
	seek: boolean;
	lead: number;
	rate: number;
	/** The player should stand still for now, while the movie loads. */
	hold: boolean;
	state: PatientState;
}

/** How much faster to play: more for a larger gap, and never enough to sound wrong. */
export function catchUpRate(behind: number): number {
	if (behind > 5) {
		return 0.08;
	}
	return behind > 1.5 ? 0.05 : 0.03;
}

export class PatientSync {
	private filling: { since: number; most: number; mostAt: number } | null = null;
	private started = false;
	/**
	 * This browser has shown what it loaded. Some never do, and to them a playing movie always looks
	 * dry: there the browser is left to wait for its own movie.
	 */
	private showsLoaded = false;
	private lastJumpAt = Number.NEGATIVE_INFINITY;
	private correcting = false;
	private spare = false;
	/** How long filling takes on this connection, in seconds. */
	private fillTakes = FIRST_LEAD_SECONDS;
	private movePending = false;

	/** A new movie, or another file of the same one. */
	reset(): void {
		this.filling = null;
		this.started = false;
		this.lastJumpAt = Number.NEGATIVE_INFINITY;
		this.correcting = false;
		this.spare = false;
		this.movePending = false;
	}

	step(input: PatientInput): PatientStep {
		const { drift, roomSpeed, roomPlaying, blocked } = input;
		const still: PatientStep = {
			seek: false,
			lead: 0,
			rate: roomSpeed,
			hold: false,
			state: "idle",
		};
		if (blocked) {
			return still;
		}
		this.movePending =
			(this.movePending || input.moved) && Math.abs(drift) > MOVED_FROM_SECONDS;
		if (this.shouldJump(input)) {
			return { ...still, ...this.jump(input) };
		}
		if (!roomPlaying) {
			// A paused room gives a slow line time to load. What is loaded stays.
			this.filling = null;
			return still;
		}
		if (this.keepFilling(input)) {
			return { ...still, hold: true, state: "filling" };
		}
		if (drift < -WAIT_FOR_ROOM_SECONDS) {
			return { ...still, hold: true, state: "in-step" };
		}
		return { ...still, ...this.ease(drift, input.ahead, roomSpeed), hold: false };
	}

	private shouldJump({ drift, roomPlaying, roomIsLoaded, now }: PatientInput): boolean {
		const gap = Math.abs(drift);
		if (this.movePending) {
			return true;
		}
		if (!roomPlaying) {
			// Only where it costs nothing: the next start would have to load everything again.
			return gap > MOVED_FROM_SECONDS && roomIsLoaded;
		}
		if (!this.started && gap > FILL_SECONDS) {
			return true;
		}
		return gap > JUMP_FROM_SECONDS && now - this.lastJumpAt > JUMP_AGAIN_MS;
	}

	private jump({ roomPlaying, roomIsLoaded, now, ahead }: PatientInput): Partial<PatientStep> {
		this.movePending = false;
		this.started = true;
		this.lastJumpAt = now;
		this.correcting = false;
		if (!roomPlaying || (roomIsLoaded && ahead > FILL_SECONDS)) {
			this.filling = null;
			return { seek: true, lead: 0 };
		}
		// Aimed where the room will be once enough is loaded, so it starts in step.
		this.filling = { since: now, most: 0, mostAt: now };
		const lead = Math.min(Math.max(this.fillTakes, LEAD_MIN_SECONDS), LEAD_MAX_SECONDS);
		return { seek: true, lead, hold: true, state: "filling" };
	}

	/** Whether to go on waiting for the movie to load, or to start waiting because it ran out. */
	private keepFilling({ drift, ahead, now }: PatientInput): boolean {
		if (ahead > DRY_SECONDS) {
			this.showsLoaded = true;
		}
		if (!this.filling) {
			const firstStart = !this.started && ahead < FILL_SECONDS;
			this.started = true;
			if (!firstStart && (ahead > DRY_SECONDS || !this.showsLoaded)) {
				return false;
			}
			this.filling = { since: now, most: ahead, mostAt: now };
			return true;
		}
		const { filling } = this;
		if (ahead > filling.most + 0.1) {
			filling.most = ahead;
			filling.mostAt = now;
		}
		const waited = now - filling.since;
		const enough = ahead >= FILL_SECONDS || now - filling.mostAt > FILL_IDLE_MS;
		// The room hasn't got here yet: no reason to start, and more gets loaded meanwhile.
		const early = drift < -IN_STEP_UNTIL_SECONDS;
		if ((enough && !early) || waited > FILL_MAX_MS) {
			this.filling = null;
			return false;
		}
		if (enough && filling.most < Number.POSITIVE_INFINITY) {
			this.fillTakes = (this.fillTakes + waited / 1000) / 2;
			filling.most = Number.POSITIVE_INFINITY;
		}
		return true;
	}

	private ease(drift: number, ahead: number, roomSpeed: number): Partial<PatientStep> {
		const gap = Math.abs(drift);
		this.correcting = gap > (this.correcting ? IN_STEP_UNTIL_SECONDS : IN_STEP_FROM_SECONDS);
		this.spare = ahead > (this.spare ? CATCH_UP_UNTIL_SECONDS : CATCH_UP_WITH_SECONDS);
		if (!this.correcting) {
			return { rate: roomSpeed, state: "in-step" };
		}
		const state = drift > 1 ? "catching-up" : "in-step";
		if (drift < 0) {
			return { rate: roomSpeed * (1 - catchUpRate(0)), state };
		}
		return { rate: this.spare ? roomSpeed * (1 + catchUpRate(drift)) : roomSpeed, state };
	}
}
