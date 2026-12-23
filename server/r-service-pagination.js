const crypto = require('crypto');

function buildRServicePaginationKeyboard({
    token,
    offset = 0,
    pageSize = 10,
    itemCount = 0,
    total = 0
} = {}) {
    const safeToken = String(token || '').trim().toLowerCase();
    const safePageSize = Math.max(1, Number(pageSize) || 10);
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeCount = Math.max(0, Number(itemCount) || 0);
    const safeTotal = Math.max(0, Number(total) || 0);

    if (!safeToken || (safeTotal <= safePageSize && safeOffset === 0)) {
        return null;
    }

    const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize));
    const currentPage = Math.min(totalPages, Math.floor(safeOffset / safePageSize) + 1);
    const row = [];

    if (safeOffset > 0) {
        const prevOffset = Math.max(0, safeOffset - safePageSize);
        row.push({
            text: '⬅️ Назад',
            callback_data: `rs:p:${safeToken}:${prevOffset}`
        });
    }

    row.push({
        text: `${currentPage} / ${totalPages}`,
        callback_data: 'rs:noop'
    });

    if (safeOffset + safeCount < safeTotal) {
        const nextOffset = safeOffset + safeCount;
        row.push({
            text: 'Вперёд ➡️',
            callback_data: `rs:p:${safeToken}:${nextOffset}`
        });
    }

    return { inline_keyboard: [row] };
}

function parseRServiceCallbackData(rawData) {
    const data = String(rawData || '').trim();
    if (data === 'rs:noop') return { type: 'noop' };

    const match = data.match(/^rs:p:([a-f0-9]{6,16}):(\d{1,5})$/i);
    if (!match) return null;

    const offset = Number(match[2]);
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000) return null;

    return {
        type: 'page',
        token: match[1].toLowerCase(),
        offset
    };
}

function createRServicePaginationStore({ ttlMs = 2 * 60 * 60 * 1000, maxEntries = 200 } = {}) {
    const entries = new Map();

    const cleanup = (now = Date.now()) => {
        for (const [key, value] of entries.entries()) {
            if (!value || (now - (value.updatedAt || 0)) > ttlMs) {
                entries.delete(key);
            }
        }
        while (entries.size > maxEntries) {
            let oldestKey = null;
            let oldestTime = Infinity;
            for (const [key, value] of entries.entries()) {
                const updatedAt = Number(value?.updatedAt || 0);
                if (updatedAt < oldestTime) {
                    oldestTime = updatedAt;
                    oldestKey = key;
                }
            }
            if (oldestKey == null) break;
            entries.delete(oldestKey);
        }
    };

    const save = ({ aiBotId, chatId, query, pageSize, total }) => {
        const now = Date.now();
        cleanup(now);
        const token = crypto.randomBytes(4).toString('hex');
        entries.set(token, {
            aiBotId: String(aiBotId),
            chatId: String(chatId),
            query,
            pageSize: Math.max(1, Number(pageSize) || 10),
            total: Math.max(0, Number(total) || 0),
            updatedAt: now
        });
        cleanup(now);
        return token;
    };

    const get = (token, { aiBotId, chatId }) => {
        const now = Date.now();
        cleanup(now);
        const safeToken = String(token || '').trim().toLowerCase();
        const entry = entries.get(safeToken);
        if (!entry) return null;
        if (entry.aiBotId !== String(aiBotId) || entry.chatId !== String(chatId)) {
            return null;
        }
        entry.updatedAt = now;
        return entry;
    };

    const updateTotal = (token, total) => {
        const safeToken = String(token || '').trim().toLowerCase();
        const entry = entries.get(safeToken);
        if (!entry) return;
        entry.total = Math.max(0, Number(total) || 0);
        entry.updatedAt = Date.now();
    };

    const clearByBotId = (aiBotId) => {
        const targetBotId = String(aiBotId);
        for (const [key, value] of entries.entries()) {
            if (value?.aiBotId === targetBotId) {
                entries.delete(key);
            }
        }
    };

    return {
        save,
        get,
        updateTotal,
        clearByBotId
    };
}

module.exports = {
    buildRServicePaginationKeyboard,
    parseRServiceCallbackData,
    createRServicePaginationStore
};
