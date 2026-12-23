import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "ledger_session";
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/** Guesses are not counted, so length is what stops them. */
export const MIN_PASSWORD_LENGTH = 12;
const minBotKeyLength = 32;

type Env = Record<string, string | undefined>;

/** Null when the password is missing or too short: the site then stays closed. */
export function sitePassword(env: Env = process.env) {
  const password = env.SITE_PASSWORD ?? "";
  return password.length >= MIN_PASSWORD_LENGTH ? password : null;
}

function same(left: string, right: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function passwordMatches(given: unknown, env: Env = process.env) {
  const password = sitePassword(env);
  return password != null && typeof given === "string" && same(given, password);
}

let derived: { password: string; key: Buffer } | null = null;

/** The key comes from the password, so changing the password signs every browser out. */
function sessionKey(password: string) {
  if (derived?.password !== password) derived = { password, key: scryptSync(password, "raydium-ledger-session", 32) };
  return derived.key;
}

function sign(expires: string, password: string) {
  return createHmac("sha256", sessionKey(password)).update(expires).digest("base64url");
}

export function createSession(nowMs = Date.now(), env: Env = process.env) {
  const password = sitePassword(env);
  if (!password) throw new Error("SITE_PASSWORD is not set.");
  const expires = String(Math.floor(nowMs / 1000) + SESSION_SECONDS);
  return `${expires}.${sign(expires, password)}`;
}

export function sessionIsValid(token: string | undefined, nowMs = Date.now(), env: Env = process.env) {
  const password = sitePassword(env);
  if (!password || !token) return false;
  const [expires, signature, ...rest] = token.split(".");
  if (!signature || rest.length > 0 || !/^\d{1,12}$/.test(expires)) return false;
  return same(signature, sign(expires, password)) && Number(expires) * 1000 > nowMs;
}

export function botKeyMatches(authorization: string | null, env: Env = process.env) {
  const key = env.BOT_API_KEY ?? "";
  if (key.length < minBotKeyLength || !authorization?.startsWith("Bearer ")) return false;
  return same(authorization.slice("Bearer ".length), key);
}

/** Only a path on this site; anything else would let a link send you elsewhere after signing in. */
export function safeNext(value: unknown) {
  if (typeof value !== "string" || !/^\/(?![/\\])/.test(value) || /[\u0000-\u001f\\]/.test(value)) return "/";
  return value === "/login" || value.startsWith("/login?") || value.startsWith("/api/") ? "/" : value;
}
