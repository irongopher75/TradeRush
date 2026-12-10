import { postFeed, runTool } from "./organizerClient.js";

await runTool(() => postFeed("admin:rumour", process.argv.slice(2)));
