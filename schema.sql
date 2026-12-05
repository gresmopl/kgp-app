-- ============================================================
-- KGP App - Schemat bazy danych Supabase
-- Uruchom w SQL Editor: https://supabase.com/dashboard
-- ============================================================

-- 1. Tabela profiles (uzytkownicy z sync code)
CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_code text UNIQUE NOT NULL,
  device_info text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 2. Tabela user_data (wszystkie dane jako JSON)
CREATE TABLE user_data (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES profiles(id) ON DELETE CASCADE UNIQUE,
  data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 3. Tabela photos (metadane zdjec, pliki w Storage)
CREATE TABLE photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES profiles(id) ON DELETE CASCADE,
  peak_id int NOT NULL,
  storage_path text NOT NULL,
  photo_type text NOT NULL CHECK (photo_type IN ('summit','stamp','panorama','parking','other')),
  gps_lat double precision,
  gps_lon double precision,
  description text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 4. Indeksy
CREATE INDEX idx_user_data_user_id ON user_data(user_id);
CREATE INDEX idx_photos_user_id ON photos(user_id);
CREATE INDEX idx_photos_peak_id ON photos(peak_id);
CREATE INDEX idx_profiles_sync_code ON profiles(sync_code);

-- 5. Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER user_data_updated_at BEFORE UPDATE ON user_data FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER photos_updated_at BEFORE UPDATE ON photos FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- 6. Storage bucket dla zdjec
INSERT INTO storage.buckets (id, name, public) VALUES ('photos', 'photos', true);

-- 7. RLS + polityki dostepu
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow all on profiles" ON profiles FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all on user_data" ON user_data FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all on photos" ON photos FOR ALL USING (true) WITH CHECK (true);

CREATE POLICY "Allow public upload" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'photos');
CREATE POLICY "Allow public read" ON storage.objects FOR SELECT USING (bucket_id = 'photos');

-- ============================================================
-- 8. Tabela group_members (wyzwanie grupowe)
-- ============================================================
CREATE TABLE group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_code text NOT NULL,
  profile_id uuid REFERENCES profiles(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Anonim',
  count int NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  UNIQUE(group_code, profile_id)
);

CREATE INDEX idx_group_members_code ON group_members(group_code);
ALTER TABLE group_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow all on group_members" ON group_members FOR ALL USING (true) WITH CHECK (true);
CREATE TRIGGER group_members_updated_at BEFORE UPDATE ON group_members FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- 9. Tabela warnings (ostrzezenia szlakowe)
-- ============================================================
CREATE TABLE warnings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  peak_id int NOT NULL,
  message text NOT NULL,
  author text DEFAULT 'Anonim',
  profile_id uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX idx_warnings_peak_id ON warnings(peak_id);
ALTER TABLE warnings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow all on warnings" ON warnings FOR ALL USING (true) WITH CHECK (true);

-- ============================================================
-- 10. Tabela app_config (konfiguracja aplikacji - klucze API itp.)
-- ============================================================
CREATE TABLE app_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,
  value text NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE app_config ENABLE ROW LEVEL SECURITY;
-- Brak polityk: odczyt tylko przez service_role (Edge Functions). Patrz supabase/migrations/002_lock_app_config.sql
CREATE TRIGGER app_config_updated_at BEFORE UPDATE ON app_config FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Klucz Gemini NIE jest w bazie: sekret GEMINI_API_KEY w Edge Function "ai" (supabase secrets set).

-- ============================================================
-- 11. Tabela ai_usage (tracking zuzywania AI per user per month)
-- ============================================================
CREATE TABLE ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES profiles(id) ON DELETE CASCADE,
  month text NOT NULL,
  input_tokens int DEFAULT 0,
  output_tokens int DEFAULT 0,
  requests int DEFAULT 0,
  model text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  UNIQUE(user_id, month)
);

CREATE INDEX idx_ai_usage_user_month ON ai_usage(user_id, month);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow all on ai_usage" ON ai_usage FOR ALL USING (true) WITH CHECK (true);
CREATE TRIGGER ai_usage_updated_at BEFORE UPDATE ON ai_usage FOR EACH ROW EXECUTE FUNCTION update_updated_at();
