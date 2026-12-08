// Intermediário gratuito (Cloudflare Worker) entre o site e o Gemini.
// Guarda a chave do Gemini como segredo (GEMINI_KEY), só aceita pedidos
// vindos do site e limita o número de perguntas por pessoa.

// Sites que podem usar este intermediário (sem barra no final).
const ALLOWED_ORIGINS = [
  "https://alinhozz.github.io",
];

// Modelo usado. Se o Google mudar o nome, troque aqui ou crie a variável MODEL no painel.
const DEFAULT_MODEL = "gemini-flash-latest";

// Quanto o modelo "pensa" antes de responder: "low" é rápido e bom para tirar dúvidas.
const THINKING_LEVEL = "low";

// Limite por pessoa (endereço IP): perguntas por minuto. É aproximado.
const PER_MINUTE = 12;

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

// Diagnóstico: abra https://SEU-WORKER.workers.dev/diag no navegador.
// Faz uma pergunta curta ao Gemini (sem streaming) e mostra o resultado.
async function diag(env) {
  const model = env.MODEL || DEFAULT_MODEL;
  const out = { worker: "ok", chave_configurada: !!env.GEMINI_KEY, modelo: model };
  if (!env.GEMINI_KEY) return out;
  const base = "https://generativelanguage.googleapis.com/v1beta/models/";
  const hdr = { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY };
  try {
    const m = await fetch(base + encodeURIComponent(model), { headers: hdr });
    out.modelo_existe = m.ok;
    out.modelo_info = (await m.text()).slice(0, 400);
  } catch (e) { out.modelo_erro = String(e); }
  for (const thinking of [true, false]) {
    const gc = { maxOutputTokens: 200 };
    if (thinking) gc.thinkingConfig = { thinkingLevel: env.THINKING || THINKING_LEVEL };
    const t0 = Date.now();
    try {
      const r = await fetch(base + encodeURIComponent(model) + ":generateContent", {
        method: "POST", headers: hdr,
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Responda só: ok" }] }], generationConfig: gc }),
      });
      out[thinking ? "teste_com_thinking" : "teste_sem_thinking"] = {
        status: r.status, tempo_ms: Date.now() - t0, resposta: (await r.text()).slice(0, 700),
      };
    } catch (e) {
      out[thinking ? "teste_com_thinking" : "teste_sem_thinking"] = { erro: String(e), tempo_ms: Date.now() - t0 };
    }
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/diag") {
      const ip0 = request.headers.get("CF-Connecting-IP") || "?";
      if (tooMany(ip0)) return reply(429, "Espere um minuto.", {});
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

    const ip = request.headers.get("CF-Connecting-IP") || "?";
    if (tooMany(ip)) return reply(429, "Muitas perguntas seguidas. Espere um minuto.", headers);

    const raw = await request.text();
    if (raw.length > 60_000) return reply(413, "Pergunta grande demais.", headers);
    let body;
    try { body = JSON.parse(raw); } catch { return reply(400, "Pedido inválido.", headers); }

    const payload = {
      systemInstruction: body.systemInstruction,
      contents: Array.isArray(body.contents) ? body.contents.slice(-20) : [],
      generationConfig: {
        temperature: 0.5,
        maxOutputTokens: 4096,
        // Pensa pouco antes de responder: respostas bem mais rápidas.
        thinkingConfig: { thinkingLevel: env.THINKING || THINKING_LEVEL },
      },
    };
    const model = env.MODEL || DEFAULT_MODEL;
    const ask = (p) => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
        body: JSON.stringify(p),
      },
    );
    let upstream = await ask(payload);
    // Se o modelo não aceitar o nível de raciocínio, tenta de novo sem ele.
    if (upstream.status === 400) {
      const text = await upstream.text();
      if (/thinking/i.test(text)) {
        delete payload.generationConfig.thinkingConfig;
        upstream = await ask(payload);
      } else {
        return new Response(text, { status: 400, headers: { ...headers, "Content-Type": "application/json" } });
      }
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        ...headers,
        "Content-Type": upstream.headers.get("Content-Type") || "text/event-stream",
        "Cache-Control": "no-store",
      },
    });
  },
};
