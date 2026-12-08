// Servidor gratuito (Cloudflare Worker) do site de revisão.
// - IA: repassa as perguntas ao Gemini, guardando a chave como segredo (GEMINI_KEY).
// - Logins: usuários e senhas ficam no segredo LOGINS, no formato  usuario:senha,usuario2:senha2
// - Progresso: salva tudo de cada usuário no banco D1 ligado ao Worker com o nome DB.

// Sites que podem usar este servidor (sem barra no final).
const ALLOWED_ORIGINS = [
  "https://alinhozz.github.io",
];

// Exigir login para usar a IA (protege a sua cota do Gemini).
const REQUIRE_LOGIN_FOR_AI = true;

// Modelos, em ordem. O Flash-Lite tem bem mais cota grátis por dia; o Flash fica de reserva.
// Se o primeiro estiver sobrecarregado, sem cota ou demorar, tenta o próximo.
// (A variável MODEL no painel, se existir, entra como primeira opção.)
const MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest"];

// Quanto o modelo "pensa" antes de responder: "minimal" é o mais rápido.
// (Se um modelo não aceitar, o Worker tenta de novo sem essa opção.)
const THINKING_LEVEL = "minimal";

// Tempo máximo (ms) esperando cada modelo começar a responder.
const TIMEOUT_MS = 30000;

// Limites por pessoa (endereço IP), por minuto. São aproximados.
const PER_MINUTE = 12;
const LOGIN_PER_MINUTE = 5;

// Sessão: quantos dias o login dura. Tamanho máximo do progresso salvo.
const SESSION_DAYS = 30;
const MAX_STATE_BYTES = 1_800_000;

const API = "https://generativelanguage.googleapis.com/v1beta/models/";
const enc = new TextEncoder();
const hits = new Map();
let dbReady = false;

function tooMany(key, limit) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return list.length > limit;
}

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(status, obj, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function reply(status, message, headers) {
  return json(status, { error: { message } }, headers);
}

// ---------- logins e sessão ----------

function logins(env) {
  const map = new Map();
  for (const part of String(env.LOGINS || "").split(",")) {
    const i = part.indexOf(":");
    if (i > 0) map.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
  }
  return map;
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(env, text) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode("mlrev:" + (env.SESSION_SECRET || env.LOGINS || "")),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text))));
}

async function makeToken(env, user) {
  const body = b64url(enc.encode(user)) + "." + (Date.now() + SESSION_DAYS * 864e5);
  return body + "." + (await sign(env, body));
}

async function userFrom(request, env) {
  const h = request.headers.get("Authorization") || "";
  const parts = (h.startsWith("Bearer ") ? h.slice(7) : "").split(".");
  if (parts.length !== 3) return null;
  const body = parts[0] + "." + parts[1];
  if (!sameText(await sign(env, body), parts[2])) return null;
  if (Number(parts[1]) < Date.now()) return null;
  let user;
  try {
    const bin = atob(parts[0].replace(/-/g, "+").replace(/_/g, "/"));
    user = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch { return null; }
  return logins(env).has(user) ? user : null;
}

// ---------- progresso salvo (D1) ----------

async function db(env) {
  if (!env.DB) throw new Error("O banco DB não está ligado ao Worker.");
  if (!dbReady) {
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS state (user TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)",
    ).run();
    dbReady = true;
  }
  return env.DB;
}

// ---------- IA (Gemini) ----------

function modelList(env) {
  return env.MODEL ? [env.MODEL, ...MODELS.filter((m) => m !== env.MODEL)] : MODELS;
}

async function call(env, model, method, payload) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(API + encodeURIComponent(model) + ":" + method, {
      method: "POST",
      signal: ctl.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
      body: JSON.stringify(payload),
    });
    clearTimeout(timer);
    return r;
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: 504, text: async () => JSON.stringify({ error: { message: "O modelo " + model + " não respondeu a tempo." } }) };
  }
}

async function ask(env, method, base) {
  let last = null;
  for (const model of modelList(env)) {
    const payload = structuredClone(base);
    payload.generationConfig = { ...(payload.generationConfig || {}), thinkingConfig: { thinkingLevel: env.THINKING || THINKING_LEVEL } };
    let r = await call(env, model, method, payload);
    if (r.status === 400) {
      const t = await r.text();
      if (/thinking/i.test(t)) {
        delete payload.generationConfig.thinkingConfig;
        r = await call(env, model, method, payload);
      } else {
        return { r: null, status: 400, text: t, model };
      }
    }
    if (r.ok) return { r, model };
    last = { r: null, status: r.status, text: await r.text(), model };
    if (![429, 500, 503, 504].includes(r.status)) return last;
  }
  return last;
}

