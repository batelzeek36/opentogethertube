/**
 * "Save to this phone": keeps this room's movie in the page, and plays it from there. It goes on by
 * itself after a drop, a locked screen or a reload, for as long as the page is open.
 */
import { computed, ref, shallowRef } from "vue";
import { type MovieVersion, nameInUrl, useDeviceMovie } from "@/util/device-movie";
import { indexLength } from "./mp4";
import { savedMovieUrl, startPlayerWorker, wholeMovieUrl } from "./player";
import {
	MovieSaver,
	PIECE_BYTES,
	problemOf,
	type SaveProblem,
	type SaveProgress,
	type SaverDeps,
} from "./saver";
import * as store from "./store";
import type { SavedMovie } from "./store";

const PROGRESS_EVERY_MS = 1000;
const MP4_AT_END = /\.mp4$/;
/** To start before all of it is here, this much has to be, from where the room is. */
export const EARLY_SECONDS = 60;
/** And the rest has to come in this much faster than it is played. */
export const EARLY_SPEED = 1.3;

export interface RoomVideo {
	url: string;
	length: number;
}

const movie = shallowRef<SavedMovie | null>(null);
const progress = shallowRef<SaveProgress | null>(null);
const problem = ref<SaveProblem | "no-room" | "private" | null>(null);
const playsWhileSaving = ref(false);

let saver: MovieSaver | null = null;
let room: RoomVideo | null = null;
let ticking: ReturnType<typeof setInterval> | null = null;
let indexBytes: number | null = null;
let workerReady = false;
/** The viewer went back to the internet, so the copy isn't put on again until asked for. */
let declined = false;
let wakeLock: WakeLockSentinel | null = null;
let positionNow: () => number = () => 0;

const deviceMovie = useDeviceMovie();

const deps: SaverDeps = {
	fetch: (input, init) => fetch(input, init),
	digest: async data => {
		const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
		return btoa(String.fromCharCode(...hash));
	},
	put: store.putPiece,
	get: store.getPiece,
	drop: store.dropPiece,
	now: () => performance.now(),
};

/** What every piece should be, if the server has the list for this file. */
async function loadSums(url: string, bytes: number): Promise<string[] | null> {
	try {
		const response = await fetch(url.replace(MP4_AT_END, "-sums.json"));
		const sums = (await response.json()) as {
			bytes?: number;
			piece?: number;
			sha256?: string[];
		};
		const fits =
			sums.bytes === bytes &&
			sums.piece === PIECE_BYTES &&
			sums.sha256?.length === Math.ceil(bytes / PIECE_BYTES);
		return fits && sums.sha256 ? sums.sha256 : null;
	} catch {
		return null;
	}
}

async function holdScreen(on: boolean): Promise<void> {
	try {
		if (!on) {
			await wakeLock?.release();
			wakeLock = null;
		} else if (document.visibilityState === "visible" && (!wakeLock || wakeLock.released)) {
			wakeLock = await navigator.wakeLock.request("screen");
		}
	} catch {
		// Low power mode, or a browser without it. The save goes on, and after a lock it picks up.
	}
}

function copyOf(saved: SavedMovie, version: MovieVersion, url: string) {
	return { room: room?.url ?? "", version, url, from: "saved" as const };
}

function play(version: MovieVersion): void {
	const saved = movie.value;
	if (!saved || !room) {
		return;
	}
	deviceMovie.playSaved({
		...copyOf(saved, version, savedMovieUrl(saved.id)),
		otherwise: async () => {
			const url = movie.value?.whole ? await wholeMovieUrl(saved) : null;
			return url ? copyOf(saved, version, url) : null;
		},
		unfinished: () => movie.value?.whole === false,
	});
}

/** Bytes don't follow the clock exactly, so this aims a little before the spot. */
function pieceAt(saved: SavedMovie, seconds: number): number {
	const share = room && room.length > 0 ? seconds / room.length : 0;
	return Math.max(0, Math.floor((share * saved.bytes) / saved.pieceBytes) - 1);
}

/** Whether what is here, and how fast the rest comes, is enough to start playing it now. */
export function canStartEarly(
	saved: SavedMovie,
	have: ReadonlySet<number>,
	from: number,
	length: number,
	speed: number,
): boolean {
	if (length <= 0) {
		return false;
	}
	const bytesPerSecond = saved.bytes / length;
	let pieces = 0;
	const count = store.pieceCount(saved);
	while (from + pieces < count && have.has(from + pieces)) {
		pieces += 1;
	}
	const toTheEnd = from + pieces === count;
	const seconds = (pieces * saved.pieceBytes) / bytesPerSecond;
	return toTheEnd || (seconds >= EARLY_SECONDS && speed >= bytesPerSecond * EARLY_SPEED);
}

function indexIsHere(saved: SavedMovie, have: ReadonlySet<number>): boolean {
	if (indexBytes === null) {
		return false;
	}
	for (let i = 0; i * saved.pieceBytes < indexBytes; i++) {
		if (!have.has(i)) {
			return false;
		}
	}
	return true;
}

function tick(version: MovieVersion): void {
	const saved = movie.value;
	if (!saver || !saved) {
		return;
	}
	const now = saver.progress();
	progress.value = now;
	void holdScreen(true);
	if (!indexIsHere(saved, saver.have)) {
		saver.wantFrom(0);
		return;
	}
	const from = pieceAt(saved, positionNow());
	saver.wantFrom(from);
	if (
		!playsWhileSaving.value &&
		!declined &&
		workerReady &&
		canStartEarly(saved, saver.have, from, room?.length ?? 0, now.speed)
	) {
		playsWhileSaving.value = true;
		play(version);
	}
}

async function readIndexLength(id: string): Promise<void> {
	const first = await store.getPiece(id, 0);
	indexBytes = first ? indexLength(first) : null;
}

