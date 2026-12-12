import { runTool, splitTeam } from "./organizerClient.js";

await runTool(() => splitTeam(process.argv.slice(2)));
