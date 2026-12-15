/** What people call a movie's sizes. Heights like "480p" say nothing to most. */
export type VersionName = "mini" | "small" | "medium" | "large" | "full";

/** The same names the file server gives its downloads, so a file can be recognised by its name. */
export function versionName(height: number): VersionName {
	if (height <= 260) {
		return "mini";
	}
	if (height <= 400) {
		return "small";
	}
	if (height <= 500) {
		return "medium";
	}
	return height <= 800 ? "large" : "full";
}

/** What the file server puts in a download's name for each size. */
const NAMES_IN_FILES: Record<VersionName, string> = {
	mini: "(240p)",
	small: "(small)",
	medium: "(medium)",
	large: "(large)",
	full: "(full size)",
};

/** Whether a downloaded file says it is this size of the movie. */
export function isNamedAs(fileName: string, version: VersionName): boolean {
	return fileName.toLowerCase().includes(NAMES_IN_FILES[version]);
}

/** A file's size the way a phone shows it: "686 MB", "1.2 GB". */
export function fileSize(bytes: number): string {
	if (bytes < 1e9) {
		return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
	}
	return `${(bytes / 1e9).toFixed(1)} GB`;
}
