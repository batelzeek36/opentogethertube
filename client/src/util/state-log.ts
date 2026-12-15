/**
 * Tells our own server how the movie plays here, so that trouble on somebody's phone can be looked
 * up instead of guessed at. It says what the player does, under a number made up for this page. No
 * names, no chat, no addresses.
 */
const SEND_EVERY_MS = 5000;
const KEEP_MOST = 200;
const SYSTEM = /(?:iPhone OS|CPU OS|Android|Mac OS X|Windows NT) [\d_.]+/;
const BROWSER = /(?:Version|Firefox|Chrome|CriOS)\/[\d.]+/;

type Facts = Record<string, string | number | boolean | null | undefined>;

const page = Math.random().toString(36).slice(2, 8);
const openedAt = performance.now();
let address: string | null = null;
let waiting: Facts[] = [];
let look: (() => Facts) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** The phone's system and browser by number, as the bugs differ from one to the next. */
function system(): string {
	const agent = navigator.userAgent;
	const os = SYSTEM.exec(agent)?.[0] ?? "other";
	const browser = BROWSER.exec(agent)?.[0] ?? "";
	return `${os} ${browser}`.trim();
}

/** Something happened to the player. */
export function noteState(what: string, facts: Facts = {}): void {
	if (waiting.length < KEEP_MOST) {
		waiting.push({ at: Math.round(performance.now() - openedAt), what, ...facts });
	}
}

function send(leaving = false): void {
	if (!address) {
		return;
	}
	if (look) {
		noteState("now", look());
	}
	const body = JSON.stringify({ page, system: system(), events: waiting });
	waiting = [];
	if (leaving) {
		navigator.sendBeacon?.(address, body);
		return;
	}
	// Late or lost on a bad line is fine. The movie comes first, so nothing is sent again.
	fetch(address, { method: "POST", body, priority: "low" } as RequestInit).catch(() => undefined);
}

const onHide = () => {
	if (document.visibilityState === "hidden") {
		noteState("page hidden");
		send(true);
	} else {
		noteState("page back");
	}
};

/** Starts telling about the player of this movie. Only movies from our own server have a log. */
export function startStateLog(movieUrl: string, facts: () => Facts): void {
	const url = new URL(movieUrl, location.href);
	address = url.origin === location.origin ? new URL("lab/state", url).href : null;
	look = facts;
	if (!timer && address) {
		timer = setInterval(send, SEND_EVERY_MS);
		document.addEventListener("visibilitychange", onHide);
	}
}

export function stopStateLog(): void {
	if (timer) {
		send(true);
		clearInterval(timer);
		timer = null;
		document.removeEventListener("visibilitychange", onHide);
	}
	address = null;
	look = null;
}
