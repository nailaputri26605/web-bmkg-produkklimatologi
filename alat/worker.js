// Cloudflare Worker sebagai perantara CORS untuk API resmi BMKG dan Gemini AI.
// Setelah deploy, isi BMKG_WORKER di script.js dengan URL Worker ini.
// Untuk mengaktifkan AI Gemini di publik, tambahkan Secret `GEMINI_API_KEY` di Cloudflare Worker.
// Route yang didukung:
//   GET  /cuaca?adm4=31.71.03.1001
//   GET  /peringatan
//   GET  /gempa/autogempa.json
//   GET  /gempa/gempaterkini.json
//   GET  /gempa/gempadirasakan.json
//   POST /ai
const BMKG_CUACA = "https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=";
const BMKG_GEMPA = "https://data.bmkg.go.id/DataMKG/TEWS/";
const BMKG_ALERT = "https://www.bmkg.go.id/alerts/nowcast/id";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
const FALLBACK_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
];
const ALLOWED_MODELS = new Set(FALLBACK_MODELS);
const CACHE_DETIK = 900;

export default {
  async fetch(request, env, ctx) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOW_ORIGIN || "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const reply = (body, status, type, cacheHeader) => new Response(body, {
      status: status || 200,
      headers: {
        ...cors,
        "Content-Type": type || "application/json; charset=utf-8",
        "Cache-Control": cacheHeader || ("public, max-age=" + CACHE_DETIK),
      },
    });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    if (url.pathname === "/ai") {
      if (request.method !== "POST") return reply(JSON.stringify({ error: "method harus POST" }), 405, null, "no-store");
      if (!env.GEMINI_API_KEY) {
        return reply(JSON.stringify({ error: "GEMINI_API_KEY belum diatur di Cloudflare Worker", code: "NO_WORKER_KEY" }), 501, null, "no-store");
      }
      let body;
      try { body = await request.json(); } catch (e) {
        return reply(JSON.stringify({ error: "JSON tidak valid" }), 400, null, "no-store");
      }
      const model = ALLOWED_MODELS.has(body.model) ? body.model : "gemini-flash-lite-latest";
      const contents = Array.isArray(body.contents) ? body.contents.slice(-14) : [];
      if (!contents.length) return reply(JSON.stringify({ error: "contents kosong" }), 400, null, "no-store");
      const apiKey = String(env.GEMINI_API_KEY).trim();
      const tryModels = [model].concat(FALLBACK_MODELS.filter((m) => m !== model));
      const payload = JSON.stringify({
        systemInstruction: body.systemInstruction,
        contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 2048 },
      });
      try {
        let lastStatus = 502;
        let lastText = JSON.stringify({ error: "Tidak dapat menghubungi Gemini API" });
        for (const m of tryModels) {
          try {
            const upstream = await fetch(GEMINI_BASE + encodeURIComponent(m) + ":generateContent", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey,
              },
              body: payload,
              signal: AbortSignal.timeout(12000),
            });
            const text = await upstream.text();
            if (upstream.ok) {
              return reply(text, upstream.status, "application/json; charset=utf-8", "no-store");
            }
            lastStatus = upstream.status;
            lastText = text;
            // Jika model sedang penuh/limit sementara, coba model cadangan berikutnya
            if (upstream.status !== 503 && upstream.status !== 429 && upstream.status !== 404) {
              break;
            }
          } catch (innerErr) {
            lastStatus = 504;
            lastText = JSON.stringify({ error: "Model Gemini timeout: " + m });
          }
        }
        return reply(lastText, lastStatus, "application/json; charset=utf-8", "no-store");
      } catch (err) {
        return reply(JSON.stringify({ error: "Tidak dapat menghubungi Gemini API" }), 502, null, "no-store");
      }
    }

    if (request.method !== "GET") return reply(JSON.stringify({ error: "method tidak didukung" }), 405);
    let target = "";
    let type = "application/json; charset=utf-8";
    if (url.pathname === "/cuaca") {
      const adm4 = url.searchParams.get("adm4") || "";
      if (!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(adm4)) return reply(JSON.stringify({ error: "kode wilayah adm4 tidak valid" }), 400);
      target = BMKG_CUACA + encodeURIComponent(adm4);
    } else if (url.pathname === "/peringatan") {
      target = BMKG_ALERT;
      type = "application/xml; charset=utf-8";
    } else if (url.pathname === "/gempa/autogempa.json" || url.pathname === "/gempa/gempaterkini.json" || url.pathname === "/gempa/gempadirasakan.json") {
      target = BMKG_GEMPA + url.pathname.split("/").pop();
    } else {
      return reply(JSON.stringify({ error: "route tidak ditemukan" }), 404);
    }

    try {
      const upstream = await fetch(target, { headers: { "User-Agent": "BMKG-Info-Static-Website/1.0" } });
      if (!upstream.ok) return reply(JSON.stringify({ error: "BMKG membalas HTTP " + upstream.status }), 502);
      return reply(await upstream.text(), 200, type);
    } catch (err) {
      return reply(JSON.stringify({ error: "Tidak dapat menghubungi layanan BMKG" }), 502);
    }
  },
};
