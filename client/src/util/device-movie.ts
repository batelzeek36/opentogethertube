/**
 * A copy of the movie that is on this device, played in place of the one on the internet. Everything
 * else stays the room's: where the movie is, whether it plays, the chat and the reactions.
 */
import { computed, ref, shallowRef } from "vue";
import type { CustomMediaManifest } from "ott-common/models/zod-schemas.js";
import { isNamedAs, type VersionName, versionName } from "./movie-size";

/** One size of the movie, as the room offers it. */
export interface MovieVersion {
	url: string;
	/** The picture's height, or 0 when the room has only one size and doesn't say. */
	height: number;
	name: VersionName;
	/** The file's exact size, or null if the server didn't tell. */
	bytes: number | null;
}

export interface DeviceMovie {
	/** The room video this is a copy of. */
	room: string;
	version: MovieVersion;
	/** What to play. */
	url: string;
	/** The viewer chose a file, or the room saved it in the page. */
	from: "picked" | "saved";
	/** Another way to play the same copy, for when this one doesn't work here. */
	otherwise?: () => Promise<DeviceMovie | null>;
	/** Part of it is still on its way, so trouble playing it says nothing about the copy. */
	unfinished?: () => boolean;
}

export type DeviceMovieProblem =
	| { kind: "other-file" }
	| { kind: "unfinished"; bytes: number; expected: number }
	| { kind: "other-length"; seconds: number }
	| { kind: "unplayable" };

