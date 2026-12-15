import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canStartEarly } from "@/saved-movie";
import { indexLength } from "@/saved-movie/mp4";
import { MovieSaver, problemOf, type SaverDeps, SILENCE_MS } from "@/saved-movie/saver";
import {
	DB_NAME,
	DB_VERSION,
	MOVIES,
	pieceCount,
	pieceLength,
	PIECES,
	type SavedMovie,
} from "@/saved-movie/store";

const FILE = Uint8Array.from({ length: 1050 }, (_, i) => (i * 7) % 251);
const MOVIE: SavedMovie = {
	id: "Boogie-Nights-1997-240p.mp4",
	room: "Boogie-Nights-1997.json",
	name: "mini",
	height: 240,
	bytes: FILE.length,
	pieceBytes: 100,
	whole: false,
};
const digest = (data: ArrayBuffer) => Promise.resolve(new Uint8Array(data).join());
const sumsOf = () =>
	Promise.all(
		Array.from({ length: pieceCount(MOVIE) }, (_, i) =>
			digest(FILE.slice(i * 100, i * 100 + pieceLength(MOVIE, i)).buffer),
		),
	);

/** What the line does with one request: sends it all, some of it, nothing, or something else. */
type Behaviour =
	| "fine"
	| { breaksAfter: number }
	| "refused"
	| "silent"
	| "sign-in page"
	| "gone"
	| "other size"
	| "garbled";

function setUp(behave: (request: number, from: number) => Behaviour = () => "fine") {
	const disk = new Map<number, ArrayBuffer>();
	const asked: string[] = [];
	const deps: SaverDeps = {
		fetch: ((_url: string, init: RequestInit) => {
			const range = (init.headers as Record<string, string>).Range;
			asked.push(range);
			const [from, to] = range.replace("bytes=", "").split("-").map(Number);
			const how = behave(asked.length, from);
			if (how === "refused") {
				return Promise.reject(new TypeError("Load failed"));
			}
			if (how === "silent") {
				return new Promise((_, reject) => {
					init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
				});
			}
			if (how === "sign-in page" || how === "gone") {
				const status = how === "gone" ? 404 : 200;
				return Promise.resolve(new Response("<html>", { status }));
			}
			let bytes = FILE.slice(from, to + 1);
			if (how === "garbled") {
				bytes = bytes.map(b => b ^ 1);
			}
			const total = how === "other size" ? 999 : FILE.length;
			const breaksAfter = typeof how === "object" ? how.breaksAfter : null;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(bytes.slice(0, breaksAfter ?? bytes.length));
					if (breaksAfter === null) {
						controller.close();
					}
				},
				pull(controller) {
					controller.error(new Error("dropped"));
				},
			});
			return Promise.resolve(
				new Response(body, {
					status: 206,
					headers: { "Content-Range": `bytes ${from}-${to}/${total}` },
				}),
			);
		}) as typeof fetch,
		digest,
		put: async (_id, index, data) => {
			disk.set(index, data.slice(0));
		},
		get: async (_id, index) => disk.get(index),
		drop: async (_id, index) => {
			disk.delete(index);
		},
		now: () => performance.now(),
	};
	const saver = async (have = new Set<number>(), over: Partial<SaverDeps> = {}) =>
		new MovieSaver(MOVIE, "https://films.test/x.mp4", await sumsOf(), have, {
			...deps,
			...over,
		});
	const onDisk = () =>
		Array.from({ length: pieceCount(MOVIE) }, (_, i) => [
			...new Uint8Array(disk.get(i) ?? new ArrayBuffer(0)),
		]).flat();
	return { saver, disk, asked, onDisk };
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});
afterEach(() => {
	vi.useRealTimers();
});

