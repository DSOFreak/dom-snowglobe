// SPDX-License-Identifier: MIT
// Lays the traces of the board: a small maze router on two layers, as in a
// layout program. No two nets touch or cross on a layer; traces turn by 45
// degrees and change the layer through vias.

export interface Trace {
	layer: 0 | 1;
	points: [x: number, y: number][];
}
export interface Routes {
	traces: Trace[];
	vias: [x: number, y: number][];
}

const DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
const VIA_COST = 7;
const TURN_COST = 0.35;
/** Above 1 the way is found sooner and may be a little longer. */
const HURRY = 1.3;
const BLOCKED = -1;

export class Router {
	readonly pitch: number;
	#x0: number;
	#y0: number;
	#w: number;
	#h: number;
	/** Who has the cell: 0 nobody, or the number of a net. Layer after layer. */
	#owner: Int16Array;
	#cost: Float32Array;
	#from: Int32Array;
	#way: Int8Array;
	#nets = 0;
	#routes: Routes = { traces: [], vias: [] };

	constructor(x0: number, y0: number, x1: number, y1: number, pitch: number) {
		this.pitch = pitch;
		this.#x0 = x0;
		this.#y0 = y0;
		this.#w = Math.max(1, Math.floor((x1 - x0) / pitch));
		this.#h = Math.max(1, Math.floor((y1 - y0) / pitch));
		const n = this.#w * this.#h * 2;
		this.#owner = new Int16Array(n);
		this.#cost = new Float32Array(n);
		this.#from = new Int32Array(n);
		this.#way = new Int8Array(n);
	}

	get routes(): Routes {
		return this.#routes;
	}

	/** The place on the grid that is nearest. */
	snap(x: number, y: number): [number, number] {
		return this.#point(this.#cell(x, y));
	}

