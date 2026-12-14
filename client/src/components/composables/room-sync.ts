import { onUnmounted, type Ref, ref, watch } from "vue";
import type { PlaybackReport } from "ott-common/models/playback";
import type { MediaPlayerV2 } from "./media-player";
import { useConnection } from "@/plugins/connection";
import { useStore } from "@/store";
import { DriftCorrector } from "@/util/drift-correction";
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
			syncRatePlayer.noteSyncTrouble();
		}
	}

	watch(truePosition, follow);
	// The position stops changing when the room pauses, and the player must not stay off speed.
	watch(
		() => [store.state.room.isPlaying, blocked.value],
		() => follow(truePosition.value),
	);
	watch(
		() => store.state.room.currentSource,
		() => corrector.reset(),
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

	return { behind };
}