/** How far a file's length may be from the room's and still be the same movie. */
const LENGTH_TOLERANCE_SECONDS = 3;
const LENGTH_CHECK_TIMEOUT_MS = 15_000;
const REMEMBER_KEY = "ott-device-movie";
const QUERY_OR_HASH = /[?#]/;

const movie = shallowRef<DeviceMovie | null>(null);
const wanted = ref(false);
const playing = ref(false);
const problem = shallowRef<DeviceMovieProblem | null>(null);
/** The viewer would rather stream than choose the file again, until the page reloads. */
const streams = ref(false);
/** Opens the file picker. Set by the panel that has it. */
let openPicker: (() => void) | null = null;

/** The last part of the address. It tells movies apart without writing down the whole link. */
export function nameInUrl(url: string): string {
	return url.split(QUERY_OR_HASH)[0].split("/").pop() ?? "";
}

/** Storage can be missing or refuse writes (private windows), which only loses the memory. */
function remember(room: string | null): void {
	try {
		if (room === null) {
			localStorage.removeItem(REMEMBER_KEY);
		} else {
			localStorage.setItem(REMEMBER_KEY, nameInUrl(room));
		}
	} catch {
		// see above
	}
}

function wasUsedFor(room: string): boolean {
	try {
		return localStorage.getItem(REMEMBER_KEY) === nameInUrl(room);
	} catch {
		return false;
	}
}

/**
 * Every size of the movie the room has, smallest first. How large each file is comes from the
 * manifest and is never asked of the server: a HEAD request for a video makes Cloudflare fetch the
 * whole file from us, and one page load asking for five of them filled the line for everybody.
 */
export async function loadVersions(room: string, mime: string): Promise<MovieVersion[]> {
	let files: MovieVersion[] = [{ url: room, height: 0, name: "full", bytes: null }];
	if (mime === "application/json") {
		const response = await fetch(room);
		if (!response.ok) {
			throw new Error(`manifest: ${response.status}`);
		}
		const manifest = (await response.json()) as CustomMediaManifest;
		files = [...(manifest.downloads ?? []), ...manifest.sources].map(f => ({
			url: f.url,
			height: f.quality,
			name: ("name" in f && f.name) || versionName(f.quality),
			bytes: f.bytes ?? null,
		}));
	}
	return files.sort(
		(a, b) => (a.bytes ?? Number.POSITIVE_INFINITY) - (b.bytes ?? Number.POSITIVE_INFINITY),
	);
}

/** Which size of the movie a file is, or what is wrong with it. The exact size in bytes decides. */
export function matchFile(
	file: { size: number; name: string },
	versions: readonly MovieVersion[],
): { version: MovieVersion } | { problem: DeviceMovieProblem } | { unsure: true } {
	const version = versions.find(v => v.bytes === file.size);
	if (version) {
		return { version };
	}
	const known = versions.filter(v => v.bytes !== null);
	if (known.length < versions.length || known.length === 0) {
		return { unsure: true };
	}
	// Only a file that calls itself one of these can be an unfinished one of these.
	const title = nameInUrl(versions[0].url).split("-")[0].toLowerCase();
	const larger =
		known.find(v => isNamedAs(file.name, v.name) && (v.bytes ?? 0) > file.size) ??
		known.find(v => (v.bytes ?? 0) > file.size);
	if (larger?.bytes && title && file.name.toLowerCase().includes(title)) {
		return { problem: { kind: "unfinished", bytes: file.size, expected: larger.bytes } };
	}
	return { problem: { kind: "other-file" } };
}

/** The file's length in seconds, or null if the browser can't tell in time. */
function lengthOf(url: string): Promise<number | null> {
	return new Promise(resolve => {
		const video = document.createElement("video");
		const done = (seconds: number | null) => {
			clearTimeout(timeout);
			video.removeAttribute("src");
			video.load();
			resolve(seconds);
		};
		const timeout = setTimeout(() => done(null), LENGTH_CHECK_TIMEOUT_MS);
		video.preload = "metadata";
		video.muted = true;
		video.playsInline = true;
		video.onloadedmetadata = () =>
			done(Number.isFinite(video.duration) ? video.duration : null);
		video.onerror = () => done(null);
		video.src = url;
		video.load();
	});
}

function use(next: DeviceMovie | null): void {
	const previous = movie.value;
	movie.value = next;
	if (previous?.url.startsWith("blob:") && previous.url !== next?.url) {
		URL.revokeObjectURL(previous.url);
	}
}

/**
 * Plays a file the viewer picked, if it is this room's movie.
 * @returns whether it is
 */
async function pick(
	file: File,
	room: { url: string; length: number },
	versions: readonly MovieVersion[],
): Promise<boolean> {
	problem.value = null;
	const match = matchFile(file, versions);
	if ("problem" in match) {
		problem.value = match.problem;
		return false;
	}
	// A phone can hand over a download without saying it is a video, and then won't play it as one.
	const typed = file.type.startsWith("video/") ? file : file.slice(0, file.size, "video/mp4");
	const url = URL.createObjectURL(typed);
	const seconds = await lengthOf(url);
	const sameLength =
		seconds !== null && Math.abs(seconds - room.length) <= LENGTH_TOLERANCE_SECONDS;
	const otherLength = seconds !== null && room.length > 0 && !sameLength;
	// The exact size already proves the file. Without it, the length is all there is to go by.
	if (otherLength || ("unsure" in match && !sameLength)) {
		URL.revokeObjectURL(url);
		problem.value =
			seconds === null ? { kind: "other-file" } : { kind: "other-length", seconds };
		return false;
	}
	const version =
		"version" in match
			? match.version
			: { url: room.url, height: 0, name: "full" as const, bytes: file.size };
	use({ room: room.url, version, url, from: "picked" });
	wanted.value = true;
	remember(room.url);
	return true;
}

/** Plays a copy that the room saved in the page. */
function playSaved(copy: DeviceMovie): void {
	problem.value = null;
	use(copy);
	wanted.value = true;
}

/** The saved copy is gone, so it can't be played either. */
function forgetSaved(): void {
	if (movie.value?.from === "saved") {
		wanted.value = false;
		use(null);
	}
}

/** Whether this room's movie came from a file last time, and the page has to be given it again. */
function asksFor(room: string): boolean {
	return !streams.value && movie.value?.room !== room && wasUsedFor(room);
}

/** Back to the movie on the internet. The copy stays at hand until the page is closed. */
function stop(): void {
	streams.value = true;
	wanted.value = false;
}

function resume(): void {
	problem.value = null;
	wanted.value = movie.value !== null;
}

/** The player couldn't play the copy: another way if there is one, or else the internet. */
async function failed(): Promise<void> {
	const copy = movie.value;
	if (copy?.unfinished?.()) {
		wanted.value = false;
		return;
	}
	const other = await copy?.otherwise?.().catch(() => null);
	if (movie.value !== copy) {
		return;
	}
	if (other && wanted.value) {
		use(other);
		return;
	}
	problem.value = { kind: "unplayable" };
	wanted.value = false;
}

export function useDeviceMovie() {
	return {
		/** The copy at hand, whether or not it is being played. */
		movie: computed(() => movie.value),
		/** The viewer wants the copy rather than the internet. */
		wanted: computed(() => wanted.value),
		/** The player's picture comes from the copy right now. Set by the player. */
		playing,
		problem,
		pick,
		playSaved,
		forgetSaved,
		stop,
		resume,
		failed,
		wasUsedFor,
		asksFor,
		/** Has to be called from a tap. */
		choose: () => openPicker?.(),
		setPicker(open: (() => void) | null) {
			openPicker = open;
		},
	};
}

/** Between tests, which share this module's state. */
export function resetDeviceMovie(): void {
	use(null);
	wanted.value = false;
	playing.value = false;
	problem.value = null;
	streams.value = false;
}
