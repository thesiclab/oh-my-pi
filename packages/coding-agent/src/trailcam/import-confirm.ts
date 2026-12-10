import { createInterface } from "node:readline";

export async function confirmImport(question: string, defaultYes: boolean): Promise<boolean> {
	process.stderr.write(question);
	const lines = createInterface({ input: process.stdin, terminal: false });
	try {
		for await (const line of lines) {
			const answer = line.trim().toLowerCase();
			return answer === "y" || answer === "yes" || (answer === "" && defaultYes);
		}
		return false;
	} finally {
		lines.close();
		process.stdin.pause();
	}
}
