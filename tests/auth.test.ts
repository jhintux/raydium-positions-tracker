import assert from "node:assert/strict";
import test from "node:test";
import { SESSION_SECONDS, botKeyMatches, createSession, passwordMatches, safeNext, sessionIsValid, sitePassword } from "../lib/auth";

const env = { SITE_PASSWORD: "a long test password", BOT_API_KEY: "k".repeat(32) };
const now = 1_800_000_000_000;

test("a missing or short password keeps the site closed", () => {
  for (const closed of [{}, { SITE_PASSWORD: "" }, { SITE_PASSWORD: "short" }]) {
    assert.equal(sitePassword(closed), null);
    assert.equal(passwordMatches(closed.SITE_PASSWORD ?? "", closed), false);
    assert.equal(sessionIsValid(createSession(now, env), now, closed), false);
    assert.throws(() => createSession(now, closed));
  }
});

test("only the exact password opens the site", () => {
  assert.equal(passwordMatches("a long test password", env), true);
  for (const wrong of ["", "a long test passwore", "a long test password ", undefined, null, 1, {}]) {
    assert.equal(passwordMatches(wrong, env), false);
  }
});

test("a session lasts 30 days and dies when the password changes", () => {
  const token = createSession(now, env);
  assert.equal(sessionIsValid(token, now, env), true);
  assert.equal(sessionIsValid(token, now + SESSION_SECONDS * 1000 - 1000, env), true);
  assert.equal(sessionIsValid(token, now + SESSION_SECONDS * 1000, env), false);
  assert.equal(sessionIsValid(token, now, { SITE_PASSWORD: "another long password" }), false);
});

test("an edited session is refused", () => {
  const [expires, signature] = createSession(now, env).split(".");
  const later = String(Number(expires) + 1);
  for (const forged of [undefined, "", expires, `${expires}.`, `${later}.${signature}`, `${expires}.${signature}.x`, `.${signature}`, `NaN.${signature}`]) {
    assert.equal(sessionIsValid(forged, now, env), false, String(forged));
  }
});

test("the bot key works only as a Bearer token, and never when unset or short", () => {
  assert.equal(botKeyMatches(`Bearer ${env.BOT_API_KEY}`, env), true);
  for (const wrong of [null, "", "Bearer ", env.BOT_API_KEY, `Bearer ${env.BOT_API_KEY}x`]) assert.equal(botKeyMatches(wrong, env), false);
  assert.equal(botKeyMatches("Bearer ", {}), false);
  assert.equal(botKeyMatches("Bearer short", { BOT_API_KEY: "short" }), false);
});

test("after signing in you stay on this site", () => {
  assert.equal(safeNext("/2026/9?x=1"), "/2026/9?x=1");
  for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "/\t/evil.test", "javascript:alert(1)", "/login?next=/login", "/api/logout", undefined, ["/a"]]) {
    assert.equal(safeNext(bad), "/", String(bad));
  }
});
