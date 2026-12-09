import { prisma } from "../db/client.js";
import * as marketRepo from "../db/repositories/marketRepo.js";

await marketRepo.openTrading();
console.log("Market open. Registration closed.");
await prisma.$disconnect();
