const dayMs = 24 * 60 * 60 * 1000;

export function lateFeePaise(dueAt: string, returnedAt: string) {
  const overdue = Date.parse(returnedAt) - Date.parse(dueAt);
  return 500 * Math.ceil(Math.max(0, overdue) / dayMs);
}

export const canBorrow = (balancePaise: number) => balancePaise < 5000;