function stopTicking(): void {
	if (ticking) {
		clearInterval(ticking);
		ticking = null;
	}
	void holdScreen(false);
}

/** Fetches what is missing, and plays the copy as soon as there is enough of it. */
async function carryOn(saved: SavedMovie, version: MovieVersion): Promise<void> {
	problem.value = null;
	playsWhileSaving.value = false;
	movie.value = saved;
	indexBytes = null;
	const [have, sums, worker] = await Promise.all([
		store.savedPieces(saved.id),
		loadSums(version.url, saved.bytes),
		startPlayerWorker(),
	]);
	if (movie.value !== saved) {
		return;
	}
	workerReady = worker;
	if (have.has(0)) {
		await readIndexLength(saved.id);
	}
	const mine = new MovieSaver(saved, version.url, sums, have, deps, index => {
		if (index === 0) {
			void readIndexLength(saved.id);
		}
	});
	saver = mine;
	tick(version);
	ticking = setInterval(() => tick(version), PROGRESS_EVERY_MS);
	try {
		const whole = await mine.run();
		if (saver !== mine || !whole) {
			return;
		}
		movie.value = { ...saved, whole: true };
		await store.putMovie(movie.value);
		if (!deviceMovie.wanted.value && !declined) {
			play(version);
		}
	} catch (e) {
		if (saver === mine) {
			console.error("Saving the movie stopped:", e);
			problem.value = problemOf(e);
			if (problem.value === "changed") {
				await store.removeMovie(saved.id);
				movie.value = null;
				deviceMovie.forgetSaved();
			}
		}
	} finally {
		if (saver === mine) {
			saver = null;
			progress.value = null;
			stopTicking();
		}
	}
}

/** Looks whether this room's movie is here, plays it if it is whole, and goes on saving if not. */
async function enterRoom(video: RoomVideo, versions: readonly MovieVersion[]): Promise<void> {
	if (room?.url === video.url) {
		room = video;
		return;
	}
	leaveRoom();
	room = video;
	const saved = (await store.listMovies().catch((): SavedMovie[] => [])).find(
		m => m.room === nameInUrl(video.url),
	);
	const version = versions.find(v => saved && nameInUrl(v.url) === saved.id);
	if (!saved || !version || room !== video) {
		return;
	}
	if (version.bytes !== null && version.bytes !== saved.bytes) {
		await store.removeMovie(saved.id);
		return;
	}
	if (!saved.whole) {
		await carryOn(saved, version);
		return;
	}
	movie.value = saved;
	workerReady = await startPlayerWorker();
	if (movie.value === saved) {
		play(version);
	}
}

function leaveRoom(): void {
	saver?.cancel();
	saver = null;
	room = null;
	movie.value = null;
	progress.value = null;
	problem.value = null;
	declined = false;
	stopTicking();
}

async function hasSpaceFor(bytes: number): Promise<boolean> {
	try {
		const { quota, usage } = await navigator.storage.estimate();
		return quota === undefined || quota - (usage ?? 0) > bytes * 1.05;
	} catch {
		return true;
	}
}

async function save(version: MovieVersion): Promise<void> {
	if (!room || version.bytes === null) {
		return;
	}
	problem.value = null;
	declined = false;
	if (!(await hasSpaceFor(version.bytes))) {
		problem.value = "no-room";
		return;
	}
	const saved: SavedMovie = {
		id: nameInUrl(version.url),
		room: nameInUrl(room.url),
		name: version.name,
		height: version.height,
		bytes: version.bytes,
		pieceBytes: PIECE_BYTES,
		whole: false,
	};
	try {
		// Another size of this movie is of no use next to this one.
		for (const other of await store.listMovies()) {
			if (other.room === saved.room && other.id !== saved.id) {
				await store.removeMovie(other.id);
			}
		}
		await store.putMovie(saved);
	} catch (e) {
		console.error("This page can't save movies:", e);
		problem.value = "private";
		return;
	}
	// Asks the browser not to clear it when the device gets full. It may say no.
	navigator.storage?.persist?.().catch(() => false);
	await carryOn(saved, version);
}

/** Stops saving and frees the space, or frees the space of a movie that is whole. */
async function remove(): Promise<void> {
	const saved = movie.value;
	saver?.cancel();
	saver = null;
	stopTicking();
	progress.value = null;
	playsWhileSaving.value = false;
	movie.value = null;
	problem.value = null;
	deviceMovie.forgetSaved();
	if (saved) {
		await store.removeMovie(saved.id);
	}
}

if (typeof window !== "undefined") {
	window.addEventListener("online", () => saver?.retryNow());
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") {
			saver?.retryNow();
		}
	});
	navigator.serviceWorker?.addEventListener("message", (event: MessageEvent) => {
		const { type, id, piece } = (event.data ?? {}) as {
			type?: string;
			id?: string;
			piece?: number;
		};
		if (type === "saved-movie-needs" && id === movie.value?.id && piece !== undefined) {
			saver?.demand(piece);
		}
	});
}

export function useSavedMovie() {
	return {
		/** The copy in this page, whole or on its way. */
		movie: computed(() => movie.value),
		/** Set while saving. */
		progress: computed(() => progress.value),
		problem: computed(() => problem.value),
		percent: () =>
			progress.value ? Math.floor((progress.value.saved / progress.value.bytes) * 100) : null,
		enterRoom,
		leaveRoom,
		save,
		remove,
		play(version: MovieVersion) {
			declined = false;
			play(version);
		},
		useInternet() {
			declined = true;
			deviceMovie.stop();
		},
		/** Where the room is, so that part of the movie comes first. */
		followPosition(position: () => number) {
			positionNow = position;
		},
	};
}
