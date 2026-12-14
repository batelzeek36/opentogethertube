import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	loadVersions,
	matchFile,
	type MovieVersion,
	resetDeviceMovie,
	useDeviceMovie,
} from "@/util/device-movie";
import { fileSize, versionName } from "@/util/movie-size";

const ROOM = { url: "https://films.test/secret/Boogie-Nights-1997.json", length: 9333 };
const at = (file: string) => `https://films.test/secret/${file}`;
const versions: MovieVersion[] = [
	{ url: at("Boogie-Nights-1997-240p.mp4"), height: 240, name: "mini", bytes: 190 },
	{ url: at("Boogie-Nights-1997-360p.mp4"), height: 360, name: "small", bytes: 686 },
	{ url: at("Boogie-Nights-1997-480p.mp4"), height: 480, name: "medium", bytes: 1165 },
];
const file = (size: number, name = "Boogie Nights (small).mp4") =>
	new File([new Uint8Array(size)], name, { type: "video/mp4" });

/** What the browser finds when it opens a file: its length, or that it can't play it. */
let opens: number | "broken" = 9333.29;

beforeEach(() => {
	resetDeviceMovie();
	localStorage.clear();
	opens = 9333.29;
	let made = 0;
	URL.createObjectURL = vi.fn(() => `blob:copy-${++made}`);
	URL.revokeObjectURL = vi.fn();
	vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
		this: HTMLMediaElement,
	) {
		if (!this.getAttribute("src")) {
			return;
		}
		if (opens === "broken") {
			queueMicrotask(() => this.onerror?.(new Event("error")));
			return;
		}
		Object.defineProperty(this, "duration", { configurable: true, value: opens });
		queueMicrotask(() => this.onloadedmetadata?.(new Event("loadedmetadata")));
	});
});

describe("matchFile", () => {
	it.each([
		[190, "mini"],
		[686, "small"],
		[1165, "medium"],
	])("knows the %d byte file as %s, whatever it is called", (size, name) => {
		expect(matchFile({ size, name: "video-3.mp4" }, versions)).toMatchObject({
			version: { name },
		});
	});

	it("says a smaller file by that name is unfinished", () => {
		expect(matchFile({ size: 400, name: "Boogie Nights (small).mp4" }, versions)).toEqual({
			problem: { kind: "unfinished", bytes: 400, expected: 686 },
		});
	});

	it("tells from its name which size an unfinished file was going to be", () => {
		const expected = (name: string) =>
			(matchFile({ size: 40, name }, versions) as { problem: { expected: number } }).problem
				.expected;
		expect(expected("Boogie Nights (small) 2.mp4")).toBe(686);
		expect(expected("Boogie Nights (medium).mp4")).toBe(1165);
		expect(expected("Boogie Nights (240p).mp4")).toBe(190);
		expect(expected("Boogie Nights.mp4")).toBe(190);
	});

	it.each([
		[400, "holiday.mp4"],
		[9000, "Boogie Nights.mp4"],
	])("takes a file of %d bytes called %s for another file", (size, name) => {
		expect(matchFile({ size, name }, versions)).toEqual({ problem: { kind: "other-file" } });
	});

	it("is unsure when a size is missing", () => {
		const gap = versions.map((v, i) => (i === 1 ? { ...v, bytes: null } : v));
		expect(matchFile({ size: 5, name: "x.mp4" }, gap)).toEqual({ unsure: true });
		expect(matchFile({ size: 5, name: "x.mp4" }, [])).toEqual({ unsure: true });
	});
});

describe("loadVersions", () => {
	it("lists sources and save-only files, smallest first, and asks for nothing but the manifest", async () => {
		const asked: unknown[] = [];
		vi.stubGlobal("fetch", (...args: unknown[]) => {
			asked.push(args);
			const manifest = {
				sources: [
					{ url: at("B-1080p.mp4"), quality: 1080, bytes: 7210 },
					{ url: at("B-360p.mp4"), quality: 360, bytes: 686 },
					{ url: at("B-720p.mp4"), quality: 720 },
				],
				downloads: [{ url: at("B-mini.mp4"), quality: 360, name: "mini", bytes: 390 }],
			};
			return Promise.resolve({ ok: true, json: () => Promise.resolve(manifest) });
		});
		const found = await loadVersions(ROOM.url, "application/json");
		expect(found.map(v => [v.name, v.height, v.bytes])).toEqual([
			["mini", 360, 390],
			["small", 360, 686],
			["full", 1080, 7210],
			["large", 720, null],
		]);
		// Asking the server for a video's size makes Cloudflare fetch all of it from us.
		expect(asked).toEqual([[ROOM.url]]);
	});

	it("treats a room with one plain file as its only version, and asks for nothing", async () => {
		const fetched = vi.fn();
		vi.stubGlobal("fetch", fetched);
		expect(await loadVersions(at("Tree.mp4"), "video/mp4")).toEqual([
			{ url: at("Tree.mp4"), height: 0, name: "full", bytes: null },
		]);
		expect(fetched).not.toHaveBeenCalled();
	});
});

