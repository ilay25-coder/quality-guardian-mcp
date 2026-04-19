# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 0.1.x   | ✅        |

Pre-1.0 versions receive security fixes on the latest minor only. After 1.0, we'll support the current and previous minor.

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security matters.**

Email: **ilay25@gmail.com** with:

- A description of the vulnerability
- Steps to reproduce (minimal reproducer preferred)
- Impact assessment (what's exposed, how bad)
- Suggested fix, if you have one

You'll get an acknowledgement within 72 hours, a triage verdict within 7 days, and a fix timeline depending on severity.

## Disclosure

We follow coordinated disclosure:

1. Report received → ack within 72 hours.
2. Triage and patch development (private).
3. Fix released in a new version.
4. Public advisory published after ~2 weeks (or sooner if the issue is already public).

Credit given to reporters in release notes unless you request otherwise.

## Threat model

Quality Guardian runs locally — stdio transport, localhost HTTP, or a self-hosted HTTP endpoint you control. The server:

- Reads source files in configured `scan.rootPath`
- Executes external analyzers (Semgrep, PHPStan, etc.) as subprocesses
- Writes findings to a local SQLite
- Exposes MCP tools and optional REST endpoints

**In scope for security reports:**

- Path traversal or arbitrary-file-read beyond `scan.rootPath`
- Command injection through config values
- SQL injection in REST endpoints
- Authentication/authorisation bypass in HTTP mode
- Denial of service through malformed input

**Out of scope:**

- Vulnerabilities in upstream analyzers (report to them directly — we just wrap their output)
- Social engineering or physical access
- Issues requiring a malicious `config.local.json` on the host (we trust local configuration)
