import { afterAll, describe, expect, it } from "vitest";
import { JOIN_CODE_LENGTH, normalizeJoinCode } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { countJoinCodes, createJoinCodes, printable } from "../../services/joinCodes.js";

describe("join codes", () => {
  const made: string[] = [];
  afterAll(() => prisma.joinCode.deleteMany({ where: { code: { in: made } } }));

  it("makes as many different codes as asked, with no letter or digit that can be misread", async () => {
    const before = await countJoinCodes();
    made.push(...(await createJoinCodes(200)));

    expect(new Set(made).size).toBe(200);
    for (const code of made) {
      expect(code).toHaveLength(JOIN_CODE_LENGTH);
      expect(code).not.toMatch(/[^2-9A-Z]|[ILO]/);
    }
    expect(await countJoinCodes()).toEqual({ total: before.total + 200, used: before.used });
  });

  it("prints a code in two halves, which reads back as the code", () => {
    expect(printable("K7MP4QTX")).toBe("K7MP-4QTX");
    expect(normalizeJoinCode(" k7mp-4qtx ")).toBe("K7MP4QTX");
  });

  it.each([0, -1, 1.5, 1001, Number.NaN])("refuses to make %s codes", async (count) => {
    await expect(createJoinCodes(count)).rejects.toThrow("Ask for 1 to 1000 codes.");
  });
});
