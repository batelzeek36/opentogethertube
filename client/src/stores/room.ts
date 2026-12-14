import type { Module } from "vuex/types";
import { Grants } from "ott-common/permissions";
import { QueueMode, Visibility } from "ott-common/models/types";
import type { QueueItem } from "ott-common/models/video";
import dayjs, { type Dayjs } from "dayjs";
import type { ServerMessageSync } from "ott-common/models/messages";
import { deserializeMap, deserializeSet } from "ott-common/serialize";
import type { FullOTTStoreState } from "@/store";
import { VOICE_RULE_DEFAULTS } from "ott-common/models/voice";
import { roomClock } from "@/util/room-clock";

export interface RoomState {
	name: string;
	title: string;
	description: string;
	isTemporary: boolean;
	visibility: Visibility;
	queueMode: QueueMode;
	currentSource: QueueItem | null;
	queue: QueueItem[];
	isPlaying: boolean;
	playbackPosition: number;
	playbackSpeed: number;
	hasOwner: boolean;
	voteCounts?: Map<string, number>;
	/** When, on this device's clock, the movie was at playbackPosition. */
	playbackStartTime: Dayjs | undefined;
	/** The same moment on the server's clock, if the server said. */
	playbackAt: number | null;
	videoSegments?: {
		startTime: number;
		endTime: number;
		videoDuration: number;
		category: string;
	}[];
	grants: Grants;
	prevQueue: QueueItem[] | null;
	enableVoteSkip: boolean;
	votesToSkip: Set<string>;
	voiceEnabled: boolean;
	voiceMaxTalkSeconds: number;
	voiceSlowModeSeconds: number;
}

export const roomModule: Module<RoomState, FullOTTStoreState> = {
	namespaced: true,
	state: {
		name: "",
		title: "",
		description: "",
		isTemporary: false,
		visibility: Visibility.Unlisted,
		queueMode: QueueMode.Manual,
		currentSource: {} as QueueItem,
		queue: [],
		isPlaying: false,
		playbackPosition: 0,
		playbackSpeed: 1,
		hasOwner: false,
		voteCounts: undefined,
		playbackStartTime: undefined,
		playbackAt: null,
		grants: new Grants(),
		prevQueue: null,
		enableVoteSkip: false,
		votesToSkip: new Set(),
		videoSegments: [],
		voiceEnabled: VOICE_RULE_DEFAULTS.voiceEnabled,
		voiceMaxTalkSeconds: VOICE_RULE_DEFAULTS.voiceMaxTalkSeconds,
		voiceSlowModeSeconds: VOICE_RULE_DEFAULTS.voiceSlowModeSeconds,
	},
	mutations: {
		SYNC(state, stateupdate: Partial<RoomState>) {
			// HACK: this lets vue detect the changes and react to them
			Object.assign(state, stateupdate);
		},
	},
	actions: {
		sync(context, message: ServerMessageSync) {
			const stateupdate: Partial<RoomState> = {};
			if ("name" in message) {
				stateupdate.name = message.name;
			}
			if ("title" in message) {
				stateupdate.title = message.title;
			}
			if ("description" in message) {
				stateupdate.description = message.description;
			}
			if ("isTemporary" in message) {
				stateupdate.isTemporary = message.isTemporary;
			}
			if ("visibility" in message) {
				stateupdate.visibility = message.visibility;
			}
			if ("queueMode" in message) {
				stateupdate.queueMode = message.queueMode;
			}
			if ("isPlaying" in message) {
				stateupdate.isPlaying = message.isPlaying;
			}
			if ("playbackPosition" in message) {
				stateupdate.playbackPosition = message.playbackPosition;
			}
			if ("currentSource" in message) {
				stateupdate.currentSource = message.currentSource;
			}
			if ("queue" in message) {
				stateupdate.queue = message.queue;
			}
			if ("prevQueue" in message) {
				stateupdate.prevQueue = message.prevQueue;
			}
			if ("playbackSpeed" in message) {
				stateupdate.playbackSpeed = message.playbackSpeed;
			}
			if ("hasOwner" in message) {
				stateupdate.hasOwner = message.hasOwner;
			}
			if ("enableVoteSkip" in message) {
				stateupdate.enableVoteSkip = message.enableVoteSkip;
			}
			if ("voiceEnabled" in message) {
				stateupdate.voiceEnabled = message.voiceEnabled;
			}
			if ("voiceMaxTalkSeconds" in message) {
				stateupdate.voiceMaxTalkSeconds = message.voiceMaxTalkSeconds;
			}
			if ("voiceSlowModeSeconds" in message) {
				stateupdate.voiceSlowModeSeconds = message.voiceSlowModeSeconds;
			}
			if ("videoSegments" in message) {
				stateupdate.videoSegments = message.videoSegments;
			}
			if (
				message.isPlaying !== undefined &&
				this.state.room.isPlaying !== message.isPlaying
			) {
				if (message.isPlaying) {
					this.state.room.playbackStartTime = dayjs();
				}
			}
			if (
				(message.currentSource || message.playbackPosition !== undefined) &&
				this.state.room.isPlaying
			) {
				this.state.room.playbackStartTime = dayjs();
			}
			if ("currentSource" in message) {
				this.commit("PLAYBACK_BUFFER_RESET");
			}
			if (message.playbackPosition !== undefined) {
				stateupdate.playbackAt = message.at ?? null;
				const startedAt = message.at === undefined ? null : roomClock.toLocal(message.at);
				if (startedAt !== null) {
					stateupdate.playbackStartTime = dayjs(startedAt);
				}
			}
			if (message.voteCounts) {
				stateupdate.voteCounts = deserializeMap(message.voteCounts);
			}
			if (message.grants) {
				stateupdate.grants = new Grants(message.grants);
			}
			if (message.votesToSkip) {
				stateupdate.votesToSkip = deserializeSet(message.votesToSkip);
			}
			context.commit("SYNC", stateupdate);
		},
		/** The clock got more exact, so what the last message said happened at another moment. */
		retime(context) {
			const { playbackAt } = context.state;
			const startedAt = playbackAt === null ? null : roomClock.toLocal(playbackAt);
			if (startedAt !== null) {
				context.commit("SYNC", { playbackStartTime: dayjs(startedAt) });
			}
		},
	},
};
