import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { translate as googleTranslate } from 'google-translate-api-x';
import { translate as bingTranslate } from 'bing-translate-api';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const adminApp = initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const FOUNDER_EMAIL = 'akshatsingh20032@gmail.com';
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

// CORS for Capacitor Android/iOS WebView & PWA origins
const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^capacitor:\/\/localhost$/,
  /^ionic:\/\/localhost$/,
  /^https:\/\/[a-z0-9.-]+\.(run\.app|cloud\.run)$/
];

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN_PATTERNS.some((rx) => rx.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

app.use((_req, res, next) => {
  res.setHeader('X-Library-Backend', '1');
  next();
});

async function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified: Boolean(decoded.email_verified),
      isFounder: decoded.email === FOUNDER_EMAIL && Boolean(decoded.email_verified)
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in token. Please sign in again.' });
  }
}

// ==================== BOUNDED IN-MEMORY CACHES ====================
const TRANSLATE_CACHE = new Map();
const MAX_TRANSLATE_CACHE = 400;
function setTranslateCache(key, val) {
  if (TRANSLATE_CACHE.size >= MAX_TRANSLATE_CACHE) {
    const oldest = TRANSLATE_CACHE.keys().next().value;
    TRANSLATE_CACHE.delete(oldest);
  }
  TRANSLATE_CACHE.set(key, val);
}

const TTS_CACHE = new Map();
const MAX_TTS_CACHE = 100;
function setTtsCache(key, buf) {
  if (TTS_CACHE.size >= MAX_TTS_CACHE) {
    const oldest = TTS_CACHE.keys().next().value;
    TTS_CACHE.delete(oldest);
  }
  TTS_CACHE.set(key, buf);
}

// ==================== FREE MULTI-ENGINE TRANSLATION ====================
const SUPPORTED_LANGS = new Set([
  'hi', 'en', 'mr', 'bn', 'ta', 'te', 'gu', 'pa', 'ur', 'es', 'fr', 'de', 'ar', 'pt', 'ja'
]);

