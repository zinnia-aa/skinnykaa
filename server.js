require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Simple in-memory rate limiter: max 10 requests per IP per minute
const rateLimitMap = new Map();
function rateLimit(req, res, next) {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 60 * 1000;
  const max = 10;
  const entry = rateLimitMap.get(ip) || { count: 0, start: now };
  if (now - entry.start > windowMs) {
    rateLimitMap.set(ip, { count: 1, start: now });
    return next();
  }
  if (entry.count >= max) {
    return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
  }
  entry.count++;
  rateLimitMap.set(ip, entry);
  next();
}

// POST /api/analyse — receives base64 image, returns skin analysis JSON
app.post('/api/analyse', rateLimit, async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY. Check your environment variables.' });
  }

  const { imageB64 } = req.body;
  if (!imageB64) {
    return res.status(400).json({ error: 'No image provided.' });
  }

  const prompt = `You are a professional skincare AI assistant. Analyse the skin in this face photo carefully.
Respond ONLY with a raw JSON object — no markdown, no backticks, no explanation, no thinking. Just the JSON.

{
  "score": <integer 1-100, overall skin health>,
  "skin_type": "<Oily|Dry|Combination|Normal|Sensitive>",
  "concerns": [
    {"label": "<visible concern>", "severity": "<high|medium|low>"}
  ],
  "keywords": ["<keyword1>","<keyword2>","<keyword3>"],
  "summary": "<2-3 friendly sentences describing what you observe. Mention positives. Address as 'your skin'.>",
  "routine_tip": "<one specific actionable morning or night routine tip>"
}

concerns: up to 4 items. keywords: 3-5 words from: acne, oily, dry, pores, pigmentation, sensitive, dull, aging, dehydrated, sun damage, redness, dark spots, fine lines, texture, combination, wrinkles, uneven tone, dead skin.`;

  try {
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { inline_data: { mime_type: 'image/jpeg', data: imageB64 } },
              { text: prompt }
            ]
          }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 2048 }
        })
      }
    );

    if (!geminiRes.ok) {
      const err = await geminiRes.json().catch(() => ({}));
      return res.status(geminiRes.status).json({ error: err.error?.message || `Gemini error ${geminiRes.status}` });
    }

    const data = await geminiRes.json();

    // Gemini 2.5 Flash uses thinking mode — the JSON may be in any text part
    const parts = data.candidates?.[0]?.content?.parts || [];
    const allText = parts.filter(p => p.text).map(p => p.text).join('');

    // Strip markdown fences and extract the JSON object
    const clean = allText.replace(/```json|```/g, '').trim();
    const jsonMatch = clean.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON found in Gemini response: ' + clean);

    const result = JSON.parse(jsonMatch[0]);

    // Ensure score is a number
    result.score = parseInt(result.score) || 0;

    console.log('Parsed result:', JSON.stringify(result));
    res.json(result);

  } catch (err) {
    console.error('Analysis error:', err);
    res.status(500).json({ error: err.message || 'Analysis failed. Please try again.' });
  }
});

// Health check
app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

// Serve frontend for all other routes
app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`SkinLens running on http://localhost:${PORT}`));
