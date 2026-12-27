export const sensitiveField=/password|passwd|passcode|passphrase|one[- ]time[- ]code|credential|secret|token|authorization|(?:api|private|access)[-_ ]?key|cookie|session[-_ ]?id|(?:^|[^a-z0-9])(?:pwd|otp|pin)(?:$|[^a-z0-9])/i;

/** "fill in the address with test values": the line asks for made-up values. */
export const asksMadeUp=/\b(?:test|sample|dummy|fake|random|example|made[- ]up)\s+(?:values?|data|details|information)\b/i;

export function publicFixture(css:string,value:unknown):value is string {
  return /^#[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(css)&&
    !sensitiveField.test(css)&&
    typeof value==='string'&&value.length>0&&value.length<=8192&&!/[\p{Cc}\u2028\u2029]/u.test(value)&&
    !value.includes('${');
}
