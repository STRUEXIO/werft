# Werft 0.378.0 · 2026-12-26

See the public release comparison for product changes.

# Werft 0.377.1 · 2026-12-25

See the public release comparison for product changes.

# Werft 0.377.0 · 2026-12-25

See the public release comparison for product changes.

# Werft 0.376.2 · 2026-12-24

See the public release comparison for product changes.

# Werft 0.376.1 · 2026-12-24

Fixed a missing preview when opening a task linked to a marked area on a plan. The preview now requests the supported 320-pixel thumbnail and preserves the selected file version.

# Werft 0.376.0 · source distribution · 2026-12-24

This AGPL-3.0-only source package covers Werft and its standalone installation. The separate STRUEX hosting platform is excluded. The bilingual documentation now includes a timeline screenshot with sample data.

English is now the default language for new installations. The environment template, Compose files, build instructions and startup messages are in English. Existing instances can set `WERFT_LANGUAGE=de` to retain German.

Security reports go to security@struex.com. The page footer links to the source archive, license and third-party notices, including on public pages.

Derived from 31242e6ebf25ee60eb963255f7fae4f2551d0ffe. Changes include updated application dependencies, the htmlparser2 compatibility override, a local Compose build, loopback ports, workspace build ordering, a source download and new bilingual installation instructions. The background library uses locally generated abstract designs under the original identifiers to preserve saved references. Regenerate with `pnpm backgrounds`.

The test certificates and keys in apps/server/test/fixtures are public test material. Never trust or reuse them. Private deployment automation, editorial materials and internal planning documents are excluded.
