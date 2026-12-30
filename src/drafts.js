const RECAP_DRAFT_PREFIX = 'bgm_summary_draft_v10:';
const ACTIVE_RECAP_DRAFT_KEY = 'bgm_summary_active_draft_v10';
const LEGACY_RECAP_DRAFT_KEY = 'bgm_summary_state_v9';
const LEGACY_RECAP_DRAFT_ID = 'legacy';
const DELETED_RECAP_DRAFT = 'null';
const RECAP_DRAFT_LOCK = 'bangumi-recap-drafts';
const RECAP_COUNT_FIELD_IDS = ['watching-count', 'watched-count', 'total-watched'];

class RecapDraftConflictError extends Error {
    constructor() {
        super('草稿已在另一标签页更新，请选择要保留的版本。');
    }
}

async function withRecapDraftLock(operation) {
    if (navigator.locks) return navigator.locks.request(RECAP_DRAFT_LOCK, operation);
    return operation();
}

function createRecapDraftId() {
    return `${Date.now()}-${crypto.getRandomValues(new Uint32Array(1))[0]}`;
}

function readRecapSyncContext(state, shortlist) {
    if (Object.hasOwn(state, 'syncContext')) {
        const context = state.syncContext;
        if (typeof context?.username !== 'string' || typeof context.year !== 'string' ||
            typeof context.nickname !== 'string' || typeof context.avatar !== 'string' || !Array.isArray(context.countFields)) {
            return null;
        }
        const { username, year, nickname, avatar, countFields, allTimeRatingCounts } = context;
        const hasValidRatingCounts = Array.isArray(allTimeRatingCounts) && allTimeRatingCounts.length === 10 &&
            allTimeRatingCounts.every(count => Number.isSafeInteger(count) && count >= 0) &&
            Number.isSafeInteger(allTimeRatingCounts.reduce((total, count) => total + count, 0));
        return {
            username, year, nickname, avatar,
            countFields: RECAP_COUNT_FIELD_IDS.filter(id => countFields.includes(id)),
            ...(hasValidRatingCounts ? { allTimeRatingCounts } : {})
        };
    }

    const inputs = state.inputs;
    const nickname = String(inputs['user-nickname'] ?? '');
    const avatar = String(inputs['user-avatar-url'] ?? '');
    if (!shortlist && !nickname && !avatar) return null;

    // Older drafts only record the sync source in the shortlist, when present.
    return {
        username: shortlist?.username ?? String(inputs['bangumi-username'] ?? '').trim(),
        year: shortlist?.year ?? String(inputs.year ?? ''),
        nickname,
        avatar,
        countFields: RECAP_COUNT_FIELD_IDS.filter(id => String(inputs[id] ?? '') !== '')
    };
}

function normalizeRecapDraft(state) {
    if (!state?.inputs || typeof state.inputs !== 'object' || Array.isArray(state.inputs)) return null;
    const shortlist = state.collectionShortlist;
    const name = typeof state.name === 'string' ? state.name.trim() : '';
    const collectionShortlist = typeof shortlist?.username === 'string' && typeof shortlist.year === 'string' &&
        Array.isArray(shortlist.entries) ? {
            username: shortlist.username,
            year: shortlist.year,
            byPremiere: shortlist.byPremiere === true,
            entries: shortlist.entries.filter(entry =>
                typeof entry?.name === 'string' && entry.name.trim() && typeof entry.img === 'string' &&
                Number.isInteger(entry.rate) && entry.rate >= 0 && entry.rate <= 10)
        } : null;
    return {
        ...(name ? { name } : {}),
        inputs: state.inputs,
        episodes: Array.isArray(state.episodes) ? state.episodes.filter(episode => episode && typeof episode === 'object') : [],
        collectionShortlist,
        syncContext: readRecapSyncContext(state, collectionShortlist)
    };
}

function parseRecapDraft(raw) {
    try {
        return normalizeRecapDraft(JSON.parse(raw));
    } catch {
        // An unreadable draft should not prevent other drafts from opening.
        return null;
    }
}

function readRecapDrafts(storage) {
    const drafts = new Map();
    for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(RECAP_DRAFT_PREFIX)) {
            const state = parseRecapDraft(storage.getItem(key));
            if (state) drafts.set(key.slice(RECAP_DRAFT_PREFIX.length), state);
        }
    }

    if (!drafts.has(LEGACY_RECAP_DRAFT_ID) &&
        storage.getItem(RECAP_DRAFT_PREFIX + LEGACY_RECAP_DRAFT_ID) !== DELETED_RECAP_DRAFT) {
        const legacy = parseRecapDraft(storage.getItem(LEGACY_RECAP_DRAFT_KEY));
        if (legacy) drafts.set(LEGACY_RECAP_DRAFT_ID, legacy);
    }
    return drafts;
}

function readRecapDraftRecord(storage, id) {
    const version = storage.getItem(RECAP_DRAFT_PREFIX + id);
    let state = parseRecapDraft(version);
    if (!state && id === LEGACY_RECAP_DRAFT_ID && version !== DELETED_RECAP_DRAFT) {
        state = parseRecapDraft(storage.getItem(LEGACY_RECAP_DRAFT_KEY));
    }
    return { state, version };
}

function isRecapDraftDeleted(storage, id) {
    return storage.getItem(RECAP_DRAFT_PREFIX + id) === DELETED_RECAP_DRAFT;
}

function checkRecapDraftVersion(storage, id, expected) {
    const version = storage.getItem(RECAP_DRAFT_PREFIX + id);
    if (version === DELETED_RECAP_DRAFT) throw new DOMException('草稿已删除', 'NotFoundError');
    if (version !== expected) throw new RecapDraftConflictError();
}

function writeRecapDraft(storage, id, state, expected = null) {
    checkRecapDraftVersion(storage, id, expected);
    const version = JSON.stringify(state);
    storage.setItem(RECAP_DRAFT_PREFIX + id, version);
    return version;
}

function addRecapDraft(storage, id, state) {
    const version = writeRecapDraft(storage, id, state);
    try {
        storage.setItem(ACTIVE_RECAP_DRAFT_KEY, id);
    } catch (error) {
        storage.removeItem(RECAP_DRAFT_PREFIX + id);
        throw error;
    }
    return version;
}

function deleteRecapDraft(storage, id, expected) {
    checkRecapDraftVersion(storage, id, expected);
    // Keep a marker so a stale tab or the legacy migration cannot restore a deleted draft.
    storage.setItem(RECAP_DRAFT_PREFIX + id, DELETED_RECAP_DRAFT);
    if (id === LEGACY_RECAP_DRAFT_ID) storage.removeItem(LEGACY_RECAP_DRAFT_KEY);
}
