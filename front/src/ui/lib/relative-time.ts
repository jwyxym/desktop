const units : [number, string][] = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];

export const relativeTime = (timestamp : number) : string => {
	if (!timestamp) return "";
	const seconds : number = Date.now() / 1000 - timestamp;
	for (const pair of units) {
		const [duration, unit] : [number, string] = pair;
		const count : number = Math.floor(seconds / duration);
		if (count >= 1) return count + " " + unit + (count === 1 ? "" : "s") + " ago";
	}
	return "just now";
};
