/** A failure the participant caused. Only these messages are sent back to them. */
export class OrderRejected extends Error {
  override name = "OrderRejected";
}

export { money } from "@trade-rush/shared";
