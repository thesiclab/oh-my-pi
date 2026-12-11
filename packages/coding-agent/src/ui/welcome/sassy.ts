/**
 * Sassy the Sasquatch as pixel data: the walking pose (side-on, walking right,
 * head turned to the camera) at two sizes, and an ASCII fallback.
 * Original drawings. Pixels are square: a painter packs two pixel rows into
 * one terminal row with the palette's `Ink.cell`. No colour lives here.
 */

/** A 1-bit pixel sprite: `rows[y][x]` is `#` for fur, `.` for clear. */
export interface Sprite {
	/** Pixels; every row has this length. */
	readonly width: number;
	/** Pixels; always even, so the sprite fills whole terminal rows. */
	readonly height: number;
	readonly rows: readonly string[];
	/** Eye pixels `[x, y]`: fur pixels a painter recolours. Empty means no visible eyes. */
	readonly eyes: readonly (readonly [number, number])[];
	/** Which way the body faces: `right` walks toward +x. */
	readonly facing: "right" | "camera";
}

function sprite(art: string, eyes: Sprite["eyes"], facing: Sprite["facing"]): Sprite {
	const rows = art.trim().split("\n");
	return { width: rows[0]!.length, height: rows.length, rows, eyes, facing };
}

/** The walking pose at 16 px (8 terminal rows). */
export const SASSY_STRIDE: Sprite = sprite(
	`
..........##....
........#####...
......#######...
.....########...
....#########...
...##########...
..###########...
..##.#########..
.##..#######.##.
.##..#######..#.
.#...###.####.##
....###...###...
...###....###...
..###.....###...
####......####..
.#........#####.
`,
	[
		[10, 2],
		[12, 2],
	],
	"right",
);

/** The walking pose at 12 px (6 terminal rows), for narrow terminals. */
export const SASSY_STRIDE_SMALL: Sprite = sprite(
	`
.......##...
.....####...
...######...
...######...
..########..
.#########..
.##.#######.
.#.###.###.#
..###...##..
.###....##..
###.....###.
##......####
`,
	[
		[6, 2],
		[8, 2],
	],
	"right",
);

/** The walking pose in plain ASCII, for the `ascii` symbol preset. */
export const SASSY_ASCII: readonly string[] = ["   _o ", " _/#|\\", "  / \\_"];

/** Whether `(x, y)` is fur; out of bounds is clear. */
export function isFur(sprite: Sprite, x: number, y: number): boolean {
	return y >= 0 && y < sprite.height && x >= 0 && x < sprite.width && sprite.rows[y]!.charCodeAt(x) === 35;
}

/** A pixel layer placed `offsetX` pixels from the sprite's left edge. */
export interface Layer {
	readonly width: number;
	readonly height: number;
	readonly offsetX: number;
	/** `k` at `y * width + x`: 0 is empty. */
	readonly data: Uint8Array;
}

/**
 * The motion smear behind a sprite walking right: from each fur run's trailing (left) edge, up to
 * `length` pixels leftward, value `k` for `k` pixels behind. A smear never touches the fur
 * run before it, so every gap (between the legs, under the arms) keeps at least one open pixel.
 */
export function motionSmear(sprite: Sprite, length: number): Layer {
	const width = sprite.width + length;
	const data = new Uint8Array(width * sprite.height);
	for (let y = 0; y < sprite.height; y++)
		for (let x = 0; x < sprite.width; x++) {
			if (!isFur(sprite, x, y) || isFur(sprite, x - 1, y)) continue;
			for (let k = 1; k <= length; k++) {
				if (isFur(sprite, x - k, y) || isFur(sprite, x - k - 1, y)) break;
				data[y * width + x - k + length] = k;
			}
		}
	return { width, height: sprite.height, offsetX: -length, data };
}
