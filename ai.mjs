export const AI_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-pro'],
    requiresKey: true,
    note: 'DeepSeek 官方或兼容网关'
  },
  {
    id: 'openai',
    name: 'OpenAI (GPT)',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    requiresKey: true,
    note: 'OpenAI 官方接口'
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    requiresKey: true,
    note: '原生 Messages API（x-api-key）'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    requiresKey: true,
    note: '原生 Gemini API（x-goog-api-key）'
  },
  {
    id: 'qwen',
    name: '通义千问 (Qwen)',
    protocol: 'openai',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
    requiresKey: true,
    note: '阿里云百炼 OpenAI 兼容模式'
  },
  {
    id: 'zhipu',
    name: '智谱清言 (GLM)',
    protocol: 'openai',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-4-flash', 'glm-4-air'],
    requiresKey: true,
    note: '智谱开放平台'
  },
  {
    id: 'moonshot',
    name: '月之暗面 (Kimi)',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview'],
    requiresKey: true,
    note: 'Moonshot 开放平台'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter（多模型聚合）',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-3.5-sonnet',
    models: ['anthropic/claude-3.5-sonnet', 'openai/gpt-4o-mini', 'google/gemini-2.5-flash', 'deepseek/deepseek-chat'],
    requiresKey: true,
    note: '单 Key 调用多家顶级模型'
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:14b',
    models: ['qwen2.5:14b', 'qwen2.5:7b', 'deepseek-r1:14b', 'llama3.1:8b'],
    requiresKey: false,
    note: '仅本机单人模式可用，无需 API Key'
  },
  {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    protocol: 'openai',
    defaultBaseUrl: '',
    defaultModel: '',
    models: [],
    requiresKey: true,
    note: '硅基流动、火山方舟、vLLM 等任意兼容接口'
  }
];

export const providerById = id => AI_PROVIDERS.find(p => p.id === id) || null;

export function inferProviderId({ provider, baseUrl, model } = {}) {
  if (provider && providerById(provider)) return provider;
  const u = String(baseUrl || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  if (u.includes('api.anthropic.com') || /\/anthropic(\/|$)/.test(u) || /^claude[-_]/i.test(m)) return 'anthropic';
  if (u.includes('generativelanguage.googleapis.com') || /^gemini[-_]/i.test(m)) return 'gemini';
  if (u.includes('api.openai.com') || /^(gpt-|o1|o3|o4)/i.test(m)) return 'openai';
  if (u.includes('dashscope.aliyuncs.com')) return 'qwen';
  if (u.includes('bigmodel.cn')) return 'zhipu';
  if (u.includes('moonshot.cn')) return 'moonshot';
  if (u.includes('openrouter.ai')) return 'openrouter';
  if (u.includes('11434')) return 'ollama';
  if (u.includes('deepseek.com') || /^deepseek/i.test(m)) return 'deepseek';
  return 'deepseek';
}

export function resolveAiConfig(env = {}) {
  const explicitProvider = String(env.AI_PROVIDER || '').trim().toLowerCase();
  const rawApiKey = String(env.AI_API_KEY ?? env.DEEPSEEK_API_KEY ?? '').trim();
  const rawModel = String(env.AI_MODEL ?? env.DEEPSEEK_MODEL ?? '').trim();
  const rawBaseUrl = String(env.AI_BASE_URL ?? env.DEEPSEEK_BASE_URL ?? '').trim().replace(/\/+$/, '');

  const providerId = inferProviderId({ provider: explicitProvider, baseUrl: rawBaseUrl, model: rawModel });
  const preset = providerById(providerId) || providerById('deepseek');
  const protocol = preset.protocol;

  // Preserve exact historical default for legacy DeepSeek env without explicit AI_PROVIDER/baseUrl
  const legacyDefaultBase = !explicitProvider && providerId === 'deepseek' ? 'https://api.deepseek.com' : preset.defaultBaseUrl;
  const legacyDefaultModel = !explicitProvider && providerId === 'deepseek' ? 'deepseek-v4-pro' : preset.defaultModel;

  const baseUrl = (rawBaseUrl || legacyDefaultBase).replace(/\/+$/, '');
  const model = rawModel || legacyDefaultModel;
  const requiresKey = preset.requiresKey !== false;

  return {
    provider: providerId,
    protocol,
    apiKey: rawApiKey,
    model,
    baseUrl,
    requiresKey
  };
}

export function isAiConfigured(env = {}) {
  const cfg = resolveAiConfig(env);
  if (cfg.requiresKey) return !!cfg.apiKey;
  return !!cfg.baseUrl;
}

export function parseAiJson(raw) {
  if (typeof raw !== 'string') throw Error('empty');
  let text = raw.trim();
  if (!text) throw Error('empty');
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) text = fenced[1].trim();
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
  throw Error('invalid json');
}

function buildOpenAiUrl(baseUrl) {
  if (/\/chat\/completions$/i.test(baseUrl)) return baseUrl;
  return `${baseUrl}/chat/completions`;
}

