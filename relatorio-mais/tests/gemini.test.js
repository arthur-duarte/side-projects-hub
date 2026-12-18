'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const revise = require('../api/revisar');
const organize = require('../api/organizar');
const transcribe = require('../api/transcrever');

const ok = (object, parts = []) => new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [...parts, { text: JSON.stringify(object) }] } }] }), { status: 200 });
const error = (status, details = []) => new Response(JSON.stringify({ error: { details } }), { status });

async function invoke(handler, body, responses, options = {}) {
  const prev = { fetch: global.fetch, key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL, fallback: process.env.GEMINI_FALLBACK_MODELS, text: process.env.GEMINI_TEXT_MODEL };
  const requests = [];
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_MODEL = options.model || 'gemini-3.8-flash';
  if (options.useDefaultTextModel) delete process.env.GEMINI_TEXT_MODEL; else process.env.GEMINI_TEXT_MODEL = process.env.GEMINI_MODEL;
  process.env.GEMINI_FALLBACK_MODELS = options.fallback || 'gemini-3.5-flash-lite,gemini-4-hydrogen';
  if (options.noKey) delete process.env.GEMINI_API_KEY;
  global.fetch = async (url, req) => {
    requests.push({ url, payload: JSON.parse(req.body), signal: req.signal });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return next;
  };
  const output = {};
  const res = { status(s) { output.status = s; return this; }, json(body) { output.body = body; return this; } };
  try {
    await handler({ method: options.method || 'POST', body }, res);
    return { ...output, requests };
  } finally {
    global.fetch = prev.fetch;
    for (const [name, key] of [['GEMINI_API_KEY','key'],['GEMINI_MODEL','model'],['GEMINI_FALLBACK_MODELS','fallback'],['GEMINI_TEXT_MODEL','text']]) {
      if (prev[key] === undefined) delete process.env[name]; else process.env[name] = prev[key];
    }
  }
}

test('revisão usa LOW e mantém apenas JSON sem thought', async () => {
  const result = await invoke(revise, { text: 'As atividade foi boa.' }, [ok({ text: 'As atividades foram boas.', pending: [] }, [{ thought: true, text: 'not JSON' }])]);
  assert.equal(result.status, 200);
  assert.equal(result.body.text, 'As atividades foram boas.');
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].payload.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal(result.requests[0].payload.generationConfig.responseMimeType, 'application/json');
});
test('revisão passa ao modelo seguinte quando 503, sem repetir', async () => {
  const result = await invoke(revise, { text: 'Teste.' }, [error(503), ok({ text: 'Teste.', pending: [] })]);
  assert.equal(result.status, 200);
  assert.equal(result.requests.length, 2);
  assert.notEqual(result.requests[0].url, result.requests[1].url);
});
test('chave inválida em HTTP 400 interrompe sem repetir', async () => {
  const result = await invoke(revise, { text: 'Teste.' }, [error(400, [{ reason: 'API_KEY_INVALID' }])]);
  assert.equal(result.status, 502); assert.equal(result.requests.length, 1); assert.match(result.body.error, /chave/);
});
test('sem chave ou conteúdo não chama Google', async () => {
  const absent = await invoke(revise, { text: 'Teste.' }, [], { noKey: true });
  assert.equal(absent.status, 503); assert.equal(absent.requests.length, 0);
  const invalid = await invoke(revise, { text: '' }, []);
  assert.equal(invalid.status, 400); assert.equal(invalid.requests.length, 0);
});
test('organização ignora thought e valida estrutura', async () => {
  const good = { oficina: 'Costura', responsavel: '', objetivo: '', activities: [{ date:'', what:'Atividade', how:'', materials:'' }], pending: [] };
  const result = await invoke(organize, { text: 'Atividade.' }, [ok({ activities: [null] }), ok(good, [{ thought: true, text: 'interno' }])]);
  assert.equal(result.status, 200); assert.deepEqual(result.body, good); assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].payload.generationConfig.responseSchema, undefined);
  assert.ok(result.requests[0].payload.systemInstruction.parts[0].text.includes('campos obrigatórios'));
  assert.ok(result.requests[1].payload.generationConfig.responseSchema);
});
test('transcrição aceita texto vazio e preserva áudio', async () => {
  const result = await invoke(transcribe, { mime:'audio/wav',audio:'AAAA' }, [ok({ text: '' })]);
  assert.equal(result.status, 200); assert.equal(result.body.text, '');
  assert.equal(result.requests[0].payload.contents[0].parts[0].inlineData.mimeType, 'audio/wav');
});
test('conteúdo bloqueado não tenta outro modelo', async () => {
  const result = await invoke(revise, { text: 'Teste.' }, [new Response(JSON.stringify({ promptFeedback: {blockReason:'SAFETY'} }), {status:200})]);
  assert.equal(result.status, 422); assert.equal(result.requests.length, 1);
});
test('timeout usa alternativa e mantém limite de solicitações', async () => {
  const result = await invoke(revise, { text:'Teste.' }, [new DOMException('timeout','TimeoutError'), error(503), ok({text:'Teste.',pending:[]})]);
  assert.equal(result.status, 200); assert.equal(result.requests.length, 3);
  assert.equal(result.requests[2].payload.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
});
test('quota traz mensagem específica e não repete o mesmo modelo', async () => {
  const result = await invoke(revise, { text:'Teste.' }, [error(429),error(429),error(429)], {model:'quota-model-a',fallback:'quota-model-b,quota-model-c'});
  assert.equal(result.status, 429); assert.equal(new Set(result.requests.map(r=>r.url)).size, 3);
});

test('modelo Flash-Lite é a primeira tentativa por padrão em revisão de texto', async () => {
  const result = await invoke(revise, { text: 'Teste.' }, [ok({ text: 'Teste.', pending: [] })], { useDefaultTextModel: true });
  assert.equal(result.status, 200);
  assert.match(result.requests[0].url, /gemini-3\.5-flash-lite:generateContent/);
  assert.equal(result.requests.length, 1);
});
