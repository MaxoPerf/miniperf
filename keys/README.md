# Plugin root key

`maxoperf-plugin-root.pub.pem` belongs here: the public half of the key that signs MaxoPerf plugins.
Generate it once with `node scripts/generate-plugin-root-key.mjs <private-key-path-outside-the-repo>` and
commit the public key. Never commit the private key. The npm staging workflow refuses to run without it.
