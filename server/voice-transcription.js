const crypto = require('crypto');
const axios = require('axios');

const VOICE_STT_PROVIDERS = ['groq', 'openai', 'gemini', 'openrouter', 'custom'];

const DEFAULT_STT_MODELS = {
    groq: 'whisper-large-v3-turbo',
    openai: 'whisper-1',
    gemini: 'gemini-2.0-flash',
    openrouter: 'google/gemini-2.5-flash-lite',
    custom: 'whisper-1'
};

function normalizeVoiceSttFields(input = {}) {
    const rawProvider = String(input.voiceSttProvider || '').trim().toLowerCase();
    const voiceSttProvider = VOICE_STT_PROVIDERS.includes(rawProvider) ? rawProvider : '';
    const voiceSttApiKey = String(input.voiceSttApiKey || '').trim();
    const voiceSttModel = String(input.voiceSttModel || '').trim();
    const voiceSttApiBase = String(input.voiceSttApiBase || '').trim().replace(/\/+$/, '');
    return {
        voiceSttProvider,
        voiceSttApiKey,
        voiceSttModel,
        voiceSttApiBase
    };
}

function resolveVoiceSttConfig(aiBot = {}) {
    const botProvider = String(aiBot.provider || 'gemini').trim().toLowerCase();
    const stt = normalizeVoiceSttFields(aiBot);
    const explicitProvider = stt.voiceSttProvider;

    if (!explicitProvider && botProvider === 'gemini') {
        return { mode: 'native_gemini' };
    }

    const provider = explicitProvider || botProvider;
    const isExplicit = Boolean(explicitProvider);
    const apiKey = stt.voiceSttApiKey || (provider === botProvider ? String(aiBot.apiKey || aiBot.geminiApiKey || '').trim() : '');
    const apiBase = provider === 'custom'
        ? (stt.voiceSttApiBase || (!isExplicit ? String(aiBot.apiBase || '').trim().replace(/\/+$/, '') : ''))
        : '';
    const model = stt.voiceSttModel || DEFAULT_STT_MODELS[provider] || 'whisper-1';

    return {
        mode: 'stt',
        provider,
        apiKey,
        model,
        apiBase,
        isExplicit
    };
}

function mimeToExtension(mimeType) {
    const lower = String(mimeType || '').toLowerCase();
    if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
    if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
    if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
    if (lower.includes('wav') || lower.includes('x-wav')) return 'wav';
    if (lower.includes('webm')) return 'webm';
    return 'ogg';
}

function mimeToAudioFormat(mimeType) {
    return mimeToExtension(mimeType);
}

