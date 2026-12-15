import { onUnmounted, type Ref, ref, watch } from "vue";
import type { PlaybackReport } from "ott-common/models/playback";
import { calculateCurrentPosition } from "ott-common/timestamp";
import type { MediaPlayerV2, MediaPlayerWithSyncRate } from "./media-player";
import { useConnection } from "@/plugins/connection";
import { useStore } from "@/store";
import { DriftCorrector } from "@/util/drift-correction";
import { FreeRun } from "@/util/free-run";
import { type PatientState, PatientSync } from "@/util/patient-sync";
import { roomClock } from "@/util/room-clock";
import { useRoomApi } from "@/util/roomapi";
import { noteState, startStateLog, stopStateLog } from "@/util/state-log";

const PAUSED_CHECK_MS = 250;
/** Others are told this often at most. Being behind changes slowly, and everyone gets the message. */
const REPORT_EVERY_MS = 3000;
/** Less than this is nothing anyone would notice across two screens. */
const BEHIND_FROM_SECONDS = 2;

interface RoomSyncOptions {
	player: MediaPlayerV2;
	/** Where the room is, updated several times a second while it plays. */
	truePosition: Readonly<Ref<number>>;
	/** The browser is waiting for a tap before it lets the movie play. */
	blocked: Readonly<Ref<boolean>>;
	/** How much of the movie is saved on this device, while that is going on. */
	saving?: () => number | null;
}

const round = (seconds: number) => Math.round(seconds * 100) / 100;

