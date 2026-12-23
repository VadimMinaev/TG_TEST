const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildRServicePaginationKeyboard,
    parseRServiceCallbackData,
    createRServicePaginationStore
} = require('./r-service-pagination');

test('buildRServicePaginationKeyboard returns null for single page', () => {
    const kb = buildRServicePaginationKeyboard({
        token: 'a1b2c3d4',
        offset: 0,
        pageSize: 10,
        itemCount: 8,
        total: 8
    });
    assert.equal(kb, null);
});

test('buildRServicePaginationKeyboard builds first page buttons', () => {
    const kb = buildRServicePaginationKeyboard({
        token: 'a1b2c3d4',
        offset: 0,
        pageSize: 10,
        itemCount: 10,
        total: 154
    });
    assert.deepEqual(kb, {
        inline_keyboard: [[
            { text: '1 / 16', callback_data: 'rs:noop' },
            { text: 'Вперёд ➡️', callback_data: 'rs:p:a1b2c3d4:10' }
        ]]
    });
    for (const btn of kb.inline_keyboard[0]) {
        assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64);
    }
});

test('buildRServicePaginationKeyboard builds middle page buttons', () => {
    const kb = buildRServicePaginationKeyboard({
        token: 'a1b2c3d4',
        offset: 10,
        pageSize: 10,
        itemCount: 10,
        total: 154
    });
    assert.deepEqual(kb, {
        inline_keyboard: [[
            { text: '⬅️ Назад', callback_data: 'rs:p:a1b2c3d4:0' },
            { text: '2 / 16', callback_data: 'rs:noop' },
            { text: 'Вперёд ➡️', callback_data: 'rs:p:a1b2c3d4:20' }
        ]]
    });
    for (const btn of kb.inline_keyboard[0]) {
        assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64);
    }
});

test('buildRServicePaginationKeyboard builds last page buttons without next', () => {
    const kb = buildRServicePaginationKeyboard({
        token: 'a1b2c3d4',
        offset: 150,
        pageSize: 10,
        itemCount: 4,
        total: 154
    });
    assert.deepEqual(kb, {
        inline_keyboard: [[
            { text: '⬅️ Назад', callback_data: 'rs:p:a1b2c3d4:140' },
            { text: '16 / 16', callback_data: 'rs:noop' }
        ]]
    });
    for (const btn of kb.inline_keyboard[0]) {
        assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64);
    }
});

test('parseRServiceCallbackData parses valid callbacks and rejects invalid ones', () => {
    assert.deepEqual(parseRServiceCallbackData('rs:noop'), { type: 'noop' });
    assert.deepEqual(parseRServiceCallbackData('rs:p:A1B2C3D4:20'), {
        type: 'page',
        token: 'a1b2c3d4',
        offset: 20
    });
    assert.equal(parseRServiceCallbackData('air:delete:1'), null);
    assert.equal(parseRServiceCallbackData('rs:p:a1b2c3d4:-10'), null);
    assert.equal(parseRServiceCallbackData('rs:p:a1b2c3d4:10001'), null);
    assert.equal(parseRServiceCallbackData('rs:p:nothex:10'), null);
    assert.equal(parseRServiceCallbackData(''), null);
});

test('createRServicePaginationStore scopes entries by bot/chat and cleans up', async () => {
    const store = createRServicePaginationStore({ ttlMs: 30, maxEntries: 5 });
    const token = store.save({
        aiBotId: 101,
        chatId: 555,
        query: { scope: 'assigned_to_me' },
        pageSize: 10,
        total: 154
    });

    assert.equal(store.get(token, { aiBotId: 101, chatId: 999 }), null);
    assert.equal(store.get(token, { aiBotId: 202, chatId: 555 }), null);

    const entry = store.get(token, { aiBotId: 101, chatId: 555 });
    assert.ok(entry);
    assert.equal(entry.total, 154);

    store.updateTotal(token, 160);
    assert.equal(store.get(token, { aiBotId: 101, chatId: 555 }).total, 160);

    store.clearByBotId(101);
    assert.equal(store.get(token, { aiBotId: 101, chatId: 555 }), null);

    const expiringToken = store.save({
        aiBotId: 101,
        chatId: 555,
        query: { scope: 'open' },
        pageSize: 10,
        total: 50
    });
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(store.get(expiringToken, { aiBotId: 101, chatId: 555 }), null);
});
