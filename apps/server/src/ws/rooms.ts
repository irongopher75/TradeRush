export function stockRoom(stockId: string): string {
  return `stock:${stockId}`;
}

export function roleRoom(role: string): string {
  return `role:${role}`;
}

export function entityRoom(entityId: string): string {
  return `entity:${entityId}`;
}
