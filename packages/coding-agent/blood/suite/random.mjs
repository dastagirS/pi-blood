export function chooser(seed) {
	let state = seed >>> 0;
	const below = (limit) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * limit);
	};
	return { below, pick: (items) => items[below(items.length)], chance: (parts) => below(parts) === 0 };
}
