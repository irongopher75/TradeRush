import { haltMarket, runTool } from "./organizerClient.js";

await runTool(() => haltMarket(process.argv.slice(2)));