function buildAnthropicUrl(baseUrl) {
  if (/\/messages$/i.test(baseUrl)) return baseUrl;
  if (/\/v1$/i.test(baseUrl)) return `${baseUrl}/messages`;
  return `${baseUrl}/v1/messages`;
}

function buildGeminiUrl(baseUrl, model) {
  if (/:generateContent$/i.test(baseUrl)) return baseUrl;
  return `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
}

function buildOpenAiBody(cfg, { system, user, maxTokens, jsonMode }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: user });
  const body = { model: cfg.model, messages };
  if (/^(o1|o3|o4|gpt-5)/i.test(cfg.model)) body.max_completion_tokens = maxTokens;
  else body.max_tokens = maxTokens;
  if (/deepseek-v4/i.test(cfg.model) || /napi\.t\.e0b\.cc/i.test(cfg.baseUrl)) {
    body.thinking = { type: 'disabled' };
  }
  if (jsonMode) body.response_format = { type: 'json_object' };
  return body;
}

async function callOpenAi(cfg, opts, fetcher) {
  const url = buildOpenAiUrl(cfg.baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const send = body => fetcher(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs)
  });
  let response = await send(buildOpenAiBody(cfg, opts));
  if (response.status === 400 && opts.jsonMode) {
    response = await send(buildOpenAiBody(cfg, { ...opts, jsonMode: false }));
  }
  if (!response.ok) return { ok: false, status: response.status };
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, malformed: true }; }
  const c = payload?.choices?.[0];
  if (!c || (c.finish_reason && c.finish_reason !== 'stop') || !c.message?.content) {
    return { ok: false, malformed: true };
  }
  return { ok: true, text: c.message.content, usage: payload.usage || null };
}

async function callAnthropic(cfg, opts, fetcher) {
  const url = buildAnthropicUrl(cfg.baseUrl);
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': cfg.apiKey,
    'anthropic-version': '2023-06-01'
  };
  const body = {
    model: cfg.model,
    max_tokens: opts.maxTokens,
    messages: [{ role: 'user', content: opts.user }]
  };
  if (opts.system) body.system = opts.system;
  const response = await fetcher(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs)
  });
  if (!response.ok) return { ok: false, status: response.status };
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, malformed: true }; }
  if (payload?.stop_reason && !['end_turn', 'stop_sequence'].includes(payload.stop_reason)) {
    return { ok: false, malformed: true };
  }
  const text = Array.isArray(payload?.content)
    ? payload.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('')
    : '';
  if (!text.trim()) return { ok: false, malformed: true };
  return { ok: true, text, usage: payload.usage || null };
}

async function callGemini(cfg, opts, fetcher) {
  const url = buildGeminiUrl(cfg.baseUrl, cfg.model);
  const headers = {
    'Content-Type': 'application/json',
    'x-goog-api-key': cfg.apiKey
  };
  const body = {
    contents: [{ role: 'user', parts: [{ text: opts.user }] }],
    generationConfig: { maxOutputTokens: opts.maxTokens }
  };
  if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };
  if (opts.jsonMode) body.generationConfig.responseMimeType = 'application/json';
  const send = reqBody => fetcher(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(reqBody),
    signal: AbortSignal.timeout(opts.timeoutMs)
  });
  let response = await send(body);
  if (response.status === 400 && opts.jsonMode) {
    const fallback = { ...body, generationConfig: { maxOutputTokens: opts.maxTokens } };
    response = await send(fallback);
  }
  if (!response.ok) return { ok: false, status: response.status };
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, malformed: true }; }
  const cand = payload?.candidates?.[0];
  if (!cand || (cand.finishReason && cand.finishReason !== 'STOP')) {
    return { ok: false, malformed: true };
  }
  const text = Array.isArray(cand?.content?.parts)
    ? cand.content.parts.filter(p => typeof p?.text === 'string').map(p => p.text).join('')
    : '';
  if (!text.trim()) return { ok: false, malformed: true };
  return { ok: true, text, usage: payload.usageMetadata || null };
}

export async function callAi(env, { system = '', user, maxTokens = 2600, timeoutMs = 300000, jsonMode = false } = {}, fetcher = fetch) {
  const cfg = resolveAiConfig(env);
  if (cfg.requiresKey && !cfg.apiKey) return { ok: false, noKey: true };
  if (!cfg.baseUrl || !cfg.model) return { ok: false, invalidConfig: true };
  try {
    if (cfg.protocol === 'anthropic') return await callAnthropic(cfg, { system, user, maxTokens, timeoutMs, jsonMode }, fetcher);
    if (cfg.protocol === 'gemini') return await callGemini(cfg, { system, user, maxTokens, timeoutMs, jsonMode }, fetcher);
    return await callOpenAi(cfg, { system, user, maxTokens, timeoutMs, jsonMode }, fetcher);
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { ok: false, timeout: true };
    return { ok: false, network: true };
  }
}
