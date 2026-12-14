// Frozen contracts for the read-only Solana JSON-RPC client (increment 002).

export const DEFAULT_RPC_URL = "http://127.0.0.1:8899";

/** Error returned by the RPC node, or a transport failure (code undefined). */
export class RpcError extends Error {
  override name = "RpcError";
  code: number | undefined;
  data: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export interface RpcClient {
  readonly url: string;
  /** One JSON-RPC call; rejects with RpcError. */
  call<T>(method: string, params: unknown[]): Promise<T>;
}

export interface RpcAccountInfo {
  lamports: number;
  owner: string;
  /** base64 encoding is always requested. */
  data: [string, "base64"];
  executable: boolean;
  space?: number;
  rentEpoch?: number;
}

export interface RpcCompiledInstruction {
  programIdIndex: number;
  accounts: number[];
  /** base58 */
  data: string;
  stackHeight?: number | null;
}

export interface RpcInnerInstructions {
  index: number;
  instructions: RpcCompiledInstruction[];
}

export interface RpcAddressTableLookup {
  accountKey: string;
  writableIndexes: number[];
  readonlyIndexes: number[];
}

/** getTransaction with encoding "json", maxSupportedTransactionVersion 0. */
export interface RpcTransaction {
  slot: number;
  blockTime: number | null;
  version?: "legacy" | 0;
  meta: {
    err: unknown;
    fee: number;
    computeUnitsConsumed?: number;
    logMessages?: string[] | null;
    innerInstructions?: RpcInnerInstructions[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    preBalances: number[];
    postBalances: number[];
    returnData?: { programId: string; data: [string, "base64"] } | null;
  } | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      header: { numRequiredSignatures: number; numReadonlySignedAccounts: number; numReadonlyUnsignedAccounts: number };
      recentBlockhash: string;
      instructions: RpcCompiledInstruction[];
      addressTableLookups?: RpcAddressTableLookup[];
    };
  };
}

export interface RpcSignatureInfo {
  signature: string;
  slot: number;
  err: unknown;
  memo: string | null;
  blockTime: number | null;
  confirmationStatus?: string | null;
}
