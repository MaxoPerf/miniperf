# Plugin root key

Both automatic npm publication and manual candidate staging require the existing
`keys/maxoperf-plugin-root.pub.pem`. Obtain the public half from the MaxoPerf
plugin signing key custodian and verify its fingerprint with the custodian before
committing it. Never commit the private key or generate a replacement to pass CI.
