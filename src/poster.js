const POSTER_ARTWORK_TIMEOUT_MS = 5000;
const POSTER_ARTWORK_PLACEHOLDER = '<span class="h-full w-full rounded-md bg-gray-700/40" aria-hidden="true"></span>';

function waitForPosterArtwork(img, url, signal) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
        const finish = loaded => {
            img.removeEventListener('load', load);
            img.removeEventListener('error', fail);
            signal.removeEventListener('abort', fail);
            resolve(loaded);
        };
        const load = () => finish(img.naturalWidth > 0);
        const fail = () => finish(false);
        img.addEventListener('load', load);
        img.addEventListener('error', fail);
        signal.addEventListener('abort', fail, { once: true });
        img.src = url;
        if (img.complete) load();
    });
}

async function preparePosterArtwork(stage, generationSignal, timeoutMs = POSTER_ARTWORK_TIMEOUT_MS) {
    const deadline = new AbortController();
    const signal = deadline.signal;
    const abort = () => deadline.abort();
    const timeout = setTimeout(abort, timeoutMs);
    generationSignal.addEventListener('abort', abort, { once: true });
    if (generationSignal.aborted) abort();

    const sources = new Map();
    const urls = new Set();
    const release = () => {
        urls.forEach(url => URL.revokeObjectURL(url));
        urls.clear();
    };

    async function loadSource(source) {
        if (signal.aborted) return null;
        try {
            let blob;
            if (isLocalArtwork(source)) {
                blob = await readLocalArtwork(source, signal);
            } else {
                const response = await fetch(source, { credentials: 'omit', signal });
                if (response.ok) blob = await response.blob();
            }
            if (!blob || signal.aborted) return null;
            const url = URL.createObjectURL(blob);
            urls.add(url);
            return url;
        } catch {
            return null;
        }
    }

    try {
        // Give html2canvas local URLs so cloning the poster cannot refetch remote covers.
        const loaded = await Promise.all(Array.from(stage.querySelectorAll('img[data-poster-src]'), async img => {
            const source = img.dataset.posterSrc;
            if (!sources.has(source)) sources.set(source, loadSource(source));
            const url = await sources.get(source);
            if (url && await waitForPosterArtwork(img, url, signal)) return true;
            if (!generationSignal.aborted) img.outerHTML = POSTER_ARTWORK_PLACEHOLDER;
            return false;
        }));
        return { fallbackCount: loaded.filter(success => !success).length, release };
    } catch (error) {
        release();
        throw error;
    } finally {
        clearTimeout(timeout);
        generationSignal.removeEventListener('abort', abort);
    }
}

function getPosterFilename(year, username) {
    const account = username.trim()
        .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
        .replace(/^[-_.]+|[-_.]+$/g, '');
    const shortAccount = Array.from(account).slice(0, 48).join('');
    return `bangumi-recap-${year}${shortAccount ? `-${shortAccount}` : ''}.png`;
}

function encodePosterPNG(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('无法生成 PNG 文件'));
        }, 'image/png');
    });
}

