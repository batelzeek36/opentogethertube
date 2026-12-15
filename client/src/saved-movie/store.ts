/**
 * Movies saved inside the page, in pieces, in the browser's own database. A piece is there whole and
 * checked or not at all, so whatever interrupts a save, what is there can be used.
 *
 * The service worker (public/movie-sw.js) reads the same database to play a saved movie. It can't
 * import this file, so the names here and there have to agree; a test compares them.
 */
import type { VersionName } from "@/util/movie-size";

export const DB_NAME = "ott-saved-movies";
export const DB_VERSION = 1;
export const MOVIES = "movies";
export const PIECES = "pieces";

/** What is known about a movie that is saved, or on its way. */
export interface SavedMovie {
	/** The file's name in its address. It holds nothing secret, and tells movies and sizes apart. */
	id: string;
	/** The room video it belongs to, by the last part of its address. */
	room: string;
	name: VersionName;
	height: number;
	bytes: number;
	pieceBytes: number;
	/** Every piece was read back and checked. */
	whole: boolean;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(MOVIES, { keyPath: "id" });
			request.result.createObjectStore(PIECES);
		};
		request.onsuccess = () => {
			const db = request.result;
			// iOS can close a database under a page that was away for a while. Then it opens again.
			db.onclose = () => {
				opening = null;
			};
			db.onversionchange = () => {
				db.close();
				opening = null;
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	}).catch(e => {
		opening = null;
		throw e;
	});
	return opening;
}

async function run<T>(
	stores: string[],
	mode: IDBTransactionMode,
	act: (transaction: IDBTransaction) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
	const attempt = async () => {
		const transaction = (await open()).transaction(stores, mode);
		return new Promise<T | undefined>((resolve, reject) => {
			const request = act(transaction);
			transaction.oncomplete = () => resolve(request?.result);
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error ?? new Error("aborted"));
		});
	};
	try {
		return await attempt();
	} catch (e) {
		if (e instanceof DOMException && e.name === "InvalidStateError") {
			opening = null;
			return attempt();
		}
		throw e;
	}
}

const allPieces = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.POSITIVE_INFINITY]);

export async function listMovies(): Promise<SavedMovie[]> {
	return (await run([MOVIES], "readonly", t => t.objectStore(MOVIES).getAll())) ?? [];
}

export async function putMovie(movie: SavedMovie): Promise<void> {
	await run([MOVIES], "readwrite", t => t.objectStore(MOVIES).put({ ...movie }));
}

/** Frees the space. */
export async function removeMovie(id: string): Promise<void> {
	await run([MOVIES, PIECES], "readwrite", t => {
		t.objectStore(MOVIES).delete(id);
		t.objectStore(PIECES).delete(allPieces(id));
		return undefined;
	});
}

export async function putPiece(id: string, index: number, data: ArrayBuffer): Promise<void> {
	await run([PIECES], "readwrite", t => t.objectStore(PIECES).put(data, [id, index]));
}

export async function getPiece(id: string, index: number): Promise<ArrayBuffer | undefined> {
	return run<ArrayBuffer>([PIECES], "readonly", t => t.objectStore(PIECES).get([id, index]));
}

export async function dropPiece(id: string, index: number): Promise<void> {
	await run([PIECES], "readwrite", t => {
		t.objectStore(PIECES).delete([id, index]);
		return undefined;
	});
}

/** The numbers of the pieces that are there. */
export async function savedPieces(id: string): Promise<Set<number>> {
	const keys = await run([PIECES], "readonly", t =>
		t.objectStore(PIECES).getAllKeys(allPieces(id)),
	);
	return new Set((keys ?? []).map(key => (key as [string, number])[1]));
}

export const pieceCount = ({ bytes, pieceBytes }: Pick<SavedMovie, "bytes" | "pieceBytes">) =>
	Math.ceil(bytes / pieceBytes);

/** How long a piece is: all alike, but for the last. */
export function pieceLength(
	{ bytes, pieceBytes }: Pick<SavedMovie, "bytes" | "pieceBytes">,
	index: number,
): number {
	return Math.min(pieceBytes, bytes - index * pieceBytes);
}