// Diagnóstico: abra https://SEU-WORKER.workers.dev/diag no navegador.
async function diag(env) {
  const out = {
    worker: "ok",
    chave_configurada: !!env.GEMINI_KEY,
    logins_configurados: logins(env).size,
    banco_ligado: !!env.DB,
    modelos: modelList(env),
  };
  if (env.DB) {
    try { await db(env); out.banco_ok = true; } catch (e) { out.banco_erro = String(e.message || e); }
  }
  if (!env.GEMINI_KEY) return out;
  for (const model of modelList(env)) {
    const t0 = Date.now();
    const r = await call(env, model, "generateContent", {
      contents: [{ role: "user", parts: [{ text: "Responda só: ok" }] }],
      generationConfig: { maxOutputTokens: 200 },
    });
    out[model] = { status: r.status, tempo_ms: Date.now() - t0, resposta: (await r.text()).slice(0, 300) };
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "?";

    if (request.method === "GET" && url.pathname === "/diag") {
      if (tooMany("diag:" + ip, 6)) return reply(429, "Espere um minuto.", {});
      return json(200, await diag(env), {});
    }

    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin);
    const headers = cors(allowed ? origin : ALLOWED_ORIGINS[0]);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (!allowed) return reply(403, "Este site não está autorizado.", headers);

    // Entrar
    if (url.pathname === "/auth/login" && request.method === "POST") {
      if (tooMany("login:" + ip, LOGIN_PER_MINUTE)) return reply(429, "Muitas tentativas. Espere um minuto.", headers);
      const all = logins(env);
      if (!all.size) return reply(500, "Os logins (LOGINS) não foram configurados no Worker.", headers);
      let body = {};
      try { body = await request.json(); } catch {}
      const user = String(body.user || "").trim().toLowerCase();
      const pass = String(body.pass || "");
      if (!all.has(user) || !sameText(all.get(user), pass)) {
        await new Promise((r) => setTimeout(r, 400));
        return reply(401, "Usuário ou senha incorretos.", headers);
      }
      return json(200, { user, token: await makeToken(env, user) }, headers);
    }

    const user = await userFrom(request, env);

    // Progresso salvo
    if (url.pathname === "/state") {
      if (!user) return reply(401, "Sua sessão expirou. Entre de novo.", headers);
      try {
        const d = await db(env);
        if (request.method === "GET") {
          const row = await d.prepare("SELECT data, updated FROM state WHERE user = ?").bind(user).first();
          return json(200, { user, data: row ? JSON.parse(row.data) : null, updated: row ? row.updated : 0 }, headers);
        }
        if (request.method === "PUT") {
          if (tooMany("state:" + user, 40)) return reply(429, "Salvando rápido demais. Tente em instantes.", headers);
          const raw = await request.text();
          if (raw.length > MAX_STATE_BYTES) return reply(413, "O progresso ficou grande demais para salvar (o quadro de desenho ocupa mais espaço).", headers);
          let body;
          try { body = JSON.parse(raw); } catch { return reply(400, "Pedido inválido.", headers); }
          if (!body || typeof body.data !== "object" || body.data === null || Array.isArray(body.data)) return reply(400, "Pedido inválido.", headers);
          const now = Date.now();
          await d.prepare(
            "INSERT INTO state (user, data, updated) VALUES (?, ?, ?) ON CONFLICT(user) DO UPDATE SET data = excluded.data, updated = excluded.updated",
          ).bind(user, JSON.stringify(body.data), now).run();
          return json(200, { ok: true, updated: now }, headers);
        }
        return reply(405, "Método não permitido.", headers);
      } catch (e) {
        return reply(500, String(e.message || e), headers);
      }
    }

    // IA
    if (request.method !== "POST" || (url.pathname !== "/" && url.pathname !== "/ai")) return reply(404, "Endereço não encontrado.", headers);
    if (REQUIRE_LOGIN_FOR_AI && !user) return reply(401, "Entre com seu login para usar a IA.", headers);
    if (!env.GEMINI_KEY) return reply(500, "A chave GEMINI_KEY não foi configurada no Worker.", headers);
    if (tooMany("ai:" + ip, PER_MINUTE)) return reply(429, "Muitas perguntas seguidas. Espere um minuto.", headers);

    const raw = await request.text();
    if (raw.length > 60_000) return reply(413, "Pergunta grande demais.", headers);
    let body;
    try { body = JSON.parse(raw); } catch { return reply(400, "Pedido inválido.", headers); }

    const res = await ask(env, "streamGenerateContent?alt=sse", {
      systemInstruction: body.systemInstruction,
      contents: Array.isArray(body.contents) ? body.contents.slice(-20) : [],
      generationConfig: { temperature: 0.5, maxOutputTokens: 4096 },
    });
    if (!res.r) {
      return new Response(res.text, { status: res.status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
    }
    return new Response(res.r.body, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": res.r.headers.get("Content-Type") || "text/event-stream",
        "Cache-Control": "no-store",
        "X-Modelo": res.model,
      },
    });
  },
};
