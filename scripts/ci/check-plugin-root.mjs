// Run before npm packaging. The custodian independently verifies this fingerprint.
import {createHash, createPublicKey} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';

const path = 'keys/maxoperf-plugin-root.pub.pem';
const file = lstatSync(path, {throwIfNoEntry:false});
if (!file) {
  console.error(path + ' is missing. Follow keys/README.md to obtain the existing public key from the MaxoPerf plugin signing key custodian and verify its fingerprint with them. Never generate a replacement.');
  process.exitCode = 1;
} else {
  try {
    if (!file.isFile() || file.size > 1024) throw Error();
    const pem = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    // createPublicKey also accepts private keys. Require the exact public-only encoding.
    if (!pem.startsWith('-----BEGIN PUBLIC KEY-----\n')) throw Error();
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' ||
        key.export({type:'spki', format:'pem'}).trimEnd() !== pem.trimEnd()) throw Error();
    const fingerprint = createHash('sha256').update(key.export({type:'spki', format:'der'})).digest('hex');
    console.log('Plugin root public key SHA-256 (SPKI) ' + fingerprint);
  } catch {
    console.error(path + ' must contain exactly one Ed25519 public key in SPKI PEM format. See keys/README.md.');
    process.exitCode = 1;
  }
}
