# Security policy

## Supported versions

Security fixes are applied to the latest release on the `main` branch.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability or include credentials,
playlist URLs, EPG URLs, tokens, logs, or personal viewing data in a report.

Use [GitHub private vulnerability reporting](https://github.com/guirosmaninho/freaky-iptv/security/advisories/new).
Include the affected version, reproduction conditions, impact, and a minimal
proof of concept with secrets removed.

For ordinary application bugs, use the
[public issue tracker](https://github.com/guirosmaninho/freaky-iptv/issues/new).

## Verifying downloads

Download releases only from
[GitHub Releases](https://github.com/guirosmaninho/freaky-iptv/releases).
Each release includes `SHA256SUMS` and a GitHub build provenance attestation
for every file. Check a file with:

```sh
gh attestation verify <file> --repo guirosmaninho/freaky-iptv
```

Builds are code signed only when signing credentials are configured for the
release. Unsigned Windows builds and ad hoc signed macOS builds cannot prove
the publisher to the operating system or to the in-app updater; rely on the
attestation and checksums for those builds.
