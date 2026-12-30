const BANGUMI_API = 'https://api.bgm.tv/v0';
const BANGUMI_SHORTLIST_LIMIT = 24;
const BANGUMI_SEARCH_LIMIT = 12;
const BANGUMI_SITE_HOSTS = new Set(['bgm.tv', 'bangumi.tv', 'chii.in', 'next.bgm.tv']);
const BANGUMI_ENTRY_TYPES = {
    subject: { endpoint: 'subjects', label: '作品' },
    character: { endpoint: 'characters', label: '角色' },
    person: { endpoint: 'persons', label: '人物' }
};

async function fetchBangumiJson(path, errorMessage, signal) {
    const response = await fetch(BANGUMI_API + path, { method: 'GET', credentials: 'omit', signal });
    if (!response.ok) {
        throw new Error(`${errorMessage}（HTTP ${response.status}）`);
    }
    return response.json();
}

function looksLikeEntryLink(reference) {
    const value = reference.trim();
    const host = value.split(/[/:?#]/, 1)[0].toLowerCase();
    return BANGUMI_SITE_HOSTS.has(host) ||
        /^(?:https?:|[a-z][a-z\d+.-]*:\/\/|\/\/)/i.test(value) ||
        /^[a-z\d]+(?:[.-][a-z\d]+)*\.[a-z]{2,}(?::\d+)?\//i.test(value);
}

function resolveBangumiEntryId(reference, type) {
    const value = reference.trim();
    const label = BANGUMI_ENTRY_TYPES[type].label;
    let digits = value;

    if (!/^\d+$/.test(value)) {
        if (!value) throw new Error(`请输入数字 ID，或粘贴 Bangumi ${label}链接。`);

        let url;
        try {
            const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value);
            url = new URL(hasScheme ? value : `https://${value.replace(/^\/\//, '')}`);
        } catch {
            throw new Error('请输入数字 ID 或有效的 Bangumi 链接。');
        }
        if (!['https:', 'http:'].includes(url.protocol) || !BANGUMI_SITE_HOSTS.has(url.hostname) ||
            url.port || url.username || url.password) {
            throw new Error('请输入数字 ID 或有效的 Bangumi 链接。');
        }

        const match = url.pathname.match(/^\/(subject|character|person)\/(\d+)(?:\/|$)/);
        if (!match) throw new Error(`此处需要 Bangumi ${label}页面的链接。`);
        if (match[1] !== type) {
            throw new Error(`此处需要${label}链接，当前链接指向${BANGUMI_ENTRY_TYPES[match[1]].label}。`);
        }
        digits = match[2];
    }

    const id = Number(digits);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Bangumi ID 必须是有效的正整数。');
    return id;
}

async function fetchBangumiEntry(reference, type, signal) {
    const id = resolveBangumiEntryId(reference, type);
    const { endpoint } = BANGUMI_ENTRY_TYPES[type];
    const entry = await fetchBangumiJson(`/${endpoint}/${id}`, '无法获取此 Bangumi 条目', signal);
    const choice = bangumiEntryChoice(entry, id, type);
    if (!choice) throw new Error('Bangumi 返回的条目信息不完整。');
    return choice;
}

function bangumiCover(images) {
    const image = images?.large || images?.medium || images?.common;
    return typeof image === 'string' ? image.replace(/^http:/i, 'https:') : '';
}

function bangumiEntryChoice(entry, id, type) {
    const localized = typeof entry?.name_cn === 'string' ? entry.name_cn.trim() : '';
    const name = (typeof entry?.name === 'string' ? entry.name.trim() : '') || localized;
    if (!name) return null;

    const year = type === 'subject' && typeof entry.date === 'string' && /^\d{4}-/.test(entry.date)
        ? entry.date.slice(0, 4)
        : '';
    const details = [localized !== name ? localized : '', year, `#${id}`].filter(Boolean).join(' · ');
    return { name, img: bangumiCover(entry.images), details };
}

async function searchBangumiEntries(reference, type, subjectType, signal) {
    const keyword = reference.trim();
    const endpoint = BANGUMI_ENTRY_TYPES[type]?.endpoint;
    if (!endpoint || (type === 'subject' && ![2, 3].includes(subjectType))) {
        throw new Error('不支持此条目类型的搜索。');
    }
    if (!keyword) return [];

    const body = { keyword };
    if (type === 'subject') body.filter = { type: [subjectType] };

    // Bangumi's public name search accepts a POST body and only reads catalog data.
    const response = await fetch(`${BANGUMI_API}/search/${endpoint}?limit=${BANGUMI_SEARCH_LIMIT}`, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal
    });
    if (!response.ok) throw new Error(`Bangumi 搜索失败（HTTP ${response.status}）。`);

    const payload = await response.json();
    if (payload?.total === 0 && payload.data == null) return [];
    if (!Array.isArray(payload?.data)) throw new Error('Bangumi 搜索结果无效。');

    const results = [];
    for (const entry of payload.data) {
        if (!Number.isSafeInteger(entry?.id) || entry.id <= 0 ||
            (type === 'subject' && entry.type !== subjectType)) continue;

        const choice = bangumiEntryChoice(entry, entry.id, type);
        if (choice) results.push(choice);
        if (results.length === BANGUMI_SEARCH_LIMIT) break;
    }
    return results;
}

