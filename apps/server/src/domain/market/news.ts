import { FEED_BODY_MAX, FEED_HEADLINE_MAX } from "@trade-rush/shared";

/** A refusal the organizer caused. Only these messages are sent back to them. */
export class FeedRejected extends Error {
  override name = "FeedRejected";
}

const REQUEST_ID_MAX = 64;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The id the organizer's tool made for this request, so a retry is recognised. */
export function parseRequestId(payload: unknown): string {
  if (!isRecord(payload)) throw new FeedRejected("Malformed request.");
  const { requestId } = payload;
  if (typeof requestId !== "string" || requestId.length < 1 || requestId.length > REQUEST_ID_MAX) {
    throw new FeedRejected(`A request id of 1 to ${REQUEST_ID_MAX} characters is required.`);
  }
  return requestId;
}

/** Undefined stays absent; anything else must be a company this server lists. */
export function parseStockId(value: unknown, stockIds: ReadonlySet<string>): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !stockIds.has(value)) throw new FeedRejected("No such company.");
  return value;
}

function text(value: unknown, max: number, message: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length < 1 || trimmed.length > max) throw new FeedRejected(message);
  return trimmed;
}

/** A news item or rumour as the organizer sent it, checked and trimmed. Plain text, kept as typed. */
export function parsePost(
  payload: unknown,
  stockIds: ReadonlySet<string>,
): { requestId: string; stockId?: string; headline: string; body?: string } {
  const requestId = parseRequestId(payload);
  const { stockId, headline, body } = payload as Record<string, unknown>;
  const company = parseStockId(stockId, stockIds);
  return {
    requestId,
    ...(company === undefined ? {} : { stockId: company }),
    headline: text(headline, FEED_HEADLINE_MAX, `Write a headline of 1 to ${FEED_HEADLINE_MAX} characters.`),
    ...(body === undefined
      ? {}
      : { body: text(body, FEED_BODY_MAX, `Leave the body out, or write 1 to ${FEED_BODY_MAX} characters.`) }),
  };
}
