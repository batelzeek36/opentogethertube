/**
 * Plays a movie that is saved on this device. The player asks for /saved-movie/<id> the way it asks
 * any server for a video, a range at a time, and gets it out of the browser's own database. Every
 * other request goes to the internet as if this weren't here.
 *
 * While a movie is still being saved, a piece that is missing is waited for, and the page is told
 * which one, so it can fetch that first. Names below agree with src/saved-movie/store.ts.
 */
const DB_NAME = "ott-saved-movies";
const DB_VERSION = 1;
const MOVIES = "movies";
const PIECES = "pieces";
const PREFIX = "/saved-movie/";
const PIECE_WAIT_MS = 60_000;
const LOOK_AGAIN_MS = 400;
const RANGE = /^bytes=(\d*)-(\d*)$/;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

let opening = null;
function open() {
	opening ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(MOVIES, { keyPath: "id" });
			request.result.createObjectStore(PIECES);
		};
		request.onsuccess = () => {
			request.result.onclose = () => {
				opening = null;
			};
			request.result.onversionchange = () => {
				request.result.close();
				opening = null;
			};
			resolve(request.result);
		};
		request.onerror = () => {
			opening = null;
			reject(request.error);
		};
	});
	return opening;
}

async function read(store, key) {
	const attempt = async () => {
		const db = await open();
		return new Promise((resolve, reject) => {
			const request = db.transaction(store).objectStore(store).get(key);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	};
	try {
		return await attempt();
	} catch {
		opening = null;
		return attempt();
	}
}

async function askPageFor(id, piece) {
	for (const client of await self.clients.matchAll({ type: "window" })) {
		client.postMessage({ type: "saved-movie-needs", id, piece });
	}
}

/** A piece, waiting for it if it isn't there yet. */
async function pieceOf(movie, index, gone) {
	const until = Date.now() + PIECE_WAIT_MS;
	let asked = false;
	while (!gone.yes) {
		const data = await read(PIECES, [movie.id, index]);
		if (data) {
			return data;
		}
		if (!asked) {
			asked = true;
			await askPageFor(movie.id, index);
		}
		if (Date.now() > until) {
			throw new Error("the piece didn't come");
		}
		await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
	}
	return null;
}

function rangeOf(header, size) {
	const match = RANGE.exec(header ?? "");
	if (!match || (match[1] === "" && match[2] === "")) {
		return { start: 0, end: size - 1, whole: true };
	}
	const start = match[1] === "" ? Math.max(size - Number(match[2]), 0) : Number(match[1]);
	const end =
		match[1] === "" || match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
	return { start, end, whole: false };
}

async function answer(request, id) {
	const movie = await read(MOVIES, id);
	if (!movie) {
		return new Response(null, { status: 404 });
	}
	const { start, end, whole } = rangeOf(request.headers.get("range"), movie.bytes);
	if (start > end || start >= movie.bytes) {
		return new Response(null, {
			status: 416,
			headers: { "Content-Range": `bytes */${movie.bytes}` },
		});
	}
	const gone = { yes: false };
	let at = start;
	const body = new ReadableStream({
		async pull(controller) {
			try {
				const index = Math.floor(at / movie.pieceBytes);
				const data = await pieceOf(movie, index, gone);
				if (!data) {
					return;
				}
				const from = at - index * movie.pieceBytes;
				const to = Math.min(data.byteLength, end + 1 - index * movie.pieceBytes);
				controller.enqueue(new Uint8Array(data.slice(from, to)));
				at += to - from;
				if (at > end) {
					controller.close();
				}
			} catch (e) {
				controller.error(e);
			}
		},
		cancel() {
			gone.yes = true;
		},
	});
	const headers = {
		"Content-Type": "video/mp4",
		"Accept-Ranges": "bytes",
		"Content-Length": String(end - start + 1),
		"Cache-Control": "no-store",
	};
	if (!whole) {
		headers["Content-Range"] = `bytes ${start}-${end}/${movie.bytes}`;
	}
	return new Response(request.method === "HEAD" ? null : body, {
		status: whole ? 200 : 206,
		headers,
	});
}

self.addEventListener("fetch", event => {
	const url = new URL(event.request.url);
	if (url.origin === self.location.origin && url.pathname.startsWith(PREFIX)) {
		const id = decodeURIComponent(url.pathname.slice(PREFIX.length));
		event.respondWith(answer(event.request, id));
	}
});