	#cell(x: number, y: number): number {
		const gx = Math.min(this.#w - 1, Math.max(0, Math.round((x - this.#x0) / this.pitch)));
		const gy = Math.min(this.#h - 1, Math.max(0, Math.round((y - this.#y0) / this.pitch)));
		return gy * this.#w + gx;
	}
	#point(cell: number): [number, number] {
		return [this.#x0 + (cell % this.#w) * this.pitch, this.#y0 + Math.floor(cell / this.#w) * this.pitch];
	}

	/** No traces where `inside` says so, on one layer or on both. */
	block(inside: (x: number, y: number) => boolean, layers: readonly (0 | 1)[] = [0, 1]): void {
		const size = this.#w * this.#h;
		for (let i = 0; i < size; i++) {
			const [x, y] = this.#point(i);
			if (inside(x, y)) for (const layer of layers) this.#owner[layer * size + i] = BLOCKED;
		}
	}

	/**
	 * Connect pairs of points, the short ones first. `through` are pads with a
	 * hole, which both layers reach. Pairs for which there is no way are left out.
	 */
	connect(pairs: { a: [number, number]; b: [number, number]; through?: boolean }[]): void {
		const size = this.#w * this.#h;
		const nets = pairs.map((p) => ({ a: this.#cell(...p.a), b: this.#cell(...p.b), net: ++this.#nets, through: p.through ?? false }));
		// First all pads, so that no trace takes the place of one
		for (const { a, b, net, through } of nets)
			for (const cell of [a, b]) {
				this.#owner[cell] = net;
				if (through) this.#owner[size + cell] = net;
			}
		const length = (n: { a: number; b: number }) => Math.abs((n.a % this.#w) - (n.b % this.#w)) + Math.abs(n.a - n.b) / this.#w;
		for (const n of nets.sort((p, q) => length(p) - length(q))) this.#route(n.a, n.b, n.net);
	}

	#route(start: number, goal: number, net: number): void {
		const w = this.#w, h = this.#h, size = w * h;
		const owner = this.#owner, cost = this.#cost.fill(Infinity), from = this.#from, way = this.#way;
		const free = (cell: number) => owner[cell] === 0 || owner[cell] === net;
		const gx = goal % w, gy = Math.floor(goal / w);
		const guess = (cell: number) => {
			const p = cell % size;
			const dx = Math.abs((p % w) - gx), dy = Math.abs(Math.floor(p / w) - gy);
			return (Math.max(dx, dy) + 0.414 * Math.min(dx, dy)) * HURRY;
		};
		const heap = new Heap();
		const done = new Uint8Array(2 * size);
		cost[start] = 0;
		from[start] = -1;
		way[start] = -1;
		heap.push(start, guess(start));
		let end = -1;
		for (let cell = heap.pop(); cell >= 0; cell = heap.pop()) {
			if (cell === goal) {
				end = cell;
				break;
			}
			if (done[cell]) continue;
			done[cell] = 1;
			const here = cost[cell]!;
			const layer = cell >= size ? 1 : 0;
			const p = cell - layer * size;
			const x = p % w, y = (p - x) / w;
			const reach = (next: number, price: number, direction: number) => {
				if (done[next] || here + price >= cost[next]!) return;
				cost[next] = here + price;
				from[next] = cell;
				way[next] = direction;
				heap.push(next, here + price + guess(next));
			};
			for (let d = 0; d < 8; d++) {
				const [dx, dy] = DIRECTIONS[d]!;
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
				const next = layer * size + ny * w + nx;
				if (!free(next)) continue;
				// Between two cells of another net there may be its trace
				if (dx && dy && !(free(layer * size + y * w + nx) && free(layer * size + ny * w + x))) continue;
				const before = way[cell]!;
				const turn = before < 0 || before === 8 ? 0 : Math.min((d - before + 8) % 8, (before - d + 8) % 8);
				if (turn > 2) continue;
				// Each layer has the direction that it prefers
				const against = (layer === 0 ? dy && !dx : dx && !dy) ? 0.25 : 0;
				reach(next, (dx && dy ? 1.414 : 1) + turn * TURN_COST + against, d);
			}
			const other = cell + (layer ? -size : size);
			if (free(other) && this.#room(p, net)) reach(other, VIA_COST, 8);
		}
		if (end < 0) return;
		this.#keep(end, net);
	}

	/** A via is wider than a trace: its neighbours must be free. */
	#room(p: number, net: number): boolean {
		const w = this.#w, size = w * this.#h;
		for (const d of [-1, 1, -w, w])
			for (const layer of [0, size]) {
				const owner = this.#owner[layer + p + d];
				if (owner === undefined || (owner !== 0 && owner !== net)) return false;
			}
		return true;
	}

	/** Take the way that was found: give its cells to the net and note its corners. */
	#keep(end: number, net: number): void {
		const size = this.#w * this.#h;
		let points: [number, number][] = [];
		let last = -1;
		for (let cell = end; cell >= 0; cell = this.#from[cell]!) {
			const layer = cell >= size ? 1 : 0;
			const point = this.#point(cell % size);
			const way = this.#way[cell]!;
			this.#owner[cell] = net;
			// The direction changes here, or the way ends
			if (way !== last || way === 8) points.push(point);
			last = way;
			if (way === 8 || way < 0) {
				if (points.length > 1) this.#routes.traces.push({ layer, points });
				points = [];
				last = -1;
				if (way === 8) {
					this.#routes.vias.push(point);
					for (const d of [0, -1, 1, -this.#w, this.#w])
						for (const l of [0, size]) if (this.#owner[l + (cell % size) + d] === 0) this.#owner[l + (cell % size) + d] = net;
				}
			}
		}
	}
}

/** A binary heap of cells, the smallest key first. */
class Heap {
	#cells: number[] = [];
	#keys: number[] = [];

	push(cell: number, key: number): void {
		const cells = this.#cells, keys = this.#keys;
		let i = cells.length;
		while (i > 0) {
			const up = (i - 1) >> 1;
			if (keys[up]! <= key) break;
			cells[i] = cells[up]!;
			keys[i] = keys[up]!;
			i = up;
		}
		cells[i] = cell;
		keys[i] = key;
	}

	/** -1 if there is none. */
	pop(): number {
		const cells = this.#cells, keys = this.#keys;
		if (!cells.length) return -1;
		const top = cells[0]!;
		const cell = cells.pop()!, key = keys.pop()!;
		const n = cells.length;
		if (n) {
			let i = 0;
			for (;;) {
				let down = 2 * i + 1;
				if (down >= n) break;
				if (down + 1 < n && keys[down + 1]! < keys[down]!) down++;
				if (keys[down]! >= key) break;
				cells[i] = cells[down]!;
				keys[i] = keys[down]!;
				i = down;
			}
			cells[i] = cell;
			keys[i] = key;
		}
		return top;
	}
}
