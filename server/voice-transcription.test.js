const test = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeVoiceSttFields,
    resolveVoiceSttConfig,
    mimeToExtension,
    mimeToAudioFormat,
    buildMultipartFormData,
    transcribeTelegramAudio
} = require('./voice-transcription');

test('resolveVoiceSttConfig keeps native_gemini when provider is gemini and no explicit STT', () => {
    const cfg = resolveVoiceSttConfig({ provider: 'gemini', apiKey: 'gm-key', model: 'gemini-2.0-flash' });
    assert.deepEqual(cfg, { mode: 'native_gemini' });
});

test('resolveVoiceSttConfig uses explicit Groq STT config for custom bot', () => {
    const cfg = resolveVoiceSttConfig({
        provider: 'custom',
        apiBase: 'https://1app.ru/v1',
        apiKey: 'bot-key',
        voiceSttProvider: 'groq',
        voiceSttApiKey: 'gsk-123'
    });
    assert.deepEqual(cfg, {
        mode: 'stt',
        provider: 'groq',
        apiKey: 'gsk-123',
        model: 'whisper-large-v3-turbo',
        apiBase: '',
        isExplicit: true
    });
});

test('resolveVoiceSttConfig reuses bot apiKey for groq provider without explicit STT', () => {
    const cfg = resolveVoiceSttConfig({
        provider: 'groq',
        apiKey: 'gsk-bot-key'
    });
    assert.deepEqual(cfg, {
        mode: 'stt',
        provider: 'groq',
        apiKey: 'gsk-bot-key',
        model: 'whisper-large-v3-turbo',
        apiBase: '',
        isExplicit: false
    });
});

test('resolveVoiceSttConfig falls back to custom apiBase and whisper-1 when no explicit STT', () => {
    const cfg = resolveVoiceSttConfig({
        provider: 'custom',
        apiBase: 'https://1app.ru/v1/',
        apiKey: 'sk-custom'
    });
    assert.deepEqual(cfg, {
        mode: 'stt',
        provider: 'custom',
        apiKey: 'sk-custom',
        model: 'whisper-1',
        apiBase: 'https://1app.ru/v1',
        isExplicit: false
    });
});

test('normalizeVoiceSttFields clears unknown provider and trims trailing slash', () => {
    const normalized = normalizeVoiceSttFields({
        voiceSttProvider: 'UNKNOWN',
        voiceSttApiKey: '  key  ',
        voiceSttModel: '  model-1 ',
        voiceSttApiBase: ' https://example.com/v1/// '
    });
    assert.deepEqual(normalized, {
        voiceSttProvider: '',
        voiceSttApiKey: 'key',
        voiceSttModel: 'model-1',
        voiceSttApiBase: 'https://example.com/v1'
    });
});

test('mimeToExtension and mimeToAudioFormat map common audio types', () => {
    assert.equal(mimeToExtension('audio/ogg'), 'ogg');
    assert.equal(mimeToExtension('audio/opus'), 'ogg');
    assert.equal(mimeToExtension('audio/mpeg'), 'mp3');
    assert.equal(mimeToExtension('audio/mp4'), 'm4a');
    assert.equal(mimeToExtension('audio/wav'), 'wav');
    assert.equal(mimeToExtension('audio/webm'), 'webm');
    assert.equal(mimeToAudioFormat('audio/x-wav'), 'wav');
    assert.equal(mimeToAudioFormat('application/octet-stream'), 'ogg');
});

