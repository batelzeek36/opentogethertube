/**
 * How many bytes at the front of a video file have to be there before any of it plays: its index, up
 * to where the picture and sound begin. Null if that can't be told from the given start of the file,
 * or the index isn't in front.
 */
export function indexLength(start: ArrayBuffer): number | null {
	const view = new DataView(start);
	let at = 0;
	let index: number | null = null;
	while (at + 16 <= view.byteLength) {
		const name = view.getUint32(at + 4);
		const short = view.getUint32(at);
		const size = short === 1 ? Number(view.getBigUint64(at + 8)) : short;
		if (name === MDAT) {
			return index;
		}
		if (size < 8) {
			return null;
		}
		at += size;
		if (name === MOOV) {
			index = at;
		}
	}
	return index;
}

/** "moov", the index, and "mdat", the picture and sound. */
const MOOV = 0x6d6f6f76;
const MDAT = 0x6d646174;
