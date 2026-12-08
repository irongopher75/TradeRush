import { PrismaClient } from "@prisma/client";

/** Query events cost nothing without a listener; tests count statements with them. */
export const prisma = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