test('buildMultipartFormData builds valid multipart payload with boundary', () => {
    const payload = Buffer.from('OGGDATA');
    const result = buildMultipartFormData(
        [['model', 'whisper-large-v3-turbo'], ['response_format', 'json']],
        { fieldName: 'file', filename: 'voice.ogg', contentType: 'audio/ogg', buffer: payload }
    );
    const match = result.contentType.match(/^multipart\/form-data; boundary=(.+)$/);
    assert.ok(match);
    const boundary = match[1];
    const text = result.body.toString('utf8');
    assert.ok(text.includes(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3-turbo\r\n`));
    assert.ok(text.includes('Content-Disposition: form-data; name="file"; filename="voice.ogg"\r\n'));
    assert.ok(text.includes('Content-Type: audio/ogg\r\n\r\nOGGDATA\r\n'));
    assert.ok(text.endsWith(`--${boundary}--\r\n`));
});

test('transcribeTelegramAudio sends multipart request to Groq', async () => {
    let captured;
    const mockHttp = {
        post: async (url, body, config) => {
            captured = { url, body, config };
            return { data: { text: ' Привет, покажи мои запросы ' } };
        }
    };
    const audio = { base64: Buffer.from('fake-ogg').toString('base64'), mimeType: 'audio/ogg' };
    const text = await transcribeTelegramAudio({
        provider: 'groq',
        apiKey: 'gsk-test',
        model: 'whisper-large-v3-turbo',
        isExplicit: true
    }, audio, mockHttp);

    assert.equal(text, 'Привет, покажи мои запросы');
    assert.equal(captured.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(captured.config.headers.Authorization, 'Bearer gsk-test');
    assert.match(captured.config.headers['Content-Type'], /^multipart\/form-data; boundary=/);
    const bodyText = captured.body.toString('utf8');
    assert.ok(bodyText.includes('whisper-large-v3-turbo'));
    assert.ok(bodyText.includes('filename="voice.ogg"'));
    assert.ok(bodyText.includes('fake-ogg'));
});

test('transcribeTelegramAudio sends request to OpenAI endpoint', async () => {
    let capturedUrl = '';
    const mockHttp = {
        post: async (url) => {
            capturedUrl = url;
            return { data: { text: 'OpenAI transcript' } };
        }
    };
    const audio = { base64: Buffer.from('abc').toString('base64'), mimeType: 'audio/mpeg' };
    const text = await transcribeTelegramAudio({
        provider: 'openai',
        apiKey: 'sk-test',
        model: 'whisper-1',
        isExplicit: true
    }, audio, mockHttp);

    assert.equal(capturedUrl, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(text, 'OpenAI transcript');
});

test('transcribeTelegramAudio returns helpful Russian error when implicit custom provider returns 503 model_not_found', async () => {
    const mockHttp = {
        post: async () => {
            const err = new Error('Request failed with status code 503');
            err.response = {
                status: 503,
                data: { error: { code: 'model_not_found', message: 'Нет доступного канала для модели whisper-1' } }
            };
            throw err;
        }
    };
    const audio = { base64: Buffer.from('abc').toString('base64'), mimeType: 'audio/ogg' };
    await assert.rejects(
        () => transcribeTelegramAudio({
            provider: 'custom',
            apiBase: 'https://1app.ru/v1',
            apiKey: 'sk-custom',
            model: 'whisper-1',
            isExplicit: false
        }, audio, mockHttp),
        /Провайдер бота \(https:\/\/1app\.ru\/v1\) не поддерживает распознавание голосовых/
    );
});

test('transcribeTelegramAudio calls Gemini generateContent with inline_data', async () => {
    let captured;
    const mockHttp = {
        post: async (url, payload) => {
            captured = { url, payload };
            return {
                data: {
                    candidates: [
                        { content: { parts: [{ text: 'Напомни позвонить завтра' }] } }
                    ]
                }
            };
        }
    };
    const audio = { base64: Buffer.from('xyz').toString('base64'), mimeType: 'audio/ogg' };
    const text = await transcribeTelegramAudio({
        provider: 'gemini',
        apiKey: 'gm-key',
        model: 'gemini-2.0-flash',
        isExplicit: true
    }, audio, mockHttp);

    assert.equal(text, 'Напомни позвонить завтра');
    assert.match(captured.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.0-flash:generateContent\?key=gm-key$/);
    assert.deepEqual(captured.payload.contents[0].parts[1], {
        inline_data: { mime_type: 'audio/ogg', data: audio.base64 }
    });
});

test('transcribeTelegramAudio calls OpenRouter chat/completions with input_audio ogg', async () => {
    let captured;
    const mockHttp = {
        post: async (url, payload, config) => {
            captured = { url, payload, config };
            return {
                data: {
                    choices: [{ message: { content: 'Тест OpenRouter' } }]
                }
            };
        }
    };
    const audio = { base64: Buffer.from('or-audio').toString('base64'), mimeType: 'audio/ogg' };
    const text = await transcribeTelegramAudio({
        provider: 'openrouter',
        apiKey: 'sk-or-test',
        model: 'google/gemini-2.5-flash-lite',
        isExplicit: true
    }, audio, mockHttp);

    assert.equal(text, 'Тест OpenRouter');
    assert.equal(captured.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(captured.config.headers.Authorization, 'Bearer sk-or-test');
    assert.deepEqual(captured.payload.messages[0].content[1], {
        type: 'input_audio',
        input_audio: { data: audio.base64, format: 'ogg' }
    });
});

test('transcribeTelegramAudio throws readable error when Groq API key is missing', async () => {
    const audio = { base64: Buffer.from('abc').toString('base64'), mimeType: 'audio/ogg' };
    await assert.rejects(
        () => transcribeTelegramAudio({
            provider: 'groq',
            apiKey: '',
            model: 'whisper-large-v3-turbo',
            isExplicit: true
        }, audio),
        /Не указан API Key для распознавания голоса \(groq\)/
    );
});
