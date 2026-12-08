import { prisma } from "../db/client.js";
import { seedCompanies } from "../services/marketService.js";

const seeded = await seedCompanies();
console.log(seeded ? "Companies listed." : "Companies are already listed. Nothing written.");
await prisma.$disconnect();
