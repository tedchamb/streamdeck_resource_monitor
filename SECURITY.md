# Security policy

Only the [latest stable release](https://github.com/tedchamb/streamdeck_resource_monitor/releases/latest)
of Mac Resource Monitor is supported. Fixes ship in new releases; older versions
do not receive backports.

## Report a security concern

[Report privately on GitHub](https://github.com/tedchamb/streamdeck_resource_monitor/security/advisories/new).
Do not post sensitive details in public issues or pull requests. Include the
plugin, Stream Deck and macOS versions, the affected feature, what you observed
and the impact. Remove personal data, credentials and unrelated logs.

The repository maintainer reviews and acknowledges reports on a best-effort
basis, with no guaranteed response time. Please use the private report to
coordinate disclosure until a fix or guidance is available. Check
[security advisories](https://github.com/tedchamb/streamdeck_resource_monitor/security/advisories)
and release notes for updates.

## Maintainer checklist

- Review private reports, Dependabot alerts and update PRs during maintenance
  and before releases. Prioritize active incidents and high-impact issues over
  routine upgrades. For a deferred fix, record the reason, mitigation and
  review trigger privately and revisit it before the next release.
- In GitHub repository settings, confirm private vulnerability reporting,
  Dependabot alerts and security updates, secret scanning and push protection
  are on. Check available code analysis for the TypeScript, native macOS and
  Actions code; verify coverage and recent runs rather than assuming a passing
  build covers them. Track exceptions and follow-up privately.
- Check the maintainer's GitHub notification preferences and delivery for
  security reports and alerts. The [Dependabot schedule](.github/dependabot.yml)
  controls routine version updates, not these hosted protections.
