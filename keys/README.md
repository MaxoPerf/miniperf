# MiniPerf plugin signing public key

MiniPerf uses `keys/maxoperf-plugin-root.pub.pem` to verify plugins signed by
MaxoPerf. This README explains how to add that separate file. Both automatic
npm publication and manual candidate staging require it. npm trusted publishing
authenticates the release workflow and cannot supply this key.

To trust another plugin publisher, follow the [operator guide](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/operator.md#plugin-trust).

## Add the existing public key

1. Ask the MaxoPerf signing key custodian for the Ed25519 public key in SPKI
   PEM format. Transfer only `maxoperf-plugin-root.pub.pem` to the release
   checkout under `keys/`. Keep the private key on the offline signing machine.
2. From the MiniPerf repository root, run the following check.

   ```sh
   node scripts/ci/check-plugin-root.mjs
   ```

3. Compare the printed SHA-256 fingerprint with the custodian over a separate
   trusted channel. CI checks the format. Only the custodian can confirm the
   key's identity. If the fingerprints differ, stop and resolve the mismatch.
4. Include only the verified public key in the key installation pull request.
   Never commit a private key or generate a replacement to pass CI.

The custodian can calculate the same fingerprint on the offline machine from
the public file using OpenSSL.

```sh
openssl pkey -pubin -in maxoperf-plugin-root.pub.pem -outform DER | openssl dgst -sha256
```

## First-time setup for the key custodian

Check the signing records and backups first. A missing file in Git alone
does not establish that the key is new. If a signing key already exists,
export its public half and follow the steps above.

Only if MaxoPerf has never established a root, run this once on the offline
signing machine. Choose a strong passphrase when prompted. The commands stop
if the directory already exists.

```sh
(
  set -e
  umask 077
  mkdir "$HOME/.miniperf-signing"
  cd "$HOME/.miniperf-signing"
  openssl genpkey -algorithm ED25519 -aes-256-cbc -out maxoperf-plugin-root.private.pem
  openssl pkey -in maxoperf-plugin-root.private.pem -pubout -out maxoperf-plugin-root.pub.pem
)
```

Securely back up the encrypted private key and protect the passphrase separately.
Transfer only `$HOME/.miniperf-signing/maxoperf-plugin-root.pub.pem` and follow
[the verification steps](#add-the-existing-public-key).
