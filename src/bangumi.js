const BANGUMI_API = 'https://api.bgm.tv/v0';

async function fetchBangumiJson(path, errorMessage) {
    const response = await fetch(BANGUMI_API + path);
    if (!response.ok) {
        throw new Error(`${errorMessage}（HTTP ${response.status}）`);
    }
    return response.json();
}

async function fetchBangumiRecap(username, year, onPage) {
    const userPath = `/users/${encodeURIComponent(username)}`;
    const profile = await fetchBangumiJson(userPath, '无法获取用户资料');
    if (typeof profile?.nickname !== 'string') {
        throw new Error('用户资料不完整');
    }

    const pageSize = 50;
    const seen = new Set();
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
            if (!Number.isSafeInteger(item?.subject_id) || item.subject_id <= 0 ||
                typeof item.updated_at !== 'string' || !/^\d{4}-/.test(item.updated_at) ||
                Number.isNaN(Date.parse(item.updated_at))) {
                throw new Error('收藏条目缺少有效编号或更新时间');
            }
            if (seen.has(item.subject_id)) {
                throw new Error('收藏列表发生变化，请重新同步');
            }
            seen.add(item.subject_id);

            const updatedYear = item.updated_at.slice(0, 4);
            if (updatedYear <= year) totalUpToYear++;
            if (updatedYear === year) {
                finishedThisYear++;
                if (item.subject?.date?.slice(0, 4) === year) newShowsFinished++;
            }
        }
    } while (seen.size < total);

    return {
        nickname: profile.nickname || username,
        avatar: profile.avatar?.large || profile.avatar?.medium || '',
        finishedThisYear,
        newShowsFinished,
        totalUpToYear
    };
}
