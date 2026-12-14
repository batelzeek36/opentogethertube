import { onUnmounted, type Ref, ref, watch } from "vue";
import type { PlaybackReport } from "ott-common/models/playback";
import type { MediaPlayerV2, MediaPlayerWithSyncRate } from "./media-player";
import { useConnection } from "@/plugins/connection";
import { useStore } from "@/store";
import { DriftCorrector } from "@/util/drift-correction";
import { MOVED_FROM_SECONDS, type PatientState, PatientSync } from "@/util/patient-sync";
import { useRoomApi } from "@/util/roomapi";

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

/** Keeps this viewer's player where the room is, and lets the others know when it isn't. */
export function useRoomSync({ player, truePosition, blocked, saving }: RoomSyncOptions) {
	const store = useStore();
	const connection = useConnection();
	const roomapi = useRoomApi(connection);
	const corrector = new DriftCorrector();
	const patient = new PatientSync();
	/** Jumping didn't keep this player with the room, so it is on the patient way from here on. */
	let jumpsFail = false;
	const patientState = ref<PatientState>("idle");
	/** Whole seconds behind the room, 0 when in step. */
	const behind = ref(0);

	async function follow(roomPosition: number): Promise<void> {
		if (!player.isPlayerPresent()) {
			return;
		}
		const currentTime = await player.getPosition();
		const drift = roomPosition - currentTime;
		if (Number.isNaN(drift)) {
			console.error("player diff is NaN, this is a bug", roomPosition, currentTime);
			return;
		}
		const syncRatePlayer = player.getSyncRatePlayer();
		if (!syncRatePlayer) {
			if (Math.abs(drift) > 1 && !blocked.value) {
				player.setPosition(roomPosition);
			}
			return;
		}
		const isPlaying = store.state.room.isPlaying;
		behind.value =
			isPlaying && !blocked.value && drift >= BEHIND_FROM_SECONDS ? Math.round(drift) : 0;
		const moved = noteRoomMove(roomPosition);
		if (!syncRatePlayer.isOnDevice() && (jumpsFail || syncRatePlayer.isOnSlowLine())) {
			followPatiently(syncRatePlayer, roomPosition, drift, moved);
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
			onDevice: syncRatePlayer.isOnDevice(),
			now: performance.now(),
		});
		syncRatePlayer.setSyncRate(rate);
		if (seek) {
			const end = store.state.room.currentSource?.length ?? Number.POSITIVE_INFINITY;
			player.setPosition(Math.min(roomPosition + lead, end));
		}
		if (struggling) {
			jumpsFail = true;
			patient.reset();
			syncRatePlayer.noteSyncTrouble();
		}
	}

	function followPatiently(
		syncRatePlayer: MediaPlayerWithSyncRate,
		roomPosition: number,
		drift: number,
		moved: boolean,
	): void {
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
			const end = store.state.room.currentSource?.length ?? Number.POSITIVE_INFINITY;
			player.setPosition(Math.min(roomPosition + step.lead, end));
		}
	}

	let lastRoom: { position: number; at: number } | null = null;
	/** Whether the room is somewhere it couldn't have got to by playing: somebody moved the movie. */
	function noteRoomMove(position: number): boolean {
		const at = performance.now();
		const played = lastRoom && store.state.room.isPlaying ? (at - lastRoom.at) / 1000 : 0;
		const expected = lastRoom && lastRoom.position + played * store.state.room.playbackSpeed;
		lastRoom = { position, at };
		return expected !== null && Math.abs(position - expected) > MOVED_FROM_SECONDS + 0.5;
	}

	watch(truePosition, follow);
	// The position stops changing when the room pauses, and the player must not stay off speed.
	watch(
		() => [store.state.room.isPlaying, blocked.value],
		() => follow(truePosition.value),
	);
	watch(
		() => store.state.room.currentSource,
		() => {
			corrector.reset();
			patient.reset();
			jumpsFail = false;
			lastRoom = null;
		},
	);
	// Streaming or from a file on the device: what was learned about one says nothing of the other.
	watch(
		() => player.getSyncRatePlayer()?.isOnDevice(),
		() => corrector.reset(),
	);

	// A pause takes a moment to arrive, so the player stops a little past the room. A copy on the
	// device can go to the very spot, which the position watcher won't ask for: it isn't moving.
	const pausedCheck = setInterval(() => {
		if (!store.state.room.isPlaying && player.getSyncRatePlayer()?.isOnDevice()) {
			void follow(truePosition.value);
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

	onUnmounted(() => {
		clearInterval(pausedCheck);
		clearInterval(reporting);
	});

	return { behind, patientState };
}
