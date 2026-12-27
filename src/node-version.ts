/** Node loses a time limit inside nested `AbortSignal.any` when garbage collection runs: 22.15 and older and every 23. The same range is in `engines`. */
export function nodeWarning(version:string):string|undefined {
  const [major=0,minor=0]=version.split('.').map(Number);
  if(major>=24||major===22&&minor>=16)return;
  return `MiniPerf needs Node.js 22.16 or later, or 24 or later. This is ${version}, where a time limit may not stop the work it limits. Upgrade Node.js.`;
}