/** Keeps this viewer's player where the room is, and lets the others know when it isn't. */
export function useRoomSync({ player, truePosition, blocked, saving }: RoomSyncOptions) {
	const store = useStore();
	const connection = useConnection();
	const roomapi = useRoomApi(connection);
	const corrector = new DriftCorrector();
	const patient = new PatientSync();
	const freeRun = new FreeRun();
	let lastDrift = 0;
	/** Jumping didn't keep this player with the room, so it is on the patient way from here on. */
	let jumpsFail = false;
	const patientState = ref<PatientState>("idle");
	/** Whole seconds behind the room, 0 when in step. */
	const behind = ref(0);

	/** Where the room is at this very moment. The position shown on screen is up to a tick old. */
	function roomNow(): number {
		const { currentSource, isPlaying, playbackPosition, playbackSpeed, playbackStartTime } =
			store.state.room;
		if (!currentSource) {
			return 0;
		}
		return isPlaying
			? calculateCurrentPosition(
					playbackStartTime,
					new Date(),
					playbackPosition,
					playbackSpeed,
				)
			: playbackPosition;
	}

	async function follow(): Promise<void> {
		if (!player.isPlayerPresent()) {
			return;
		}
		const currentTime = await player.getPosition();
		const roomPosition = roomNow();
		const drift = roomPosition - currentTime;
		if (Number.isNaN(drift)) {
			console.error("player diff is NaN, this is a bug", roomPosition, currentTime);
			return;
		}
		const syncRatePlayer = player.getSyncRatePlayer();
		if (syncRatePlayer && !syncRatePlayer.hasMovie()) {
			return;
		}
		lastDrift = drift;
		if (!syncRatePlayer) {
			if (Math.abs(drift) > 1 && !blocked.value) {
				player.setPosition(roomPosition);
			}
			return;
		}
		const isPlaying = store.state.room.isPlaying;
		behind.value =
			isPlaying && !blocked.value && drift >= BEHIND_FROM_SECONDS ? Math.round(drift) : 0;
		if (syncRatePlayer.isOnDevice()) {
			followFreely(syncRatePlayer, roomPosition, drift);
			return;
		}
		if (jumpsFail || syncRatePlayer.isOnSlowLine()) {
			followPatiently(syncRatePlayer, roomPosition, drift);
			return;
		}
		patientState.value = "idle";
		syncRatePlayer.setHold(false);
		const { seek, rate, lead, struggling } = corrector.step({
			drift,
			roomSpeed: store.state.room.playbackSpeed,
			roomPlaying: isPlaying,
			blocked: blocked.value,
			settled: syncRatePlayer.isSettled(),
			canAdjustRate: syncRatePlayer.canAdjustRate(),
			now: performance.now(),
		});
		syncRatePlayer.setSyncRate(rate);
		if (seek) {
			jumpTo(roomPosition + lead, "stream");
		}
		if (struggling) {
			jumpsFail = true;
			patient.reset();
			syncRatePlayer.noteSyncTrouble();
		}
	}

	function jumpTo(position: number, why: string): void {
		const end = store.state.room.currentSource?.length ?? Number.POSITIVE_INFINITY;
		noteState("jump", { why, by: round(position - player.getPositionNow()) });
		player.setPosition(Math.min(position, end));
	}

	/** A movie on the device is left to play. See FreeRun. */
	function followFreely(
		syncRatePlayer: MediaPlayerWithSyncRate,
		roomPosition: number,
		drift: number,
	): void {
		patientState.value = "idle";
		syncRatePlayer.setHold(false);
		syncRatePlayer.setSyncRate(store.state.room.playbackSpeed);
		const jump = freeRun.step({
			drift,
			roomPlaying: store.state.room.isPlaying,
			moves: store.state.room.moves,
			landed: syncRatePlayer.hasLanded(),
			running: syncRatePlayer.canAdjustRate(),
			blocked: blocked.value,
			messageDelay: roomClock.messageSeconds(),
			landingTime: syncRatePlayer.landingSeconds(),
			now: performance.now(),
		});
		if (jump) {
			jumpTo(roomPosition + jump.lead, jump.why);
		}
	}

	let seenMoves = store.state.room.moves;
	function followPatiently(
		syncRatePlayer: MediaPlayerWithSyncRate,
		roomPosition: number,
		drift: number,
	): void {
		const moved = store.state.room.moves !== seenMoves;
		seenMoves = store.state.room.moves;
		const step = patient.step({
			drift,
			roomSpeed: store.state.room.playbackSpeed,
			roomPlaying: store.state.room.isPlaying,
			blocked: blocked.value,
			ahead: syncRatePlayer.loadedFrom(roomPosition - drift),
			roomIsLoaded: syncRatePlayer.loadedFrom(roomPosition) > 0,
			moved,
			now: performance.now(),
		});
		patientState.value = step.state;
		syncRatePlayer.setSyncRate(step.rate);
		syncRatePlayer.setHold(step.hold);
		if (step.seek) {
			jumpTo(roomPosition + step.lead, "slow line");
		}
	}

	watch(truePosition, () => follow());
	// The position stops changing when the room pauses, and the player must not stay off speed.
	watch(
		() => [store.state.room.isPlaying, blocked.value],
		() => follow(),
	);
	// By name: a reconnect brings the same movie as a new object, and that changes nothing here.
	const movieId = () => {
		const source = store.state.room.currentSource;
		return source ? `${source.service}:${source.id}` : null;
	};
	watch(movieId, () => {
		corrector.reset();
		patient.reset();
		freeRun.reset();
		jumpsFail = false;
	});
	// Streaming or from a file on the device: what was learned about one says nothing of the other.
	watch(
		() => player.getSyncRatePlayer()?.isOnDevice(),
		onDevice => {
			corrector.reset();
			patient.reset();
			freeRun.reset();
			noteState("movie from", { device: onDevice ?? false });
		},
	);

	// While the room is paused its position stands still, so the watcher above stays silent. A copy on
	// the device has one thing left to do then: go to where it starts best from.
	const pausedCheck = setInterval(() => {
		if (!store.state.room.isPlaying && player.getSyncRatePlayer()?.isOnDevice()) {
			void follow();
		}
	}, PAUSED_CHECK_MS);

	let lastReport = "";
	function report() {
		if (!connection.connected.value || !store.state.users.you.id) {
			return;
		}
		const next: PlaybackReport = {
			behind: behind.value,
			onDevice: player.getSyncRatePlayer()?.isOnDevice() ?? false,
			saving: saving?.() ?? null,
		};
		const text = JSON.stringify(next);
		if (text !== lastReport) {
			lastReport = text;
			roomapi.reportPlayback(next);
		}
	}
	// Every connect makes a new person in the room, who has said nothing yet.
	watch(
		() => store.state.users.you.id,
		() => {
			lastReport = "";
		},
	);
	const reporting = setInterval(report, REPORT_EVERY_MS);

	watch(
		movieId,
		() => {
			const source = store.state.room.currentSource;
			const url = source?.service === "direct" ? (source.src_url ?? source.id) : null;
			if (url) {
				startStateLog(url, () => ({
					...player.getSyncRatePlayer()?.describe(),
					room: store.state.room.isPlaying,
					off: round(lastDrift),
					tap: blocked.value,
					sync: patientState.value,
					connected: connection.connected.value,
				}));
			} else {
				stopStateLog();
			}
		},
		{ immediate: true },
	);
	watch(
		() => store.state.room.isPlaying,
		plays => noteState(plays ? "room plays" : "room pauses"),
	);

	onUnmounted(() => {
		stopStateLog();
		clearInterval(pausedCheck);
		clearInterval(reporting);
	});

	return { behind, patientState };
}
