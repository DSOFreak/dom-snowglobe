// SPDX-License-Identifier: MIT
// Characters of 5x7 dots, as character displays have them. Each character is
// five columns from left to right, the lowest bit is the top row.

/** Space to tilde. */
const FONT =
	"0000000000 00005f0000 0007000700 147f147f14 242a7f2a12 2313086462 3649552250 0005030000 001c224100 0041221c00 " +
	"14083e0814 08083e0808 0050300000 0808080808 0060600000 2010080402 3e5149453e 00427f4000 4261514946 2141454b31 " +
	"1814127f10 2745454539 3c4a494930 0171090503 3649494936 064949291e 0036360000 0056360000 0814224100 1414141414 " +
	"0041221408 0201510906 324979413e 7e1111117e 7f49494936 3e41414122 7f4141221c 7f49494941 7f09090901 3e4149497a " +
	"7f0808087f 00417f4100 2040413f01 7f08142241 7f40404040 7f020c027f 7f0408107f 3e4141413e 7f09090906 3e4151215e " +
	"7f09192946 4649494931 01017f0101 3f4040403f 1f2040201f 3f4038403f 6314081463 0708700807 6151494543 007f414100 " +
	"0204081020 0041417f00 0402010204 4040404040 0001020400 2054545478 7f48444438 3844444420 384444487f 3854545418 " +
	"087e090102 0c5252523e 7f08040478 00447d4000 2040443d00 7f10284400 00417f4000 7c04180478 7c08040478 3844444438 " +
	"7c14141408 081414187c 7c08040408 4854545420 043f444020 3c4040207c 1c2040201c 3c4030403c 4428102844 0c5050503c " +
	"4464544c44 0008364100 00007f0000 0041360800 1008081008";
const GLYPHS = FONT.split(" ").map((hex) => hex.match(/../g)!.map((column) => parseInt(column, 16)));
const OTHERS: Record<string, number[]> = {
	ß: [0x7e, 0x01, 0x49, 0x4e, 0x30],
	"°": [0x00, 0x07, 0x05, 0x07, 0x00],
	"€": [0x14, 0x3e, 0x55, 0x55, 0x41],
};
/** For what it does not have. */
const UNKNOWN = [0x7f, 0x41, 0x41, 0x41, 0x7f];

/** The five columns of a character. */
export function dots(char: string): readonly number[] {
	const known = OTHERS[char] ?? GLYPHS[char.charCodeAt(0) - 32];
	if (known && char.length === 1) return known;
	// Accents are left out, but umlauts keep their two dots
	const [base, mark] = char.normalize("NFD");
	const letter = GLYPHS[base!.charCodeAt(0) - 32];
	if (!letter || !mark) return UNKNOWN;
	return mark === "\u0308" ? letter.map((column, i) => (i === 0 || i === 4 ? column | 1 : column)) : letter;
}

/** Break a text into lines, between words if all of it fits that way. */
export function wrap(text: string, columns: number, rows: number): string[][] {
	const lines: string[] = [];
	let line = "";
	for (const word of text.normalize("NFC").split(" ")) {
		const longer = line ? `${line} ${word}` : word;
		if ([...longer].length <= columns) line = longer;
		else {
			lines.push(line);
			line = word;
		}
	}
	lines.push(line);
	if (lines.length <= rows && lines.every((l) => [...l].length <= columns)) return lines.map((l) => [...l]);
	const chars = [...text.normalize("NFC")];
	return Array.from({ length: rows }, (_, i) => chars.slice(i * columns, (i + 1) * columns));
}