describe("picking a file", () => {
	const device = useDeviceMovie();

	it("plays the right file, and remembers after a reload that there was one", async () => {
		expect(await device.pick(file(686), ROOM, versions)).toBe(true);
		expect(device.movie.value).toMatchObject({ room: ROOM.url, version: { name: "small" } });
		expect(device.wanted.value).toBe(true);
		expect(device.wasUsedFor(ROOM.url)).toBe(true);
		expect(device.wasUsedFor(at("Other-Movie.json"))).toBe(false);
		// The link is a secret, so only the movie's name is written down.
		expect(JSON.stringify({ ...localStorage })).not.toContain("secret");
	});

	it("refuses a file of the right size that runs another length", async () => {
		opens = 5400;
		expect(await device.pick(file(686), ROOM, versions)).toBe(false);
		expect(device.problem.value).toEqual({ kind: "other-length", seconds: 5400 });
		expect(device.movie.value).toBeNull();
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:copy-1");
	});

	it("lets the exact size settle it when the browser can't tell the length", async () => {
		opens = "broken";
		expect(await device.pick(file(190), ROOM, versions)).toBe(true);
	});

	it("goes by the length alone when the sizes are unknown", async () => {
		expect(await device.pick(file(5), ROOM, [])).toBe(true);
		resetDeviceMovie();
		opens = "broken";
		expect(await device.pick(file(5), ROOM, [])).toBe(false);
		expect(device.problem.value).toEqual({ kind: "other-file" });
	});

	it("asks for the file after a reload, until it is there or the viewer would rather stream", async () => {
		expect(device.asksFor(ROOM.url)).toBe(false);
		await device.pick(file(686), ROOM, versions);
		expect(device.asksFor(ROOM.url)).toBe(false);
		resetDeviceMovie();
		expect(device.asksFor(ROOM.url)).toBe(true);
		expect(device.asksFor(at("Other-Movie.json"))).toBe(false);
		device.stop();
		expect(device.asksFor(ROOM.url)).toBe(false);
	});

	it("keeps the copy at hand when switching to the internet and back", async () => {
		await device.pick(file(686), ROOM, versions);
		device.stop();
		expect([device.wanted.value, device.movie.value !== null]).toEqual([false, true]);
		device.resume();
		expect(device.wanted.value).toBe(true);
	});

	it("goes back to the internet when the copy won't play", async () => {
		await device.pick(file(686), ROOM, versions);
		await device.failed();
		expect(device.wanted.value).toBe(false);
		expect(device.problem.value).toEqual({ kind: "unplayable" });
	});

	it("tries the other way to play a saved copy before giving up on it", async () => {
		const version = versions[0];
		const copy = { room: ROOM.url, version, from: "saved" as const };
		const other = { ...copy, url: "blob:whole" };
		device.playSaved({ ...copy, url: "/saved-movie/x", otherwise: async () => other });
		await device.failed();
		expect([device.wanted.value, device.movie.value?.url]).toEqual([true, "blob:whole"]);
		await device.failed();
		expect([device.wanted.value, device.problem.value]).toEqual([
			false,
			{ kind: "unplayable" },
		]);
	});

	it("blames nothing when a copy that is still coming in runs out", async () => {
		device.playSaved({
			room: ROOM.url,
			version: versions[0],
			url: "/saved-movie/x",
			from: "saved",
			unfinished: () => true,
		});
		await device.failed();
		expect([device.wanted.value, device.problem.value]).toEqual([false, null]);
	});

	it("lets go of the old file when another is picked", async () => {
		await device.pick(file(686), ROOM, versions);
		const first = device.movie.value?.url;
		await device.pick(file(1165), ROOM, versions);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith(first);
	});
});

describe("movie sizes", () => {
	it.each([
		[240, "mini"],
		[360, "small"],
		[480, "medium"],
		[720, "large"],
		[1080, "full"],
		[2160, "full"],
	])("calls %dp %s", (height, name) => {
		expect(versionName(height)).toBe(name);
	});

	it("writes sizes the way a phone does", () => {
		expect([685_882_271, 1_165_387_317, 12].map(fileSize)).toEqual([
			"686 MB",
			"1.2 GB",
			"1 MB",
		]);
	});
});