function getTemplateHTML(data) {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
    const hasPick = item => Boolean(item?.name?.trim() || item?.img?.trim());

    const artwork = url => {
        if (!url?.trim()) return POSTER_ARTWORK_PLACEHOLDER;
        const source = isLocalArtwork(url) || url.startsWith('data:') || url.startsWith('blob:') || url.includes('placehold')
            ? url
            : `https://images.weserv.nl/?url=${encodeURIComponent(url)}&output=webp&w=400`;
        return `<img data-poster-src="${escapeHTML(source)}" alt="" class="max-w-full max-h-full" style="width: auto; height: auto;">`;
    };

    const cardLabel = label => label
        ? `<div class="mb-1 text-xs font-bold text-gray-400 uppercase tracking-wider">${escapeHTML(label)}</div>`
        : '';

    const itemCard = (item, label) => `
        <div class="flex flex-col h-full">
            ${cardLabel(label)}
            <div class="flex flex-col items-center bg-gray-800 rounded-lg p-3 border border-gray-700 flex-1">
                <div class="w-full h-52 rounded-md overflow-hidden flex items-center justify-center mb-2">
                    ${artwork(item.img)}
                </div>
                ${item.name?.trim() ? `<div class="min-h-[2.5rem] flex items-center justify-center w-full">
                    <p class="text-sm font-bold text-center leading-tight text-gray-200 title-text w-full">${escapeHTML(item.name)}</p>
                </div>` : ''}
            </div>
        </div>`;

    const characterPair = members => `
        <div class="flex flex-col h-full">
            ${cardLabel('CP')}
            <div class="bg-gray-800 rounded-lg p-3 border border-gray-700 flex flex-col items-center justify-between flex-1">
                <div class="flex justify-center items-end h-52 w-full gap-1">
                    ${members.map(member => `<div class="min-w-0 flex-1 h-full rounded overflow-hidden flex items-center justify-center">
                        ${artwork(member.img)}
                    </div>`).join('')}
                </div>
                <div class="min-h-[2.5rem] flex items-center justify-center w-full">
                    <p class="text-sm font-bold text-center text-pink-400 w-full title-text">${escapeHTML(members.map(member => member.name).filter(name => name?.trim()).join(' x ') || 'CP')}</p>
                </div>
            </div>
        </div>`;

    const episodeCard = episode => `
        <div class="bg-gray-800 rounded-lg p-2 border border-gray-700 h-full flex flex-col">
            <div class="w-full h-28 rounded mb-2 flex items-center justify-center overflow-hidden">
                ${artwork(episode.img)}
            </div>
            <div class="text-center mt-auto">
                ${episode.name?.trim() ? `<div class="min-h-[2rem] flex items-center justify-center w-full">
                    <p class="text-xs font-bold text-gray-300 title-text w-full">${escapeHTML(episode.name)}</p>
                </div>` : ''}
                ${episode.number ? `<p class="text-xs text-indigo-400 font-mono mt-1">Ep.${escapeHTML(episode.number)}</p>` : ''}
            </div>
        </div>`;

    const pickCards = (ids, withLabel = true) => ids
        .map(id => data.items[id])
        .filter(hasPick)
        .map(item => itemCard(item, withLabel ? item.label : ''));

    const grid = (cards, maxColumns, gap = 'gap-4') => cards.length
        ? `<div class="grid ${gap}" style="grid-template-columns: repeat(${Math.min(cards.length, maxColumns)}, minmax(0, 1fr));">
            ${cards.join('')}
        </div>`
        : '';

    const section = (title, accent, body) => body && `
        <section class="mb-8">
            <div class="flex items-center mb-4">
                <div class="w-1.5 h-6 ${accent} mr-3 flex-shrink-0" style="margin-top: 5mm;"></div>
                <h2 class="text-xl font-bold uppercase tracking-wider">${escapeHTML(title)}</h2>
            </div>
            ${body}
        </section>`;

    const anime = pickCards(['rank-air-1', 'rank-end-1', 'rank-end-2', 'rank-end-3']);
    const characters = pickCards(['char-female', 'char-male', 'char-other']);
    const pair = [data.items['cp-1'], data.items['cp-2']].filter(hasPick);
    if (pair.length) characters.push(characterPair(pair));
    const people = pickCards(['staff-seiyuu-female', 'staff-seiyuu-male', 'music-artist']);
    const music = ['OP', 'ED', 'IN'].map(label => {
        const ids = [1, 2, 3].map(position => `music-${label.toLowerCase()}-${position}`);
        const row = grid(pickCards(ids, false), 3);
        return row && `<div>
            <h3 class="text-sm font-medium text-gray-400 mb-2">${label}</h3>
            ${row}
        </div>`;
    }).join('');
    const episodes = data.episodes.filter(hasPick).map(episodeCard);

    return `
        <div class="p-8 bg-gray-900 text-white font-sans w-[900px] mx-auto">
            <div class="flex items-center justify-between border-b-2 border-gray-700 pb-6 mb-8">
                <div class="flex items-center gap-5">
                    <div class="w-24 h-24 rounded-full border-4 border-indigo-600 bg-gray-800 overflow-hidden flex items-center justify-center">
                        ${artwork(data.avatar)}
                    </div>
                    <div>
                        <h1 class="text-5xl font-black tracking-tighter text-indigo-500">${escapeHTML(data.year)}</h1>
                        <div class="text-gray-400 font-medium tracking-widest uppercase text-sm mt-4">Animation Year In Review</div>
                        <div class="text-xl font-bold text-white">@${escapeHTML(data.nickname)}</div>
                    </div>
                </div>
                <div class="flex gap-6 text-right">
                    <div><div class="text-3xl font-bold text-white">${data.watching}</div><div class="text-xs text-gray-500 uppercase font-bold">追番</div></div>
                    <div><div class="text-3xl font-bold text-white">${data.rewatched}</div><div class="text-xs text-gray-500 uppercase font-bold">补番</div></div>
                    <div><div class="text-3xl font-bold text-white">${data.watched}</div><div class="text-xs text-gray-500 uppercase font-bold">年度</div></div>
                    <div><div class="text-3xl font-bold text-indigo-400">${data.total}</div><div class="text-xs text-gray-500 uppercase font-bold">累计</div></div>
                </div>
            </div>

            ${section('年度动画', 'bg-indigo-500', grid(anime, 4))}
            ${section('年度角色', 'bg-pink-500', grid(characters, 4))}
            ${section('年度声优 & 歌手', 'bg-yellow-500', grid(people, 3, 'gap-6'))}
            ${section('年度音乐', 'bg-green-500', music && `<div class="space-y-4">${music}</div>`)}
            ${section('年度单集', 'bg-blue-500', grid(episodes, 5))}

            <div class="mt-8 pt-4 border-t border-gray-800 text-center text-gray-600 text-xs uppercase tracking-widest">Designed by Konico · Bangumi end-of-year summary tool</div>
        </div>`;
}
