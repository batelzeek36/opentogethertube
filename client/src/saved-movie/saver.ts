/**
 * Fetches a movie in small pieces and keeps each one, on a connection that can drop at any moment.
 * A piece that breaks off goes on from the byte it got to. Nothing that is saved is fetched twice,
 * not even after a reload. It only gives up when the movie itself changed or the device is full.
 */
import { pieceCount, pieceLength, type SavedMovie } from "./store";

/** Small enough that losing one costs seconds, large enough that asking for it doesn't add up. */
export const PIECE_BYTES = 1024 * 1024;
/** More than one, as each spends a round trip waiting before its first byte. */
export const AT_ONCE = 3;
/** A line this quiet for this long has dropped, whether or not the browser noticed. */
export const SILENCE_MS = 15_000;
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 15_000;
/** How far back the speed is measured. */
const SPEED_WINDOW_MS = 20_000;

export type SaveProblem = "changed" | "full" | "broken";

export interface SaveProgress {
	saved: number;
	bytes: number;
	/** Bytes per second of late, or 0 while nothing comes in. */
	speed: number;
	/** Nothing is coming in. It goes on by itself. */
	waiting: boolean;
	checking: boolean;
}

/** What the saver needs from the outside. Tests bring their own. */
export interface SaverDeps {
	fetch: typeof fetch;
	digest: (data: ArrayBuffer) => Promise<string>;
	put: (id: string, index: number, data: ArrayBuffer) => Promise<void>;
	get: (id: string, index: number) => Promise<ArrayBuffer | undefined>;
	drop: (id: string, index: number) => Promise<void>;
	now: () => number;
}

interface Part {
	index: number;
	data: Uint8Array;
	got: number;
}

class GiveUp extends Error {
	constructor(readonly problem: SaveProblem) {
		super(problem);
	}
}

export class MovieSaver {
	private readonly stop = new AbortController();
	private readonly parts = new Map<number, Part>();
	private readonly underWay = new Set<number>();
	private readonly arrivals: { at: number; bytes: number }[] = [];
	private readonly count: number;
	private wanted = 0;
	/** The player is waiting for this very piece. */
	private demanded: number | null = null;
	private checking = false;
	private lastByteAt = Number.NEGATIVE_INFINITY;
	/** Ends every wait before a new try at once. */
	private wake: (() => void)[] = [];

	constructor(
		private readonly movie: SavedMovie,
		private readonly url: string,
		/** What each piece should be, as base64 SHA-256, or null if the server has no list. */
		private readonly sums: readonly string[] | null,
		/** The pieces that are there. Grows as more come in. */
		readonly have: Set<number>,
		private readonly deps: SaverDeps,
		private readonly onPiece: (index: number) => void = () => undefined,
	) {
		this.count = pieceCount(movie);
	}

	/** Saves all that is missing and checks the whole. Resolves false if cancelled. */
	async run(): Promise<boolean> {
		for (;;) {
			await Promise.all(Array.from({ length: AT_ONCE }, () => this.work()));
			if (this.stop.signal.aborted) {
				return false;
			}
			if (await this.checkWhole()) {
				return true;
			}
		}
	}

	cancel(): void {
		this.stop.abort();
		this.retryNow();
	}

	/** The connection may be back, so waiting any longer makes no sense. */
	retryNow(): void {
		const waiting = this.wake;
		this.wake = [];
		for (const go of waiting) {
			go();
		}
	}

	/** From this piece on the movie is needed first. */
	wantFrom(index: number): void {
		this.wanted = Math.min(Math.max(index, 0), this.count - 1);
	}

	demand(index: number): void {
		this.demanded = index;
	}

	progress(): SaveProgress {
		const now = this.deps.now();
		let saved = 0;
		for (const index of this.have) {
			saved += pieceLength(this.movie, index);
		}
		for (const part of this.parts.values()) {
			saved += part.got;
		}
		const recent = this.arrivals.filter(a => now - a.at < SPEED_WINDOW_MS);
		const since = recent.length > 0 ? Math.max(now - recent[0].at, 1000) : 1;
		return {
			saved,
			bytes: this.movie.bytes,
			speed: (recent.reduce((sum, a) => sum + a.bytes, 0) * 1000) / since,
			waiting: !this.checking && now - this.lastByteAt > 5000,
			checking: this.checking,
		};
	}

	/** The next piece to fetch: the one needed first, then on from there, and round to the start. */
	private next(): number | null {
		const { demanded } = this;
		this.demanded = null;
		if (demanded !== null && !this.have.has(demanded) && !this.underWay.has(demanded)) {
			this.wantFrom(demanded);
		}
		for (let i = 0; i < this.count; i++) {
			const index = (this.wanted + i) % this.count;
			if (!this.have.has(index) && !this.underWay.has(index)) {
				return index;
			}
		}
		return null;
	}

