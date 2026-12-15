import type { Session } from "express-session";
import type { QueueItem, Video } from "./video.js";
import type { Grants } from "../permissions.js";
import type { Category } from "sponsorblock-api";
import type { ChatMessageId } from "./reactions.js";
import type { DeviceType } from "./device.js";
import type { PlaybackReport } from "./playback.js";

export enum Visibility {
	Public = "public",
	Unlisted = "unlisted",
	Private = "private",
}

export enum QueueMode {
	Manual = "manual",
	Vote = "vote",
	Loop = "loop",
	Dj = "dj",
}

export enum BehaviorOption {
	Always = 2,
	Prompt = 1,
	Never = 0,
}

export enum OttWebsocketError {
	AWAY = 1001,
	UNKNOWN = 4000,
	INVALID_CONNECTION_URL = 4001,
	ROOM_NOT_FOUND = 4002,
	ROOM_UNLOADED = 4003,
	MISSING_TOKEN = 4004,
	KICKED = 4005,
}

export enum PlayerStatus {
	none = "none",
	ready = "ready",
	buffering = "buffering",
	error = "error",
}

export type AuthToken = string;
export type MySession = Session & {
	username?: string;
	passport?: { user?: number };
	postLoginRedirect?: string;
};

export type ClientInfo = {
	id: ClientId;
	username?: string;
	user_id?: number;
	status?: PlayerStatus;
	device?: DeviceType;
	playback?: PlaybackReport;
};

/**
 * Settings that can be set through the "settings" UI.
 */
export interface RoomSettings {
	title: string;
	description: string;
	visibility: Visibility;
	queueMode: QueueMode;
	grants: Grants;
	autoSkipSegmentCategories: Category[];
	restoreQueueBehavior: BehaviorOption;
	enableVoteSkip: boolean;
	voiceEnabled: boolean;
	voiceMaxTalkSeconds: number;
	voiceSlowModeSeconds: number;
}

/**
 * Things that can be used in `Room`'s constructor. These must be remembered.
 */
export interface RoomOptions extends RoomSettings {
	name: string;
	isTemporary: boolean;
	owner: UserAccountAttributes | null;
	userRoles: Map<Role, Set<number>>;
	/** The queue as it was when the room was last unloaded. */
	prevQueue: QueueItem[] | null;
}

export type RoomUserInfo = {
	id: ClientId;
	name: string;
	isLoggedIn: boolean;
	status: PlayerStatus;
	role: Role;
	/** Unset when unknown, as for anyone on a tab older than this field. */
	device?: DeviceType;
	/** Unset until this person's player has said something, and on tabs older than this field. */
	playback?: PlaybackReport;
};

export enum Role {
	Administrator = 4,
	Moderator = 3,
	TrustedUser = 2,
	RegisteredUser = 1,
	UnregisteredUser = 0,
	Owner = -1,
}

export type ClientId = string;

export interface RoomEventContext {
	video?: Video;
	videos?: Video[];
	prevPosition?: number;
	queueIdx?: number;
	user?: RoomUserInfo;
}

export interface ChatMessage {
	id?: ChatMessageId;
	from: RoomUserInfo;
	text: string;
}

export interface UserAccountAttributes {
	id: number;
	username: string;
	email: string | null;
	salt: Buffer | null;
	hash: Buffer | null;
	discordId: string | null;
}
