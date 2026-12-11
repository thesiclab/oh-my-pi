/** Rewrite complete brand tokens in authored CLI help, usage, and banners only. */
export function brandCliText(text: string, appName: string): string {
	// Consume URLs and double-quoted arguments whole. The token delimiters
	// also protect ~/.omp, omp-work, and the filename in /usr/bin/omp.
	return text.replace(
		/[A-Za-z][\w+.-]*:\/\/[^\s`"'<>]+|"(?:[^"\\\n]|\\.)*"|(^|[\s`([{>$;&|])((?:\x1b\[[\d;]*m)*)(Oh My Pi|OMP|omp)(?=(?:\x1b\[[\d;]*m)*(?:$|[\s`"')\]},!?;&|]|[.:](?=\s|$)))/gu,
		(match, before: string, sgr: string, brand: string | undefined) =>
			brand === undefined
				? match
				: `${before}${sgr}${brand === "omp" ? appName : brand === "OMP" ? "Trailcam" : "Trailcam CLI"}`,
	);
}