/** Lets a save run to its end, however many waits it takes. */
async function finish<T>(running: Promise<T>): Promise<T> {
	let settled = false;
	const watched = running.finally(() => {
		settled = true;
	});
	watched.catch(() => undefined);
	for (let i = 0; i < 2000 && !settled; i++) {
		await vi.advanceTimersByTimeAsync(500);
	}
	return watched;
}

describe("MovieSaver", () => {
	it("saves the whole movie, the short last piece too", async () => {
		const { saver, onDisk, asked } = setUp();
		expect(await finish((await saver()).run())).toBe(true);
		expect(onDisk()).toEqual([...FILE]);
		expect(asked).toHaveLength(11);
		expect(asked).toContain("bytes=1000-1049");
	});

	it("goes on from the byte a piece broke off at", async () => {
		const { saver, onDisk, asked } = setUp(n => (n === 1 ? { breaksAfter: 37 } : "fine"));
		expect(await finish((await saver()).run())).toBe(true);
		expect(onDisk()).toEqual([...FILE]);
		expect(asked[0]).toBe("bytes=0-99");
		expect(asked).toContain("bytes=37-99");
	});

	it.each<[string, Behaviour]>([
		["a line that drops", "refused"],
		["a hotel's sign-in page", "sign-in page"],
	])("keeps trying through %s, and ends with the right movie", async (_name, trouble) => {
		const { saver, onDisk } = setUp(n => (n < 40 ? trouble : "fine"));
		expect(await finish((await saver()).run())).toBe(true);
		expect(onDisk()).toEqual([...FILE]);
	});

	it("gives up on a silent line and asks again", async () => {
		const { saver, asked } = setUp(n => (n <= 3 ? "silent" : "fine"));
		const running = (await saver()).run();
		await vi.advanceTimersByTimeAsync(SILENCE_MS - 100);
		expect(asked).toHaveLength(3);
		expect(await finish(running)).toBe(true);
	});

	it("asks only for what is missing after a reload", async () => {
		const first = setUp();
		await finish((await first.saver()).run());
		const second = setUp();
		for (const i of [0, 1, 2, 5]) {
			second.disk.set(i, first.disk.get(i) as ArrayBuffer);
		}
		expect(await finish((await second.saver(new Set([0, 1, 2, 5]))).run())).toBe(true);
		expect(second.asked).toHaveLength(7);
		expect(second.asked).not.toContain("bytes=0-99");
		expect(second.onDisk()).toEqual([...FILE]);
	});

	it("fetches a piece again when it isn't what it should be", async () => {
		const { saver, onDisk } = setUp(n => (n === 2 ? "garbled" : "fine"));
		expect(await finish((await saver()).run())).toBe(true);
		expect(onDisk()).toEqual([...FILE]);
	});

	it("finds a piece that went bad on the device, at the check of the whole", async () => {
		const { saver, disk, onDisk, asked } = setUp();
		for (let i = 0; i < 11; i++) {
			disk.set(i, FILE.slice(i * 100, i * 100 + pieceLength(MOVIE, i)).buffer);
		}
		disk.set(4, new ArrayBuffer(100));
		disk.delete(7);
		const have = new Set(Array.from({ length: 11 }, (_, i) => i));
		expect(await finish((await saver(have)).run())).toBe(true);
		expect(asked.sort()).toEqual(["bytes=400-499", "bytes=700-799"]);
		expect(onDisk()).toEqual([...FILE]);
	});

	it.each<[string, Behaviour]>([
		["gone", "gone"],
		["another size", "other size"],
		["other bytes every time", "garbled"],
	])("stops when the movie on the server is %s", async (_name, how) => {
		const { saver } = setUp(() => how);
		const error = await finish((await saver()).run()).catch(e => e);
		expect(problemOf(error)).toBe("changed");
	});

	it("says so when the device is full", async () => {
		const { saver } = setUp();
		const put = () => Promise.reject(new DOMException("no", "QuotaExceededError"));
		const error = await finish((await saver(new Set(), { put })).run()).catch(e => e);
		expect(problemOf(error)).toBe("full");
	});

	it("fetches what is needed first, then on from there, then the rest", async () => {
		const { saver, asked } = setUp();
		const mine = await saver();
		mine.wantFrom(8);
		await finish(mine.run());
		expect(asked.slice(0, 4).map(r => r.split("=")[1])).toEqual([
			"800-899",
			"900-999",
			"1000-1049",
			"0-99",
		]);
	});

	it("stops at once when cancelled, also while it waits for the line", async () => {
		const { saver, asked } = setUp(() => "refused");
		const mine = await saver();
		const running = mine.run();
		await vi.advanceTimersByTimeAsync(20_000);
		const before = asked.length;
		mine.cancel();
		expect(await running).toBe(false);
		expect(asked).toHaveLength(before);
	});

	it("counts half a piece as progress, and tells when nothing comes in", async () => {
		const { saver } = setUp(n => (n === 1 ? { breaksAfter: 40 } : "silent"));
		const mine = await saver(new Set([5]));
		const running = mine.run();
		await vi.advanceTimersByTimeAsync(10);
		expect(mine.progress()).toMatchObject({ saved: 140, bytes: 1050, waiting: false });
		await vi.advanceTimersByTimeAsync(6000);
		expect(mine.progress().waiting).toBe(true);
		mine.cancel();
		await running;
	});
});

