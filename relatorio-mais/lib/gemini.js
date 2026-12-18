'use strict';

// Shared Gemini transport. Never log the API key, submitted reports or responses.
const DEFAULT_FALLBACKS = 'gemini-3.5-flash-lite,gemini-4-hydrogen';
const unavailable = new Map();

function models(task) {
  const textTask = task === 'revisar' || task === 'organizar';
  return [...new Set([
    ...(textTask ? [process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite'] : []),
    process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    ...(process.env.GEMINI_FALLBACK_MODELS || DEFAULT_FALLBACKS).split(',')
  ].map(m => m.trim().replace(/^models\//, '')).filter(m => /^[a-zA-Z0-9._-]+$/.test(m)))].slice(0, 3);
}

function readBody(req, res) {
  if (req.method !== 'POST') {
    res.setHeader?.('Allow', 'POST');
    res.status(405).json({ error: 'Método inválido' });
    return null;
  }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    res.status(400).json({ error: 'JSON inválido' });
    return null;
  }
}

function fail(res, kind) {
  const errors = {
    config: [503, 'Gemini não configurado no servidor.'],
    auth: [502, 'Gemini recusou a chave ou a permissão. Confira a configuração no servidor.'],
    quota: [429, 'Limite de uso do Gemini atingido. Confira a quota ou aguarde e tente novamente.'],
    model: [502, 'Modelo Gemini indisponível ou incompatível com a conta.'],
    blocked: [422, 'O Gemini não pôde processar este conteúdo. Confira o relato ou use o modo manual.'],
    timeout: [504, 'O Gemini demorou demais para responder. Tente novamente.'],
    unavailable: [502, 'Gemini temporariamente indisponível. Tente novamente.']
  };
  const [status, error] = errors[kind] || errors.unavailable;
  return res.status(status).json({ error });
}

function modelConfig(model, schema, structured) {
  const config = { responseMimeType: 'application/json', ...(structured ? { responseSchema: schema } : {}) };
  // These model families support LOW; MINIMAL is not supported on 3.8 or Hydrogen.
  if (/^gemini-(3\.8-flash|4-hydrogen)(?:$|-)/.test(model)) {
    config.thinkingConfig = { thinkingLevel: 'LOW' };
  } else {
    config.temperature = 0.1;
  }
  return config;
}

async function generate(res, { task, parts, instruction, schema, validate, attemptMs = 10000, totalMs = 24000, jsonMode = false }) {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return fail(res, 'config');
  const configured = models(task);
  if (!configured.length) return fail(res, 'model');
  const now = Date.now();
  const deadline = now + totalMs;
  const eligible = configured.filter(model => (unavailable.get(model) || 0) <= now);
  // If all models are temporarily marked unavailable, still allow one probe.
  const candidates = eligible.length ? eligible : configured.slice(0, 1);
  let failure = 'unavailable', sawQuota = false, sawOverload = false, structured = !jsonMode;
  for (const model of candidates) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) break;
    const started = Date.now();
    let status;
    const report = result => console.info('Gemini', { task, model, status: status || null, result, elapsedMs: Date.now() - started });
    try {
      const payload = {
        ...(instruction ? { systemInstruction: { parts: [{ text: instruction + (jsonMode ? '\nRetorne somente um objeto JSON, sem Markdown, com os campos obrigatórios e os tipos indicados neste esquema: ' + JSON.stringify(schema) : '') }] } } : {}),
        contents: [{ role: 'user', parts }],
        generationConfig: modelConfig(model, schema, structured)
      };
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(Math.min(attemptMs, remaining))
      });
      status = r.status;
      if (!r.ok) {
        // Google may report invalid API keys as HTTP 400, rather than 401.
        const err = await r.json().catch(() => null);
        const reasons = Array.isArray(err?.error?.details) ? err.error.details.map(d => d?.reason) : [];
        if (status === 401 || status === 403 || reasons.includes('API_KEY_INVALID') || reasons.includes('API_KEY_SERVICE_BLOCKED')) {
          report('auth');
          return fail(res, 'auth');
        }
        if (status === 429) { failure = 'quota'; sawQuota = true; unavailable.set(model, Date.now() + 15000); }
        else if (status === 400 || status === 404) { failure = 'model'; if (status === 404) unavailable.set(model, Date.now() + 60000); }
        else if ([408, 504].includes(status)) failure = 'timeout';
        else { failure = 'unavailable'; if (status === 503) sawOverload = true; }
        report(failure);
        continue;
      }
      const result = await r.json();
      const candidate = result.candidates?.[0];
      if (result.promptFeedback?.blockReason || ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION'].includes(candidate?.finishReason)) {
        report('blocked');
        return fail(res, 'blocked');
      }
      if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
        failure = 'unavailable'; report('incomplete'); continue;
      }
      const content = candidate?.content?.parts?.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('') || '';
      let parsed;
      try { parsed = JSON.parse(content); } catch { failure = 'unavailable'; structured = true; report('invalid-json'); continue; }
      if (!validate(parsed)) { failure = 'unavailable'; structured = true; report('invalid-schema'); continue; }
      unavailable.delete(model);
      report('ok');
      return res.status(200).json(parsed);
    } catch (e) {
      failure = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'unavailable';
      report(failure);
    }
  }
  return fail(res, sawQuota ? 'quota' : sawOverload ? 'unavailable' : failure);
}

module.exports = { readBody, generate };
