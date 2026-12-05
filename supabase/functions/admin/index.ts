// Edge Function "admin": logowanie PIN-em (weryfikacja po stronie serwera) i operacje panelu admina.
// Sekrety (supabase secrets): ADMIN_PIN_HASH (pbkdf2$iter$salt_b64$hash_b64), ADMIN_SESSION_SECRET.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://gresmopl.github.io")
  .split(",").map((s) => s.trim()).filter(Boolean);
const TABLES = ["profiles", "user_data", "photos", "group_members", "warnings"];
const ORDER_COLS = ["created_at", "updated_at"];
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 4_000;
const enc = new TextEncoder();

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function cors(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "content-type, apikey, x-admin-token, authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (b: unknown, s: number, o: string) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...cors(o) } });

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function safeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

async function verifyPin(pin: string): Promise<boolean> {
  const stored = Deno.env.get("ADMIN_PIN_HASH") ?? "";
  const [kind, iterStr, saltB64, hashB64] = stored.split("$");
  if (kind !== "pbkdf2" || !iterStr || !saltB64 || !hashB64) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: unb64(saltB64), iterations: Number(iterStr) }, key, 256);
  return safeEqual(new Uint8Array(bits), unb64(hashB64));
}

async function hmac(data: string): Promise<Uint8Array> {
  const secret = Deno.env.get("ADMIN_SESSION_SECRET") ?? "";
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function issueToken(): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS })));
  return payload + "." + b64url(await hmac(payload));
}

async function checkToken(token: string): Promise<boolean> {
  if (!Deno.env.get("ADMIN_SESSION_SECRET")) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  if (!safeEqual(enc.encode(b64url(await hmac(payload))), enc.encode(sig))) return false;
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64(payload.replace(/-/g, "+").replace(/_/g, "/"))));
    return typeof p.exp === "number" && p.exp > Date.now();
  } catch { return false; }
}

async function allowed(bucket: string, windowSec: number, max: number) {
  const { data, error } = await db.rpc("rl_hit", { p_bucket: bucket, p_window_seconds: windowSec, p_max: max });
  if (error) throw error;
  return data === true;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (!ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: "forbidden_origin" }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "too_large" }, 413, origin);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400, origin); }
  const op = String(body.op ?? "");

  try {
    if (op === "login") {
      const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
      // 5 prób / 15 min na IP oraz 30 prób / godz. łącznie (ochrona przed rozproszonym zgadywaniem)
      if (!(await allowed("pin:ip:" + ip, 900, 5)) || !(await allowed("pin:global", 3600, 30))) {
        return json({ error: "rate_limited" }, 429, origin);
      }
      const pin = typeof body.pin === "string" ? body.pin : "";
      if (!/^\d{8,12}$/.test(pin) || !(await verifyPin(pin))) return json({ error: "bad_pin" }, 401, origin);
      return json({ token: await issueToken() }, 200, origin);
    }

    if (!(await checkToken(req.headers.get("x-admin-token") ?? ""))) return json({ error: "unauthorized" }, 401, origin);

    if (op === "select") {
      const table = String(body.table);
      const order = ORDER_COLS.includes(String(body.order)) ? String(body.order) : "created_at";
      const limit = Math.min(Math.max(Number(body.limit) || 1000, 1), 5000);
      if (!TABLES.includes(table)) return json({ error: "bad_table" }, 400, origin);
      const { data, error } = await db.from(table).select("*").order(order, { ascending: false }).limit(limit);
      return error ? json({ error: error.message }, 500, origin) : json({ data }, 200, origin);
    }
    if (op === "count") {
      const table = String(body.table);
      if (!TABLES.includes(table)) return json({ error: "bad_table" }, 400, origin);
      const { count, error } = await db.from(table).select("*", { count: "exact", head: true });
      return json({ count, error: error?.message ?? null }, 200, origin);
    }
    if (op === "delete_warning") {
      const id = String(body.id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad_id" }, 400, origin);
      const { error } = await db.from("warnings").delete().eq("id", id);
      return error ? json({ error: error.message }, 500, origin) : json({ ok: true }, 200, origin);
    }
    if (op === "storage_list") {
      const path = String(body.path ?? "");
      if (!/^[A-Za-z0-9_\-\/]{0,200}$/.test(path)) return json({ error: "bad_path" }, 400, origin);
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 500);
      const { data, error } = await db.storage.from("photos").list(path, { limit });
      return error ? json({ error: error.message }, 500, origin) : json({ data }, 200, origin);
    }
    return json({ error: "unknown_op" }, 400, origin);
  } catch (_e) {
    return json({ error: "server_error" }, 500, origin);
  }
});
