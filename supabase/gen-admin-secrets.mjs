// Generuje nowy PIN admina (10 cyfr), jego hash PBKDF2 i sekret sesji.
// Zapisuje do ~/.config/kgp-app/ (chmod 600). Niczego nie wypisuje na ekran.
// Użycie: node supabase/gen-admin-secrets.mjs
import { webcrypto as crypto, randomInt } from "node:crypto";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const dir = join(homedir(), ".config", "kgp-app");
mkdirSync(dir, { recursive: true, mode: 0o700 });
let pin = "";
for (let i = 0; i < 10; i++) pin += randomInt(0, 10);
const salt = crypto.getRandomValues(new Uint8Array(16));
const iter = 210000;
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256));
const b64 = (u) => Buffer.from(u).toString("base64");
const hash = `pbkdf2$${iter}$${b64(salt)}$${b64(bits)}`;
const sessionSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");

const write = (name, content) => { const p = join(dir, name); writeFileSync(p, content, { mode: 0o600 }); chmodSync(p, 0o600); };
write("admin-pin", pin + "\n");
write("admin-secrets.env", `ADMIN_PIN_HASH=${hash}\nADMIN_SESSION_SECRET=${sessionSecret}\n`);
console.log("Zapisano: " + join(dir, "admin-pin") + " oraz admin-secrets.env");
