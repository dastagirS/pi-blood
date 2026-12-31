const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const lineClear = "\x15";
export const uneven = (index) => 40 + ((index * 37) % 70);

export function typing(count) {
	const keys = [];
	let line = "";
	for (let index = 0; index < count; index += 1) {
		if (line.length >= letters.length) { keys.push({ data: lineClear, rest: 100 }); line = ""; }
		const letter = letters[(index * 5) % letters.length];
		line += letter;
		keys.push({ data: letter, mark: line.slice(-4), rest: line.length === 1 ? 200 : uneven(index) });
	}
	return keys;
}
