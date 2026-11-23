const RECAP_DRAFT_PREFIX = 'bgm_summary_draft_v10:';
const ACTIVE_RECAP_DRAFT_KEY = 'bgm_summary_active_draft_v10';
const LEGACY_RECAP_DRAFT_KEY = 'bgm_summary_state_v9';
const LEGACY_RECAP_DRAFT_ID = 'legacy';

function createRecapDraftId() {
    return `${Date.now()}-${crypto.getRandomValues(new Uint32Array(1))[0]}`;
}

function parseRecapDraft(raw) {
    try {
        const state = JSON.parse(raw);
        if (state?.inputs && typeof state.inputs === 'object' && !Array.isArray(state.inputs)) {
            const shortlist = state.collectionShortlist;
            const hasShortlist = typeof shortlist?.username === 'string' && typeof shortlist.year === 'string' &&
                Array.isArray(shortlist.entries);
            return {
                inputs: state.inputs,
                episodes: Array.isArray(state.episodes) ? state.episodes.filter(episode => episode && typeof episode === 'object') : [],
                collectionShortlist: hasShortlist ? {
                    username: shortlist.username,
                    year: shortlist.year,
                    entries: shortlist.entries.filter(entry =>
                        typeof entry?.name === 'string' && entry.name.trim() && typeof entry.img === 'string' &&
                        Number.isInteger(entry.rate) && entry.rate >= 0 && entry.rate <= 10)
                } : null
            };
        }
    } catch {
        // An unreadable draft should not prevent other drafts from opening.
    }
    return null;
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

    if (!drafts.has(LEGACY_RECAP_DRAFT_ID)) {
        const legacy = parseRecapDraft(storage.getItem(LEGACY_RECAP_DRAFT_KEY));
        if (legacy) drafts.set(LEGACY_RECAP_DRAFT_ID, legacy);
    }
    return drafts;
}

function readRecapDraft(storage, id) {
    const draft = parseRecapDraft(storage.getItem(RECAP_DRAFT_PREFIX + id));
    if (!draft && id === LEGACY_RECAP_DRAFT_ID) {
        return parseRecapDraft(storage.getItem(LEGACY_RECAP_DRAFT_KEY));
    }
    return draft;
}

function writeRecapDraft(storage, id, state) {
    storage.setItem(RECAP_DRAFT_PREFIX + id, JSON.stringify(state));
}
