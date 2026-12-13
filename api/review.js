// AdmitBros essay reviewer — server function (runs on Vercel).
// Your Anthropic API key lives in the ANTHROPIC_API_KEY environment variable,
// never in the page, so students can't see or steal it.

const MODEL = process.env.REVIEW_MODEL || "claude-haiku-5-5";
const MAX_WORDS = 1200;          // reject giant pastes
const PER_IP_PER_HOUR = 5;       // basic abuse guard

const LIMITS = {
  "UC Personal Insight Question": 350,
  "UC required transfer question (major prep)": 350,
  "Common App transfer essay": 650,
  "USC supplemental": 250,
};

// Simple in-memory rate limit. It resets when Vercel restarts the function,
// which is fine for a free tool. Swap for Vercel KV / Upstash if it gets big.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), hour = 3600e3;
  const list = (hits.get(ip) || []).filter(t => now - t < hour);
  if (list.length >= PER_IP_PER_HOUR) return true;
  list.push(now); hits.set(ip, list);
  return false;
}

function buildPrompt(school, kind, essay) {
  return `You are the AdmitBros essay coach. AdmitBros helps community college students transfer to top universities (UCs, USC and others). Review the student's essay honestly and specifically, like a sharp older friend who got in: encouraging, direct, no fluff.

Target school: ${school}
Essay type: ${kind}
Word limit: ${LIMITS[kind] || "not specified"}

Judge it on six areas, each 0-100:
1. Why transfer: is there a clear, forward-looking reason to transfer (not just escaping)?
2. Proof of growth at CC: concrete evidence of what they did and learned at community college.
3. Specific details: real moments, names, numbers instead of generic claims.
4. School & major fit: does it connect their goals to this school and major?
5. Voice: does it sound like a real person, not a template or AI?
6. Structure & clarity: strong opening, logical flow, ends with momentum, within the word limit.

Return ONLY JSON, no prose around it, in this shape:
{"score":0-100,"verdict":"one punchy sentence","areas":[6 integers in the order above],"strengths":["2-4 short points"],"fixes":[{"issue":"what's wrong","quote":"short exact phrase from the essay, under 15 words","rewrite":"a better version of that line in the student's voice"}],"next":"the single most important thing to do in the next draft"}
Give 3-5 fixes, most important first. If the text is not an essay, set score 0 and explain in verdict.

ESSAY:
"""
${essay}
"""`;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return res.status(429).json({ error: "Too many reviews. Try again in an hour." });

  const { school = "", kind = "", essay = "" } = req.body || {};
  const words = (String(essay).trim().match(/\S+/g) || []).length;
  if (words < 60) return res.status(400).json({ error: "Paste at least 60 words." });
  if (words > MAX_WORDS) return res.status(400).json({ error: "That's too long for one review." });

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        messages: [{ role: "user", content: buildPrompt(String(school).slice(0, 80), String(kind).slice(0, 80), String(essay)) }],
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      console.error("Anthropic error", data);
      return res.status(502).json({ error: "Review service error." });
    }
    const blocks = data.content || [];
    const text = blocks.filter(b => b.type === "text").map(b => b.text || "").join("");
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start < 0 || end <= start) {
      const info = { stop_reason: data.stop_reason, types: blocks.map(b => b.type), model: data.model };
      console.error("No JSON in reply", info, text.slice(0, 300));
      return res.status(502).json({ error: "Review service error.", info });
    }
    const json = JSON.parse(text.slice(start, end + 1));
    return res.status(200).json(json);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Something went wrong." });
  }
};