function splitTextForTranslation(text, maxChunkLen = 1100) {
  const paragraphs = String(text || '').split(/\n{2,}/);
  const chunks = [];
  let current = '';

  for (const para of paragraphs) {
    const clean = para.trim();
    if (!clean) continue;
    if (clean.length > maxChunkLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      const sentences = clean.match(/[^.!?\u0964]+[.!?\u0964]?\s*/g) || [clean];
      let buf = '';
      for (const s of sentences) {
        if ((buf + s).length > maxChunkLen && buf) {
          chunks.push(buf.trim());
          buf = s;
        } else {
          buf += s;
        }
      }
      if (buf.trim()) chunks.push(buf.trim());
    } else if (current && (current.length + clean.length + 2) > maxChunkLen) {
      chunks.push(current);
      current = clean;
    } else {
      current = current ? `${current}\n\n${clean}` : clean;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function translateChunkCascade(chunk, targetLang) {
  const cacheKey = `${targetLang}::${chunk}`;
  const hit = TRANSLATE_CACHE.get(cacheKey);
  if (hit) return hit;

  // 1. Primary: google-translate-api-x
  try {
    const res = await googleTranslate(chunk, { to: targetLang, forceTo: true });
    if (res?.text?.trim()) {
      const out = { text: res.text.trim(), engine: 'Neural Translate (Google)' };
      setTranslateCache(cacheKey, out);
      return out;
    }
  } catch {
    // fall through
  }

  // 2. Fallback: bing-translate-api
  try {
    const res = await bingTranslate(chunk, null, targetLang);
    if (res?.translation?.trim()) {
      const out = { text: res.translation.trim(), engine: 'Neural Translate (Microsoft)' };
      setTranslateCache(cacheKey, out);
      return out;
    }
  } catch {
    // fall through
  }

  // 3. Fallback: MyMemory API (<= 450 chars per call)
  const parts = splitTextForTranslation(chunk, 440);
  const translatedParts = [];
  for (const part of parts) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(part)}&langpair=en|${encodeURIComponent(targetLang)}&de=${encodeURIComponent(FOUNDER_EMAIL)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error(`Translation provider error (${resp.status})`);
    const data = await resp.json();
    const t = data?.responseData?.translatedText;
    if (!t) throw new Error('Empty translation response');
    translatedParts.push(t);
  }
  const out = { text: translatedParts.join(' '), engine: 'Neural Translate (MyMemory)' };
  setTranslateCache(cacheKey, out);
  return out;
}

app.post('/api/translate', authMiddleware, async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const targetLang = String(req.body?.targetLang || 'hi').toLowerCase().trim();
  if (!text) return res.status(400).json({ error: 'No text provided to translate.' });
  if (text.length > 8000) return res.status(400).json({ error: 'Passage too long for single translation (max 8000 characters).' });
  if (!SUPPORTED_LANGS.has(targetLang)) {
    return res.status(400).json({ error: 'Unsupported target language.' });
  }

  try {
    const chunks = splitTextForTranslation(text, 1100);
    const results = [];
    let engineUsed = 'Neural Translate';
    for (const chunk of chunks) {
      const r = await translateChunkCascade(chunk, targetLang);
      results.push(r.text);
      engineUsed = r.engine;
    }
    return res.json({
      translatedText: results.join('\n\n'),
      engine: engineUsed,
      note: `Translated via ${engineUsed}.`
    });
  } catch (err) {
    return res.status(502).json({
      error: err?.message || 'Translation service temporarily unreachable. Please retry.'
    });
  }
});

// ==================== FREE NEURAL AUDIO NARRATOR (PODCAST TTS) ====================
const ALLOWED_VOICES = new Map([
  ['en-IN-NeerjaNeural', { label: 'Neerja · English (India)', lang: 'en-IN', gender: 'female' }],
  ['en-IN-PrabhatNeural', { label: 'Prabhat · English (India)', lang: 'en-IN', gender: 'male' }],
  ['en-US-AriaNeural', { label: 'Aria · English (US)', lang: 'en-US', gender: 'female' }],
  ['en-US-GuyNeural', { label: 'Guy · English (US)', lang: 'en-US', gender: 'male' }],
  ['en-GB-SoniaNeural', { label: 'Sonia · English (UK)', lang: 'en-GB', gender: 'female' }],
  ['hi-IN-SwaraNeural', { label: 'Swara · Hindi (हिंदी)', lang: 'hi-IN', gender: 'female' }],
  ['hi-IN-MadhurNeural', { label: 'Madhur · Hindi (हिंदी)', lang: 'hi-IN', gender: 'male' }],
  ['es-ES-ElviraNeural', { label: 'Elvira · Spanish', lang: 'es-ES', gender: 'female' }],
  ['fr-FR-DeniseNeural', { label: 'Denise · French', lang: 'fr-FR', gender: 'female' }],
  ['de-DE-KatjaNeural', { label: 'Katja · German', lang: 'de-DE', gender: 'female' }],
  ['ar-SA-ZariyahNeural', { label: 'Zariyah · Arabic', lang: 'ar-SA', gender: 'female' }],
  ['ja-JP-NanamiNeural', { label: 'Nanami · Japanese', lang: 'ja-JP', gender: 'female' }],
  ['pt-BR-FranciscaNeural', { label: 'Francisca · Portuguese', lang: 'pt-BR', gender: 'female' }]
]);

const LANG_DEFAULT_VOICE = {
  hi: 'hi-IN-SwaraNeural',
  mr: 'hi-IN-SwaraNeural',
  bn: 'bn-IN-TanishaaNeural',
  ta: 'ta-IN-PallaviNeural',
  te: 'te-IN-ShrutiNeural',
  gu: 'gu-IN-DhwaniNeural',
  ur: 'ur-IN-GulNeural',
  es: 'es-ES-ElviraNeural',
  fr: 'fr-FR-DeniseNeural',
  de: 'de-DE-KatjaNeural',
  ar: 'ar-SA-ZariyahNeural',
  pt: 'pt-BR-FranciscaNeural',
  ja: 'ja-JP-NanamiNeural',
  en: 'en-IN-NeerjaNeural'
};

function selectVoiceForRequest(requestedVoice, text, langHint) {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const requestedMeta = ALLOWED_VOICES.get(requestedVoice);
  const isMale = requestedMeta?.gender === 'male';

  if (hasDevanagari) {
    if (requestedMeta?.lang === 'hi-IN') return requestedVoice;
    return isMale ? 'hi-IN-MadhurNeural' : 'hi-IN-SwaraNeural';
  }
  if (langHint && LANG_DEFAULT_VOICE[langHint] && (!requestedMeta || !requestedMeta.lang.startsWith(langHint))) {
    return LANG_DEFAULT_VOICE[langHint];
  }
  return requestedMeta ? requestedVoice : 'en-IN-NeerjaNeural';
}

async function synthesizeEdgeTtsBuffer(text, voice) {
  const cacheKey = `${voice}::${text}`;
  const cached = TTS_CACHE.get(cacheKey);
  if (cached) return cached;

  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text);
  const chunks = [];
  for await (const chunk of audioStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  try {
    tts.close?.();
  } catch {
    // ignore
  }
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error('Empty audio stream returned by narrator');
  setTtsCache(cacheKey, buf);
  return buf;
}

app.get('/api/tts/voices', (_req, res) => {
  const voices = Array.from(ALLOWED_VOICES.entries()).map(([id, meta]) => ({ id, ...meta }));
  res.json({ voices });
});

app.post('/api/tts', authMiddleware, async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const requestedVoice = String(req.body?.voice || 'en-IN-NeerjaNeural').trim();
  const langHint = String(req.body?.lang || '').toLowerCase().trim();

  if (!text) return res.status(400).json({ error: 'No text provided for audio narration.' });
  if (text.length > 1500) return res.status(400).json({ error: 'Audio segment too long (max 1500 characters).' });

  const voice = selectVoiceForRequest(requestedVoice, text, langHint);
  try {
    const audioBuf = await synthesizeEdgeTtsBuffer(text, voice);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-TTS-Voice', voice);
    return res.send(audioBuf);
  } catch (err) {
    // Fallback retry with safe default voice once
    try {
      const fallbackVoice = /[\u0900-\u097F]/.test(text) ? 'hi-IN-SwaraNeural' : 'en-US-AriaNeural';
      const audioBuf = await synthesizeEdgeTtsBuffer(text, fallbackVoice);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-TTS-Voice', fallbackVoice);
      return res.send(audioBuf);
    } catch {
      return res.status(502).json({
        error: err?.message || 'Audio narrator temporarily unavailable.'
      });
    }
  }
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'library',
    projectId: firebaseConfig.projectId,
    databaseId: firebaseConfig.firestoreDatabaseId
  });
});

// Serve built frontend and static public assets
const distDir = path.join(__dirname, 'dist');
const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
}
app.use(express.static(publicDir));

app.get('/{*splat}', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  const distIndex = path.join(distDir, 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  return res.sendFile(fs.existsSync(distIndex) ? distIndex : rootIndex);
});

app.listen(PORT, HOST, () => {
  console.log(`library server running on http://${HOST}:${PORT}`);
});
