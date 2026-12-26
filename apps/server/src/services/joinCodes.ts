import { randomInt } from "node:crypto";
import { JOIN_CODE_LENGTH } from "@trade-rush/shared";
import * as joinCodeRepo from "../db/repositories/joinCodeRepo.js";

/** Without 0, 1, I, L and O, which are misread from a printed card. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const MAX_CODES = 1000;

const newCode = () => Array.from({ length: JOIN_CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Makes and saves `count` new codes. */
export async function createJoinCodes(count: number): Promise<string[]> {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CODES) throw new RangeError(`Ask for 1 to ${MAX_CODES} codes.`);
  const codes = Array.from({ length: count }, newCode);
  // One in about 850 billion per pair, so a repeat is reported and not worked around.
  if ((await joinCodeRepo.insert(codes)) !== count) throw new Error("Two codes came out the same. Run it again.");
  return codes;
}

export const countJoinCodes = joinCodeRepo.counts;

/** As a card shows it: K7MP-4QTX. */
export const printable = (code: string): string => `${code.slice(0, JOIN_CODE_LENGTH / 2)}-${code.slice(JOIN_CODE_LENGTH / 2)}`;