async function fetchBangumiRecap(username, year, onPage) {
    const userPath = `/users/${encodeURIComponent(username)}`;
    const profile = await fetchBangumiJson(userPath, '无法获取用户资料');
    if (typeof profile?.nickname !== 'string') {
        throw new Error('用户资料不完整');
    }

    const pageSize = 50;
    const seen = new Set();
    const anime = [];
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const allTimeRatingCounts = Array(10).fill(0);
    let total;
    let finishedThisYear = 0;
    let newShowsFinished = 0;
    let totalUpToYear = 0;

    do {
        const offset = seen.size;
        onPage(offset);
        const page = await fetchBangumiJson(
            `${userPath}/collections?subject_type=2&type=2&limit=${pageSize}&offset=${offset}`,
            '无法获取看过的动画'
        );
        if (!Number.isSafeInteger(page?.total) || page.total < 0 || !Array.isArray(page.data)) {
            throw new Error('收藏数据不完整');
        }
        total ??= page.total;
        if (total !== page.total || page.offset !== offset ||
            offset + page.data.length > total || (offset < total && page.data.length === 0)) {
            throw new Error('收藏列表发生变化，请重新同步');
        }

        for (const item of page.data) {
            const updatedAt = typeof item?.updated_at === 'string' ? Date.parse(item.updated_at) : NaN;
            if (!Number.isSafeInteger(item?.subject_id) || item.subject_id <= 0 ||
                Number.isNaN(updatedAt) || !/^\d{4}-/.test(item.updated_at)) {
                throw new Error('收藏条目缺少有效编号或更新时间');
            }
            if (seen.has(item.subject_id)) {
                throw new Error('收藏列表发生变化，请重新同步');
            }
            seen.add(item.subject_id);

            const rate = Number.isInteger(item.rate) && item.rate >= 1 && item.rate <= 10 ? item.rate : 0;
            if (rate) allTimeRatingCounts[rate - 1]++;
            const updatedYear = item.updated_at.slice(0, 4);
            if (updatedYear <= year) totalUpToYear++;
            const subject = item.subject;
            const date = typeof subject?.date === 'string' ? subject.date : '';
            if (updatedYear === year) {
                finishedThisYear++;
                if (date.slice(0, 4) === year) newShowsFinished++;
            }

            // Recommendations follow the premiere, independent of collection edits.
            if (!date.startsWith(year + '-') || date > today || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
            const premiere = Date.parse(date);
            if (Number.isNaN(premiere) || !new Date(premiere).toISOString().startsWith(date)) continue;
            const name = [subject.name, subject.name_cn].find(value => typeof value === 'string' && value.trim());
            if (name) {
                anime.push({ id: item.subject_id, name: name.trim(), img: bangumiCover(subject.images), rate, premiere });
            }
        }
    } while (seen.size < total);

    return {
        nickname: profile.nickname || username,
        avatar: profile.avatar?.large || profile.avatar?.medium || '',
        finishedThisYear,
        newShowsFinished,
        totalUpToYear,
        allTimeRatingCounts,
        shortlist: anime
            .sort((left, right) => right.rate - left.rate || right.premiere - left.premiere || left.id - right.id)
            .slice(0, BANGUMI_SHORTLIST_LIMIT)
            .map(({ name, img, rate }) => ({ name, img, rate }))
    };
}
