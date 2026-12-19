#!/usr/bin/env node
// Creates an Ed25519 key pair with an unencrypted private key. See keys/README.md
// for offline custody and first-time setup. Never run this as a release step.
// Writes the PUBLIC key to keys/maxoperf-plugin-root.pub.pem (committed/shipped) and the PRIVATE key
// to the path you give, which must be outside this repository. Never commit the private key.
import {generateKeyPairSync} from 'node:crypto';
import {mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {dirname, join, relative, resolve, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const privatePath = process.argv[2] && resolve(process.argv[2]);
if (!privatePath) { console.error('Usage: node scripts/generate-plugin-root-key.mjs <private-key-output-path outside the repo>'); process.exit(2); }
const rel = relative(root, privatePath);
if (!rel.startsWith('..') && !isAbsolute(rel)) { console.error('Refusing to write the private key inside the repository.'); process.exit(2); }
const publicPath = join(root, 'keys', 'maxoperf-plugin-root.pub.pem');
if (existsSync(publicPath) || existsSync(privatePath)) { console.error('A root key already exists; refusing to overwrite. Remove it deliberately to rotate.'); process.exit(2); }
const {publicKey, privateKey} = generateKeyPairSync('ed25519');
mkdirSync(dirname(publicPath), {recursive: true});
writeFileSync(publicPath, publicKey.export({type: 'spki', format: 'pem'}));
writeFileSync(privatePath, privateKey.export({type: 'pkcs8', format: 'pem'}), {mode: 0o600});
console.log(`Public key: ${publicPath}\nPrivate key: ${privatePath} (keep offline, never commit)`);
