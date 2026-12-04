/**
 * Vercel sunucu fonksiyonu: Unsplash API aracısı
 *
 * Unsplash erişim anahtarı yalnızca burada, ortam değişkeninde durur
 * (UNSPLASH_ACCESS_KEY) ve tarayıcıya hiç gönderilmez.
 *
 * GET  /api/unsplash?q=deniz&page=1&lang=tr  → görsel arama
 * POST /api/unsplash  { "url": "<download_location>" }
 *      → görsel panoya eklendiğinde Unsplash'e "indirme" bildirimi
 *        (Unsplash API kuralları gereği zorunlu)
 */

const API = "https://api.unsplash.com";
const PER_PAGE = 24;
const TIMEOUT_MS = 8000;

module.exports = async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");

  // Başka sitelerin, ziyaretçilerinin tarayıcısı üzerinden bu fonksiyonu
  // (ve Unsplash kotamızı) kullanmasını engelle. Tarayıcılar bu başlığı kendisi ekler.
  if (req.headers["sec-fetch-site"] === "cross-site") {
    return send(res, 403, { error: "forbidden" });
  }

  const key = process.env.UNSPLASH_ACCESS_KEY;
  if (!key) return send(res, 503, { error: "missing_key" });

  try {
    if (req.method === "GET") return await search(req, res, key);
    if (req.method === "POST") return await trackDownload(req, res, key);
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "method_not_allowed" });
  } catch (err) {
    console.error("Unsplash isteği başarısız:", err);
    return send(res, 502, { error: "upstream" });
  }
};

/* ----------------------------------------------------------- */

async function search(req, res, key) {
  const params = new URL(req.url, "http://localhost").searchParams;
  const q = (params.get("q") || "").trim().slice(0, 100);
  const page = Math.min(50, Math.max(1, parseInt(params.get("page"), 10) || 1));
  const lang = params.get("lang") === "en" ? "en" : "tr";

  if (!q) return send(res, 400, { error: "missing_query" });

  let r = await unsplash(searchUrl(q, page, lang), key);
  let data = r.ok ? await r.json() : null;

  // Türkçe arama sonuç vermezse dil belirtmeden bir kez daha dene
  if (r.ok && lang === "tr" && data && data.total === 0) {
    r = await unsplash(searchUrl(q, page, null), key);
    data = r.ok ? await r.json() : null;
  }

  if (!r.ok) return upstreamError(res, r);

  const results = (data.results || []).map(toPhoto).filter(Boolean);
  return send(
    res,
    200,
    { page, totalPages: data.total_pages || 0, results },
    // Aynı aramalar Vercel önbelleğinden gelsin; saatlik istek sınırını korur
    "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400"
  );
}

function searchUrl(q, page, lang) {
  const sp = new URLSearchParams({
    query: q,
    page: String(page),
    per_page: String(PER_PAGE),
    content_filter: "high",
  });
  if (lang) sp.set("lang", lang);
  return `${API}/search/photos?${sp}`;
}

// Tarayıcıya yalnızca gereken alanları gönder
function toPhoto(p) {
  if (!p || !p.id || !p.urls || !p.user) return null;
  let full = p.urls.regular;
  try {
    // Pano için 1600 px genişlikte sürüm (Unsplash'in dinamik boyutlandırması)
    const u = new URL(p.urls.raw);
    u.searchParams.set("w", "1600");
    u.searchParams.set("fit", "max");
    u.searchParams.set("q", "80");
    u.searchParams.set("fm", "jpg");
    full = u.toString();
  } catch (_) {
    /* regular kullan */
  }
  return {
    id: p.id,
    w: p.width,
    h: p.height,
    color: p.color || "#EDE5DE",
    alt: p.alt_description || p.description || "",
    thumb: p.urls.small,
    full,
    link: p.links && p.links.html,
    download: p.links && p.links.download_location,
    user: {
      name: p.user.name || p.user.username || "Unsplash",
      link: (p.user.links && p.user.links.html) || `https://unsplash.com/@${p.user.username}`,
    },
  };
}

/* ----------------------------------------------------------- */

async function trackDownload(req, res, key) {
  const body = await readJson(req);
  const target = body && typeof body.url === "string" ? body.url : "";

  // Yalnızca Unsplash'in indirme adresine istek at (başka adreslere aracılık etme)
  let url;
  try {
    url = new URL(target);
  } catch (_) {
    return send(res, 400, { error: "bad_url" });
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.unsplash.com" ||
    !/^\/photos\/[A-Za-z0-9_-]+\/download$/.test(url.pathname)
  ) {
    return send(res, 400, { error: "bad_url" });
  }

  const r = await unsplash(url.toString(), key);
  if (!r.ok) return upstreamError(res, r);
  return send(res, 200, { ok: true });
}

/* ----------------------------------------------------------- */

function unsplash(url, key) {
  return fetch(url, {
    headers: {
      Authorization: `Client-ID ${key}`,
      "Accept-Version": "v1",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

function upstreamError(res, r) {
  if (r.status === 401) return send(res, 503, { error: "bad_key" });
  if (r.status === 403 || r.status === 429) return send(res, 429, { error: "rate_limited" });
  return send(res, 502, { error: "upstream", status: r.status });
}

async function readJson(req) {
  // Vercel çoğu zaman gövdeyi kendisi ayrıştırır
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch (_) { return null; }
  }
  // Ayrıştırılmamışsa akıştan oku (en fazla 4 KB)
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 4096) {
        req.destroy();
        resolve(null);
      }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(raw)); } catch (_) { resolve(null); }
    });
    req.on("error", () => resolve(null));
  });
}

function send(res, status, body, cache = "no-store") {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cache);
  res.end(JSON.stringify(body));
}
