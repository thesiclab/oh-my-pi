/** @jsxImportSource @oh-my-pi/pi-tui */
import { AppFrame } from "../../src/modes/interactive/frame";
import { initTheme } from "../../src/ui/theme/service";
import { SpeakerFrame } from "../../src/ui/transcript/messages/speaker-frame";
import { ToolDetails } from "../../src/ui/transcript/tool-details";
import { isClipboardTerminalLocal } from "../../src/utils/clipboard";

// This fixture may emit OSC 52 only into the test's private PTY. Never take the host clipboard path.
if (!process.env.TRAILCAM_COPY_FIXTURE || isClipboardTerminalLocal()) throw new Error("Isolated SSH fixture required");
initTheme();
const frame = new AppFrame({ version: "test", shape: "box", quiet: true });
frame.screen.set("fullscreen");
const details = new ToolDetails(frame.shell.transcript.nodes);
frame.shell.sidePane.set(columns => details.pane(columns));
frame.shell.transcript.append(() => (
	<SpeakerFrame speaker="assistant">
		<col role="omp.assistant">
			<md text={process.env.TRAILCAM_COPY_FIXTURE} />
		</col>
	</SpeakerFrame>
));
await frame.start({ resizeScrollback: "rebuild", native: false });
