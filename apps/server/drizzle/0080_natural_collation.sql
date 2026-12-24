-- 0.149 (ADR 0151): sprachgerechte natürliche Reihenfolge („Datei 2“ vor „Datei 10“) für die Sortierung nach Namen
CREATE COLLATION IF NOT EXISTS "werft_natural" (provider = icu, locale = 'de-u-kn-true');
