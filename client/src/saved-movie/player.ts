/** The ways to get a saved movie into the player. */
import { getPiece, pieceCount, type SavedMovie } from "./store";

/** Raise the number when the file changes: static files are cached for a year. */
export const WORKER_URL = "/movie-sw.js?v=1";
const PREFIX = "/saved-movie/";
const READY_WITHIN_MS = 10_000;

export const savedMovieUrl = (id: string) => `${PREFIX}${encodeURIComponent(id)}`;

/** Makes sure /saved-movie/ addresses get an answer on this page. Returns false if they never will. */
export async function startPlayerWorker(): Promise<boolean> {
	if (!("serviceWorker" in navigator)) {
		return false;
	}
	try {
		await navigator.serviceWorker.register(WORKER_URL, { updateViaCache: "none" });
		if (navigator.serviceWorker.controller) {
			return true;
		}
		return await new Promise<boolean>(resolve => {
			const timeout = setTimeout(() => resolve(false), READY_WITHIN_MS);
			navigator.serviceWorker.addEventListener(
				"controllerchange",
				() => {
					clearTimeout(timeout);
					resolve(true);
				},
				{ once: true },
			);
		});
	} catch (e) {
		console.warn("Saved movies can't be played as they come in:", e);
		return false;
	}
}

/** The whole movie as one file, for a browser that won't play it through the worker. */
export async function wholeMovieUrl(movie: SavedMovie): Promise<string | null> {
	const parts: Blob[] = [];
	for (let index = 0; index < pieceCount(movie); index++) {
		const data = await getPiece(movie.id, index);
		if (!data) {
			return null;
		}
		parts.push(new Blob([data]));
	}
	return URL.createObjectURL(new Blob(parts, { type: "video/mp4" }));
}
