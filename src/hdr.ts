/** Python-style round-to-even at three decimal places, applied to the exact binary float. */
function roundThree(value:number):number {
  // Most response times are whole milliseconds, which need no rounding.
  if(value>0 && value<2048 && Number.isInteger(value)) return value;
  const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value,false);
  const bits=view.getBigUint64(0,false), exponent=Number((bits>>52n)&0x7ffn), fraction=bits&((1n<<52n)-1n);
  if(exponent===0 && fraction===0n) return 0;
  const mantissa=exponent===0 ? fraction : (1n<<52n)|fraction;
  const power=(exponent===0 ? -1022 : exponent-1023)-52;
  let numerator=mantissa*1000n, denominator=1n;
  if(power>=0) numerator<<=BigInt(power); else denominator<<=BigInt(-power);
  let rounded=numerator/denominator;const remainder=numerator%denominator;
  if(remainder*2n>denominator || (remainder*2n===denominator && rounded%2n===1n)) rounded++;
  return Number(rounded)/1000;
}
export function transactionRecordedValue(elapsedMs:number):number {
  return roundThree((elapsedMs/1000)*1000);
}
/** Histogram's highest equivalent integer-ms value (three significant digits). */
export function transactionHistogramBin(elapsedMs:number):number {
  if(!Number.isFinite(elapsedMs)||elapsedMs<0) throw new RangeError('Elapsed time must be finite and nonnegative');
  // Source readers convert milliseconds to seconds before the counter converts them back.
  const value=Math.floor(transactionRecordedValue(elapsedMs));
  if(!Number.isSafeInteger(value)) throw new RangeError('Elapsed time exceeds histogram range');
  if(value<2048) return value;
  const width=2**(Math.floor(Math.log2(value))-10);
  const upper=(Math.floor(value/width)+1)*width-1;
  if(!Number.isSafeInteger(upper)) throw new RangeError('Elapsed time exceeds histogram range');
  return upper;
}

/** Median equivalent value used by the producer's standard deviation calculation. */
export function transactionHistogramMedian(bin:number):number {
  if(bin<2048) return bin;
  const width=2**(Math.floor(Math.log2(bin))-10);
  return bin-width/2+1;
}
export function transactionReportedExtreme(value:number):number {
  const rounded=transactionRecordedValue(value), lower=Math.floor(rounded);
  return rounded-lower===0.5 ? lower+(lower%2) : Math.round(rounded);
}