describe("starting before all of it is here", () => {
	const movie = { ...MOVIE, bytes: 190_000_000, pieceBytes: 1_000_000 };
	const LENGTH = 9333;
	const rate = movie.bytes / LENGTH;
	const pieces = (from: number, count: number) =>
		new Set(Array.from({ length: count }, (_, i) => from + i));

	it("needs a minute ahead and a line faster than the movie", () => {
		expect(canStartEarly(movie, pieces(20, 2), 20, LENGTH, rate * 2)).toBe(true);
		expect(canStartEarly(movie, pieces(20, 1), 20, LENGTH, rate * 2)).toBe(false);
		expect(canStartEarly(movie, pieces(20, 2), 20, LENGTH, rate * 1.1)).toBe(false);
	});

	it("doesn't count what lies after a hole, or before the spot", () => {
		expect(canStartEarly(movie, new Set([20, 22, 23]), 20, LENGTH, rate * 2)).toBe(false);
		expect(canStartEarly(movie, pieces(0, 20), 20, LENGTH, rate * 2)).toBe(false);
	});

	it("starts on any line once the rest of the movie is here", () => {
		expect(canStartEarly(movie, pieces(150, 40), 150, LENGTH, 0)).toBe(true);
	});
});

describe("indexLength", () => {
	const box = (name: string, size: number) => {
		const b = new Uint8Array(Math.min(size, 64));
		new DataView(b.buffer).setUint32(0, size);
		b.set(
			[...name].map(c => c.charCodeAt(0)),
			4,
		);
		return [...b];
	};

	it("is everything up to the end of the index", () => {
		expect(
			indexLength(new Uint8Array([...box("ftyp", 32), ...box("moov", 6_486_822)]).buffer),
		).toBe(6_486_854);
	});

	it("is unknown when the picture comes first", () => {
		expect(
			indexLength(new Uint8Array([...box("ftyp", 32), ...box("mdat", 5000)]).buffer),
		).toBeNull();
	});

	it("is unknown for something that isn't a video", () => {
		expect(indexLength(new Uint8Array(64).buffer)).toBeNull();
	});
});

it("the service worker reads the database this writes", () => {
	const worker = readFileSync(path.resolve(__dirname, "../../public/movie-sw.js"), "utf8");
	for (const line of [
		`const DB_NAME = "${DB_NAME}";`,
		`const DB_VERSION = ${DB_VERSION};`,
		`const MOVIES = "${MOVIES}";`,
		`const PIECES = "${PIECES}";`,
	]) {
		expect(worker).toContain(line);
	}
});
