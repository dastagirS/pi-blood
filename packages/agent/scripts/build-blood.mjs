import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const agentDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const bloodDirectory = join(agentDirectory, "blood");
const output = join(agentDirectory, "src", "blood", "agent-loop.wasm");
const linker = join(bloodDirectory, "wasm-ld.sh");
const result = spawnSync(
	"blood",
	[
		"build",
		"agent_blood.run_agent_loop",
		"--emit",
		"cdylib",
		"--target",
		"wasm32-unknown-unknown",
		"-o",
		output,
	],
	{
		cwd: bloodDirectory,
		env: { ...process.env, BLOOD_WASM_LD: linker },
		stdio: "inherit",
	},
);
if (result.error) {
	console.error(result.error.message);
	process.exit(1);
}
process.exit(result.status ?? 1);
