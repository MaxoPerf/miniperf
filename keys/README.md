# Plugin root key

Both automatic npm publication and manual candidate staging require the existing
`keys/maxoperf-plugin-root.pub.pem`. Obtain the public half from the MaxoPerf
plugin signing key custodian and verify its fingerprint with the custodian before
committing it. Never commit the private key or generate a replacement to pass CI.

## First-time setup

The plugin signing key is separate from the npm trusted publisher. Only the key
custodian can establish the first root. First check the signing records and
backups. If a root already exists, use its public half. An empty checkout alone
does not establish that no key exists.

If the custodian confirms this is the first root, run the following from a
clean MiniPerf checkout on the custodian's offline signing machine. Set
`PRIVATE_KEY_PATH` to an unused path on protected storage outside the checkout.

```sh
umask 077
node scripts/generate-plugin-root-key.mjs "${PRIVATE_KEY_PATH:?Set the offline private key path}"
node scripts/ci/check-plugin-root.mjs
```

Keep the private key offline. Transfer only `keys/maxoperf-plugin-root.pub.pem`
to the release checkout. Run `node scripts/ci/check-plugin-root.mjs` there and
compare the printed SHA-256 fingerprint of the DER-encoded SubjectPublicKeyInfo
with the custodian over a separate trusted channel. Include only the verified
public key in the pull request. CI checks the format and displays the fingerprint.
The release workflow also requires the file to be present.
