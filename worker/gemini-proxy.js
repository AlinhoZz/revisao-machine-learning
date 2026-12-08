// Intermediário gratuito (Cloudflare Worker) entre o site e o Gemini.
// Guarda a chave do Gemini como segredo (GEMINI_KEY), só aceita pedidos
// vindos do site e limita o número de perguntas por pessoa.

// Sites que podem usar este intermediário (sem barra no final).
const ALLOWED_ORIGINS = [
  "https://alinhozz.github.io",
];

// Modelos, em ordem. O Flash-Lite tem bem mais cota grátis por dia; o Flash fica de reserva.
// Se o primeiro estiver sobrecarregado, sem cota ou demorar, tenta o próximo.
// (A variável MODEL no painel, se existir, entra como primeira opção.)
const MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest"];

// Quanto o modelo "pensa" antes de responder: "minimal" é o mais rápido.
// (Se um modelo não aceitar, o Worker tenta de novo sem essa opção.)
const THINKING_LEVEL = "minimal";

// Tempo máximo (ms) esperando cada modelo começar a responder.
const TIMEOUT_MS = 30000;

// Limite por pessoa (endereço IP): perguntas por minuto. É aproximado.
const PER_MINUTE = 12;

const API = "https://generativelanguage.googleapis.com/v1beta/models/";
const hits = new Map();

function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > PER_MINUTE;
}

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function reply(status, message, headers) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}

function modelList(env) {
  return env.MODEL ? [env.MODEL, ...MODELS.filter((m) => m !== env.MODEL)] : MODELS;
}

// Chama o Gemini com tempo máximo. Devolve a resposta ou {status, text} em caso de falha.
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

// Tenta cada modelo; com e sem "thinking" se o modelo não aceitar a opção.
async function ask(env, method, base) {
  let last = null;
  for (const model of modelList(env)) {
    let payload = structuredClone(base);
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
    // 429 (limite), 500, 503 (sobrecarga), 504 (demora): tenta o próximo modelo.
    if (![429, 500, 503, 504].includes(r.status)) return last;
  }
  return last;
}

// Diagnóstico: abra https://SEU-WORKER.workers.dev/diag no navegador.
async function diag(env) {
  const out = { worker: "ok", chave_configurada: !!env.GEMINI_KEY, modelos: modelList(env) };
  if (!env.GEMINI_KEY) return out;
  for (const model of modelList(env)) {
    const t0 = Date.now();
    const r = await call(env, model, "generateContent", {
      contents: [{ role: "user", parts: [{ text: "Responda só: ok" }] }],
      generationConfig: { maxOutputTokens: 200 },
    });
    out[model] = { status: r.status, tempo_ms: Date.now() - t0, resposta: (await r.text()).slice(0, 400) };
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/diag") {
      if (tooMany(request.headers.get("CF-Connecting-IP") || "?")) return reply(429, "Espere um minuto.", {});
      return new Response(JSON.stringify(await diag(env), null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin);
    const headers = cors(allowed ? origin : ALLOWED_ORIGINS[0]);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (!allowed) return reply(403, "Este site não está autorizado a usar a IA.", headers);
    if (request.method !== "POST") return reply(405, "Use POST.", headers);
    if (!env.GEMINI_KEY) return reply(500, "A chave GEMINI_KEY não foi configurada no Worker.", headers);
    if (tooMany(request.headers.get("CF-Connecting-IP") || "?")) return reply(429, "Muitas perguntas seguidas. Espere um minuto.", headers);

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
      return new Response(res.text, {
        status: res.status,
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
      });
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
