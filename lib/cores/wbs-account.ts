/**
 * The 8-digit InfoEd `proposal.acct` behind an iLab payment number, or null.
 * A 10-digit payment number is a WBS = 8-digit acct + 2-digit suffix; an
 * 8-digit one is a department/MCC fund, which is not a grant.
 */
export function wbsFinAccount(paymentNumber: string | null | undefined): string | null {
  const p = paymentNumber?.trim() ?? "";
  return /^\d{10}$/.test(p) ? p.slice(0, 8) : null;
}
