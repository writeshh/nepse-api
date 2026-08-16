import { NepseError } from './errors';

/** Which of the three POST payload-id formulas an endpoint expects. */
export type PayloadKind = 'scrip' | 'index' | 'floorsheet';

export interface PayloadIdInput {
  kind: PayloadKind;
  /** The `id` from `market-open`. */
  dummyId: number;
  /** `salt1..salt5` from the token response, in order. */
  salts: readonly number[];
  /** The bundled `DUMMY_DATA.json` lookup table. */
  dummyData: readonly number[];
  /** Day of the month, 1-31. */
  day: number;
}

/**
 * Reproduce the payload id NEPSE's own front end sends with each POST.
 *
 * A seed is looked up in a static table using the daily market-open id; the two
 * salted variants then differ only in which pair of salts they mix in, chosen by
 * the seed's last digit.
 */
export function derivePayloadId({ kind, dummyId, salts, dummyData, day }: PayloadIdInput): number {
  const seed = dummyData[dummyId];
  if (seed === undefined) {
    throw new NepseError(
      `Market-open id ${dummyId} is outside DUMMY_DATA.json (0..${dummyData.length - 1}). ` +
        'The bundled data file is likely out of date.'
    );
  }

  const scripId = seed + dummyId + 2 * day;
  if (kind === 'scrip') return scripId;

  const index = kind === 'index' ? (scripId % 10 < 5 ? 3 : 1) : scripId % 10 < 4 ? 1 : 3;
  const [high, low] = [salts[index], salts[index - 1]];
  if (high === undefined || low === undefined) {
    throw new NepseError(`Expected five salts to derive a ${kind} payload id, got ${salts.length}`);
  }
  return scripId + high * day - low;
}