	private async work(): Promise<void> {
		for (;;) {
			const index = this.next();
			if (index === null || this.stop.signal.aborted) {
				return;
			}
			this.underWay.add(index);
			try {
				await this.savePiece(index);
			} finally {
				this.underWay.delete(index);
			}
		}
	}

	private async savePiece(index: number): Promise<void> {
		const part = { index, data: new Uint8Array(pieceLength(this.movie, index)), got: 0 };
		this.parts.set(index, part);
		let wait = RETRY_FIRST_MS;
		let mismatches = 0;
		try {
			while (!this.stop.signal.aborted) {
				const before = part.got;
				const done = await this.fetchRest(part);
				if (done && (await this.matches(index, part.data.buffer as ArrayBuffer))) {
					await this.keep(index, part.data.buffer as ArrayBuffer);
					return;
				}
				if (done) {
					mismatches += 1;
					part.got = 0;
					if (mismatches >= 3) {
						throw new GiveUp("changed");
					}
				}
				wait = part.got > before ? RETRY_FIRST_MS : Math.min(wait * 2, RETRY_MAX_MS);
				await this.pause(wait);
			}
		} finally {
			this.parts.delete(index);
		}
	}

	/** Fetches what is missing of a piece. Returns whether it is all there. */
	private async fetchRest(part: Part): Promise<boolean> {
		const attempt = new AbortController();
		const abort = () => attempt.abort();
		this.stop.signal.addEventListener("abort", abort);
		let silence = setTimeout(abort, SILENCE_MS);
		const from = part.index * this.movie.pieceBytes + part.got;
		const to = part.index * this.movie.pieceBytes + part.data.length - 1;
		try {
			const response = await this.deps.fetch(this.url, {
				headers: { Range: `bytes=${from}-${to}` },
				cache: "no-store",
				signal: attempt.signal,
			});
			this.checkAnswer(response, from);
			const reader = response.body?.getReader();
			while (reader && part.got < part.data.length) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				clearTimeout(silence);
				silence = setTimeout(abort, SILENCE_MS);
				const room = part.data.length - part.got;
				part.data.set(value.length > room ? value.subarray(0, room) : value, part.got);
				part.got += Math.min(value.length, room);
				this.noteArrival(value.length);
			}
		} catch (e) {
			if (e instanceof GiveUp) {
				throw e;
			}
			// Dropped. What came in stays in the piece, and the next try goes on from there.
		} finally {
			clearTimeout(silence);
			this.stop.signal.removeEventListener("abort", abort);
			attempt.abort();
		}
		return part.got === part.data.length;
	}

	private checkAnswer(response: Response, from: number): void {
		if (response.status === 404 || response.status === 410 || response.status === 416) {
			throw new GiveUp("changed");
		}
		const range = response.headers.get("content-range") ?? "";
		if (response.status !== 206 || !range.startsWith(`bytes ${from}-`)) {
			// A hotel's sign-in page, a server catching its breath: not the movie, so try again.
			throw new Error(`unexpected answer: ${response.status}`);
		}
		if (!range.endsWith(`/${this.movie.bytes}`)) {
			throw new GiveUp("changed");
		}
	}

	private noteArrival(bytes: number): void {
		const at = this.deps.now();
		this.lastByteAt = at;
		this.arrivals.push({ at, bytes });
		while (this.arrivals.length > 0 && at - this.arrivals[0].at > SPEED_WINDOW_MS) {
			this.arrivals.shift();
		}
	}

	private async matches(index: number, data: ArrayBuffer): Promise<boolean> {
		return this.sums === null || (await this.deps.digest(data)) === this.sums[index];
	}

	private async keep(index: number, data: ArrayBuffer): Promise<void> {
		try {
			await this.deps.put(this.movie.id, index, data);
		} catch (e) {
			throw new GiveUp(
				(e as Error | null)?.name === "QuotaExceededError" ? "full" : "broken",
			);
		}
		this.have.add(index);
		this.onPiece(index);
	}

	/** Reads every piece back. One that isn't what it should be is dropped, to be fetched again. */
	private async checkWhole(): Promise<boolean> {
		this.checking = true;
		try {
			let whole = true;
			for (let index = 0; index < this.count && !this.stop.signal.aborted; index++) {
				const data = await this.deps.get(this.movie.id, index);
				const right =
					data?.byteLength === pieceLength(this.movie, index) &&
					(await this.matches(index, data));
				if (!right) {
					whole = false;
					this.have.delete(index);
					await this.deps.drop(this.movie.id, index);
				}
			}
			return whole && !this.stop.signal.aborted;
		} finally {
			this.checking = false;
		}
	}

	private pause(ms: number): Promise<void> {
		if (this.stop.signal.aborted) {
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const timer = setTimeout(resolve, ms);
			this.wake.push(() => {
				clearTimeout(timer);
				resolve();
			});
		});
	}
}

export function problemOf(error: unknown): SaveProblem {
	return error instanceof GiveUp ? error.problem : "broken";
}
