// Edge Function "ai": proxy do Gemini. Klucz GEMINI_API_KEY jest tylko w sekretach Supabase.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://gresmopl.github.io")
  .split(",").map((s) => s.trim()).filter(Boolean);
const ALLOWED_MODELS = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];
const MAX_BODY_BYTES = 20_000;
const MAX_PROMPT_CHARS = 12_000;
const MAX_OUTPUT_TOKENS = 2048;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Limity: na profil i globalne (okna w sekundach)
const LIMIT_PROFILE_HOUR = 60;
const LIMIT_PROFILE_DAY = 200;
const LIMIT_GLOBAL_DAY = 1500;

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin ?? "",
    "Access-Control-Allow-Headers": "content-type, apikey, x-profile-id, authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors(origin) },
  });
}

async function allowed(bucket: string, windowSec: number, max: number) {
  const { data, error } = await admin.rpc("rl_hit", { p_bucket: bucket, p_window_seconds: windowSec, p_max: max });
  if (error) throw error;
  return data === true;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: "forbidden_origin" }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);

  const profileId = req.headers.get("x-profile-id") ?? "";
  if (!UUID_RE.test(profileId)) return json({ error: "bad_profile" }, 401, origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "too_large" }, 413, origin);

  let body: { prompt?: unknown; model?: unknown; maxTokens?: unknown; temperature?: unknown };
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400, origin); }

  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) return json({ error: "bad_prompt" }, 400, origin);
  const model = typeof body.model === "string" && ALLOWED_MODELS.includes(body.model) ? body.model : ALLOWED_MODELS[0];
  const maxTokens = Math.min(Math.max(Number(body.maxTokens) || 1024, 16), MAX_OUTPUT_TOKENS);
  const temperature = Math.min(Math.max(Number(body.temperature) || 0.3, 0), 1.5);

  try {
    // Profil musi istnieć (kod synchronizacji = "konto" w tej aplikacji)
    const { data: prof } = await admin.from("profiles").select("id").eq("id", profileId).maybeSingle();
    if (!prof) return json({ error: "unknown_profile" }, 401, origin);

    const ok = await allowed("ai:p:h:" + profileId, 3600, LIMIT_PROFILE_HOUR) &&
      await allowed("ai:p:d:" + profileId, 86400, LIMIT_PROFILE_DAY) &&
      await allowed("ai:global:d", 86400, LIMIT_GLOBAL_DAY);
    if (!ok) return json({ error: "rate_limited" }, 429, origin);
  } catch (_e) {
    return json({ error: "server_error" }, 500, origin);
  }

  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return json({ error: "not_configured" }, 503, origin);

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature, thinkingConfig: { thinkingBudget: 0 } },
      }),
    },
  );
  const text = await res.text();
  return new Response(text, {
    status: res.status === 429 ? 429 : res.ok ? 200 : 502,
    headers: { "Content-Type": "application/json", ...cors(origin) },
  });
});
