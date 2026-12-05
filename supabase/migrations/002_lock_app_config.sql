-- Krok 2: URUCHOM DOPIERO PO wdrożeniu klienta korzystającego z funkcji "ai" i sprawdzeniu, że AI działa.
-- Blokuje odczyt app_config przez anon/authenticated i usuwa klucz Gemini z bazy.
DROP POLICY IF EXISTS "Allow read on app_config" ON app_config;
ALTER TABLE app_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_config FROM anon, authenticated;
DELETE FROM app_config WHERE key = 'gemini_api_key';
-- Bez żadnej polityki RLS odrzuca wszystko dla anon/authenticated; service_role omija RLS.
