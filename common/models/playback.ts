/** What a viewer's player tells the room about itself, so people can see who needs a moment. */
export interface PlaybackReport {
	/** Whole seconds behind the room. 0 when in step. */
	behind: number;
	/** The movie comes from a file on the device, not over the internet. */
	onDevice: boolean;
	/** How much of the movie is saved on the device so far, in percent, while that is going on. */
	saving: number | null;
}

/** Past this it says nothing more than "far behind". */
export const BEHIND_MAX_SECONDS = 3600;

/**
 * The report to show others, or null if a client sent something else. It goes on everyone's screen,
 * so nothing but these values gets through.
 */
export function parsePlaybackReport(value: unknown): PlaybackReport | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const { behind, onDevice, saving } = value as Record<string, unknown>;
	if (typeof behind !== "number" || !Number.isFinite(behind) || typeof onDevice !== "boolean") {
		return null;
	}
	if (saving !== null && (typeof saving !== "number" || !Number.isFinite(saving))) {
		return null;
	}
	return {
		behind: Math.round(Math.min(Math.max(behind, 0), BEHIND_MAX_SECONDS)),
		onDevice,
		saving: saving === null ? null : Math.floor(Math.min(Math.max(saving, 0), 100)),
	};
}
