// Rent-exempt minimum balance, computed offline with the default rent parameters.

export interface RentParams {
  lamportsPerByteYear: number;
  exemptionThreshold: number;
}

export const DEFAULT_RENT: RentParams = { lamportsPerByteYear: 3480, exemptionThreshold: 2 };
export const ACCOUNT_STORAGE_OVERHEAD = 128;
export const MAX_PERMITTED_DATA_LENGTH = 10 * 1024 * 1024;

const LAMPORTS_PER_SOL = 1_000_000_000n;

/** floor((128 + dataLen) * lamportsPerByteYear * exemptionThreshold) lamports. */
export function rentExemptMinimum(dataLen: number, params: RentParams = DEFAULT_RENT): number {
  if (!Number.isInteger(dataLen) || dataLen < 0) {
    throw new RangeError(`Invalid data length ${dataLen}: expected a non-negative integer number of bytes.`);
  }
  if (dataLen > MAX_PERMITTED_DATA_LENGTH) {
    throw new RangeError(
      `Invalid data length ${dataLen}: the maximum account size is ${MAX_PERMITTED_DATA_LENGTH} bytes.`,
    );
  }
  const { lamportsPerByteYear, exemptionThreshold } = params;
  if (!Number.isFinite(lamportsPerByteYear) || lamportsPerByteYear < 0) {
    throw new RangeError(`Invalid lamportsPerByteYear ${lamportsPerByteYear}: expected a non-negative number.`);
  }
  if (!Number.isFinite(exemptionThreshold) || exemptionThreshold < 0) {
    throw new RangeError(`Invalid exemptionThreshold ${exemptionThreshold}: expected a non-negative number.`);
  }
  return Math.floor((ACCOUNT_STORAGE_OVERHEAD + dataLen) * lamportsPerByteYear * exemptionThreshold);
}

/** Formats lamports as an exact SOL decimal string, without floating-point error. */
export function lamportsToSol(lamports: number): string {
  if (!Number.isSafeInteger(lamports) || lamports < 0) {
    throw new RangeError(`Invalid lamports ${lamports}: expected a non-negative safe integer.`);
  }
  const value = BigInt(lamports);
  const whole = value / LAMPORTS_PER_SOL;
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}