function buildMultipartFormData(fields = [], filePart = null) {
    const boundary = `----tgtest-stt-${crypto.randomBytes(12).toString('hex')}`;
    const chunks = [];

    for (const [name, value] of fields) {
        const safeName = String(name || '').replace(/[\r\n"]/g, '');
        chunks.push(Buffer.from(
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${safeName}"\r\n\r\n` +
            `${String(value ?? '')}\r\n`,
            'utf8'
        ));
    }

    if (filePart && filePart.buffer) {
        const fieldName = String(filePart.fieldName || 'file').replace(/[\r\n"]/g, '');
        const filename = String(filePart.filename || 'voice.ogg').replace(/[\r\n"]/g, '');
        const contentType = String(filePart.contentType || 'audio/ogg').replace(/[\r\n]/g, '');
        chunks.push(Buffer.from(
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
            `Content-Type: ${contentType}\r\n\r\n`,
            'utf8'
        ));
        chunks.push(Buffer.isBuffer(filePart.buffer) ? filePart.buffer : Buffer.from(filePart.buffer));
        chunks.push(Buffer.from('\r\n', 'utf8'));
    }

    chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

    return {
        body: Buffer.concat(chunks),
        contentType: `multipart/form-data; boundary=${boundary}`
    };
}

function extractApiErrorMessage(err) {
    return String(
        err?.response?.data?.error?.message ||
        err?.response?.data?.error?.status ||
        err?.response?.data?.message ||
        err?.message ||
        'unknown error'
    );
}

function extractTranscriptFromChatChoice(content) {
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (typeof part === 'string') return part;
                if (part && typeof part === 'object') return part.text || part.output_text || '';
                return '';
            })
            .join('\n')
            .trim();
    }
    return '';
}

async function transcribeTelegramAudio(sttConfig, audioPayload, httpClient = axios) {
    if (!audioPayload?.base64) {
        throw new Error('Голосовое сообщение пустое или не удалось скачать аудио из Telegram.');
    }

    const provider = String(sttConfig?.provider || '').trim().toLowerCase();
    const apiKey = String(sttConfig?.apiKey || '').trim();
    const apiBase = String(sttConfig?.apiBase || '').trim().replace(/\/+$/, '');
    const model = String(sttConfig?.model || DEFAULT_STT_MODELS[provider] || 'whisper-1').trim();
    const mimeType = String(audioPayload.mimeType || 'audio/ogg').trim() || 'audio/ogg';

    if (!VOICE_STT_PROVIDERS.includes(provider)) {
        throw new Error('Не указан поддерживаемый STT-провайдер. Выберите провайдер в блоке "Распознавание голоса (STT)" в настройках AI-бота.');
    }

    if (provider === 'custom' && !apiBase) {
        throw new Error('Не указан URL API для STT. Заполните блок "Распознавание голоса (STT)" в настройках AI-бота.');
    }

    if (provider !== 'custom' && !apiKey) {
        throw new Error(`Не указан API Key для распознавания голоса (${provider}). Заполните блок "Распознавание голоса (STT)" в настройках AI-бота (например, бесплатный Groq Whisper).`);
    }

    let transcript = '';

    if (provider === 'groq' || provider === 'openai' || provider === 'custom') {
        const url = provider === 'groq'
            ? 'https://api.groq.com/openai/v1/audio/transcriptions'
            : (provider === 'openai'
                ? 'https://api.openai.com/v1/audio/transcriptions'
                : `${apiBase}/audio/transcriptions`);

        const fileBuffer = Buffer.from(audioPayload.base64, 'base64');
        const ext = mimeToExtension(mimeType);
        const multipart = buildMultipartFormData(
            [
                ['model', model],
                ['response_format', 'json']
            ],
            {
                fieldName: 'file',
                filename: `voice.${ext}`,
                contentType: mimeType,
                buffer: fileBuffer
            }
        );

        const headers = {
            'Content-Type': multipart.contentType,
            'Content-Length': multipart.body.length
        };
        if (apiKey) {
            headers['Authorization'] = `Bearer ${apiKey}`;
        }

        try {
            const response = await httpClient.post(url, multipart.body, {
                headers,
                timeout: 60000,
                maxBodyLength: Infinity,
                maxContentLength: Infinity
            });
            transcript = typeof response?.data === 'string'
                ? response.data.trim()
                : String(response?.data?.text || '').trim();
        } catch (err) {
            const status = Number(err?.response?.status || 0);
            const code = String(err?.response?.data?.error?.code || '').toLowerCase();
            const message = extractApiErrorMessage(err);
            const isUnsupportedCustom = provider === 'custom' && !sttConfig?.isExplicit && (
                [404, 405, 501, 503].includes(status) ||
                code === 'model_not_found' ||
                /model_not_found|no available channel|нет доступного канала/i.test(message)
            );
            if (isUnsupportedCustom) {
                throw new Error(`Провайдер бота (${apiBase}) не поддерживает распознавание голосовых. Укажите STT-провайдер и API Key в настройках AI-бота (например, бесплатный Groq Whisper).`);
            }
            throw new Error(`Ошибка STT (${provider}): ${message}`);
        }
    } else if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        try {
            const response = await httpClient.post(url, {
                contents: [
                    {
                        role: 'user',
                        parts: [
                            { text: 'Расшифруй это голосовое сообщение дословно, сохраняя язык оригинала. Верни только сам текст речи без комментариев и пояснений.' },
                            {
                                inline_data: {
                                    mime_type: mimeType,
                                    data: audioPayload.base64
                                }
                            }
                        ]
                    }
                ],
                generationConfig: {
                    temperature: 0,
                    maxOutputTokens: 2048
                }
            }, {
                timeout: 60000
            });
            const parts = response?.data?.candidates?.[0]?.content?.parts || [];
            transcript = parts.map((part) => part?.text || '').join('\n').trim();
        } catch (err) {
            throw new Error(`Ошибка STT (gemini): ${extractApiErrorMessage(err)}`);
        }
    } else if (provider === 'openrouter') {
        try {
            const response = await httpClient.post(
                'https://openrouter.ai/api/v1/chat/completions',
                {
                    model,
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    type: 'text',
                                    text: 'Расшифруй это голосовое сообщение дословно, сохраняя язык оригинала. Верни только сам текст речи без комментариев.'
                                },
                                {
                                    type: 'input_audio',
                                    input_audio: {
                                        data: audioPayload.base64,
                                        format: mimeToAudioFormat(mimeType)
                                    }
                                }
                            ]
                        }
                    ]
                },
                {
                    timeout: 60000,
                    headers: {
                        Authorization: `Bearer ${apiKey}`,
                        'Content-Type': 'application/json',
                        'X-Title': 'TG_TEST AI Bot STT'
                    }
                }
            );
            transcript = extractTranscriptFromChatChoice(response?.data?.choices?.[0]?.message?.content);
        } catch (err) {
            throw new Error(`Ошибка STT (openrouter): ${extractApiErrorMessage(err)}`);
        }
    }

    const cleaned = String(transcript || '').trim();
    if (!cleaned) {
        throw new Error('Не удалось распознать речь в голосовом сообщении (пустой результат).');
    }
    return cleaned;
}

module.exports = {
    VOICE_STT_PROVIDERS,
    DEFAULT_STT_MODELS,
    normalizeVoiceSttFields,
    resolveVoiceSttConfig,
    mimeToExtension,
    mimeToAudioFormat,
    buildMultipartFormData,
    transcribeTelegramAudio
};
