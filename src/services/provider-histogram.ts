import {deflateSync} from 'node:zlib';

// The provider merges compressed HdrHistogram V2 records in milliseconds with
// three significant figures, lowest 1 and highest one hour.
const highest = 3_600_000;
const halfBucket = 1024;

function writeCount(bytes: number[], signed: number) {
  let n = signed < 0 ? -2n * BigInt(signed) - 1n : 2n * BigInt(signed);
  while (n >= 128n) {
    bytes.push(Number(n % 128n) + 128);
    n /= 128n;
  }
  bytes.push(Number(n));
}

export function providerHistogram(bins: Record<string, number> | null, count: number): string | undefined {
  if (!bins || !count) return undefined;
  const counts = new Map<number, number>();
  let total = 0;
  for (const [bin, hits] of Object.entries(bins)) {
    const ms = Number(bin);
    if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(hits) || hits <= 0)
      throw Error('Invalid response-time histogram');

    const value = Math.min(ms, highest);
    const shift = value < 2 * halfBucket ? 0 : Math.floor(Math.log2(value)) - 10;
    const index = shift * halfBucket + Math.floor(value / (2 ** shift));
    total += hits;
    if (!Number.isSafeInteger(total)) throw Error('Response-time histogram count exceeds the supported range');
    counts.set(index, (counts.get(index) ?? 0) + hits);
  }
  if (total !== count) return undefined;

  const encoded: number[] = [];
  let next = 0;
  for (const [index, hits] of [...counts].sort(([a], [b]) => a - b)) {
    if (index > next) writeCount(encoded, next - index); // Negative counts encode empty bins.
    writeCount(encoded, hits);
    next = index + 1;
  }
  const header = Buffer.alloc(40);
  header.writeUInt32BE(0x1c849313);
  header.writeUInt32BE(encoded.length, 4);
  header.writeUInt32BE(3, 12);
  header.writeBigUInt64BE(1n, 16);
  header.writeBigUInt64BE(BigInt(highest), 24);
  header.writeDoubleBE(1, 32);

  const compressed = deflateSync(Buffer.concat([header, Buffer.from(encoded)]));
  const envelope = Buffer.alloc(8);
  envelope.writeUInt32BE(0x1c849314);
  envelope.writeUInt32BE(compressed.length, 4);
  return Buffer.concat([envelope, compressed]).toString('base64');
}
