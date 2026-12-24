import { AI_MODES, type AiEndReason, type AiMode } from "@trade-rush/shared";
import { prisma } from "../db/client.js";
import type { AiRepo, StoredMessage, StoredSession } from "./aiService.js";

const MODE_EVENT = "ai_mode";

const isMode = (value: unknown): value is AiMode => AI_MODES.includes(value as AiMode);

export const aiRepo: AiRepo = {
  async loadAll() {
    const [sessions, messages] = await Promise.all([
      prisma.aiSession.findMany(),
      prisma.aiMessage.findMany({ orderBy: { createdAt: "asc" } }),
    ]);
    return {
      sessions: sessions.map(
        (row): StoredSession => ({
          id: row.id,
          round: row.round,
          ledgerId: row.ledgerId,
          startedAt: row.startedAt.getTime(),
          endsAt: row.endsAt.getTime(),
          tokenBudget: row.tokenBudget,
          tokensUsed: row.tokensUsed,
          endReason: (row.endReason as AiEndReason | null) ?? undefined,
        }),
      ),
      messages: messages.map(
        (row): StoredMessage => ({
          id: row.id,
          sessionId: row.sessionId,
          role: row.role === "assistant" ? "assistant" : "user",
          content: row.content,
          ...(row.askedBy && { by: row.askedBy }),
          at: row.createdAt.getTime(),
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
        }),
      ),
    };
  },

  async saveSession(session) {
    const data = {
      round: session.round,
      ledgerId: session.ledgerId,
      startedAt: new Date(session.startedAt),
      endsAt: new Date(session.endsAt),
      tokenBudget: session.tokenBudget,
      tokensUsed: session.tokensUsed,
      endReason: session.endReason ?? null,
    };
    await prisma.aiSession.upsert({ where: { id: session.id }, create: { id: session.id, ...data }, update: data });
  },

  async saveMessages(messages) {
    // Already saved ones (an earlier attempt that committed) are skipped, so a repeat is harmless.
    await prisma.aiMessage.createMany({
      skipDuplicates: true,
      data: messages.map((message) => ({
        id: message.id,
        sessionId: message.sessionId,
        role: message.role,
        content: message.content,
        askedBy: message.by ?? null,
        inputTokens: message.inputTokens,
        outputTokens: message.outputTokens,
        createdAt: new Date(message.at),
      })),
    });
  },

  async readMode() {
    const row = await prisma.eventLog.findFirst({ where: { type: MODE_EVENT }, orderBy: { createdAt: "desc" } });
    const mode = (row?.payload as { mode?: unknown } | null)?.mode;
    return isMode(mode) ? mode : "off";
  },

  async saveMode(mode) {
    await prisma.eventLog.create({ data: { type: MODE_EVENT, payload: { mode } } });
  },
};
