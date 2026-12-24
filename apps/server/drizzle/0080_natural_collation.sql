-- 0.149 (ADR 0151): Use locale-aware natural sorting by name so File 2 precedes File 10.
CREATE COLLATION IF NOT EXISTS "werft_natural" (provider = icu, locale = 'de-u-kn-true');
