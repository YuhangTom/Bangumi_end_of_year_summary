const POSTER_ARTWORK_TIMEOUT_MS = 5000;
const POSTER_ARTWORK_PLACEHOLDER = '<span class="poster-placeholder" aria-hidden="true"></span>';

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
        return `<img data-poster-src="${escapeHTML(source)}" alt="">`;
    };

    const cardLabel = label => label
        ? `<p class="poster-label">${escapeHTML(label)}</p>`
        : '';

    const itemCard = (item, label) => `
        <div class="poster-card">
            ${cardLabel(label)}
            ${item.img?.trim() ? `<div class="poster-artwork">${artwork(item.img)}</div>` : ''}
            ${item.name?.trim() ? `<p class="poster-card-title title-text">${escapeHTML(item.name)}</p>` : ''}
        </div>`;

    const characterPair = members => `
        <div class="poster-card">
            ${cardLabel('CP')}
            ${members.some(member => member.img?.trim()) ? `<div class="poster-pair">
                ${members.map(member => `<div class="poster-artwork">${artwork(member.img)}</div>`).join('')}
            </div>` : ''}
            <p class="poster-card-title title-text">${escapeHTML(members.map(member => member.name).filter(name => name?.trim()).join(' × ') || 'CP')}</p>
        </div>`;

    const episodeCard = episode => `
        <div class="poster-card poster-episode">
            ${episode.img?.trim() ? `<div class="poster-artwork">${artwork(episode.img)}</div>` : ''}
            ${episode.name?.trim() ? `<p class="poster-card-title title-text">${escapeHTML(episode.name)}</p>` : ''}
            ${episode.number ? `<p class="poster-label">Ep. ${escapeHTML(episode.number)}</p>` : ''}
        </div>`;

    const pickCards = (ids, withLabel = true) => ids
        .map(id => data.items[id])
        .filter(hasPick)
        .map(item => itemCard(item, withLabel ? item.label : ''));

    const grid = (cards, maxColumns) => cards.length
        ? `<div class="poster-grid" style="grid-template-columns: repeat(${Math.min(cards.length, maxColumns)}, minmax(0, 1fr));">
            ${cards.join('')}
        </div>`
        : '';

    const section = (title, body) => body && `
        <section class="poster-section">
            <h2>${escapeHTML(title)}</h2>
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
        return row && `<div class="poster-music-row"><h3>${label}</h3>${row}</div>`;
    }).join('');
    const episodes = data.episodes.filter(hasPick).map(episodeCard);
    const counts = [
        ['追番', data.watching], ['补番', data.rewatched], ['看番', data.watched], ['累计', data.total]
    ];

    return `
        <article class="poster">
            <header class="poster-masthead">
                <div class="poster-edition">
                    <p class="poster-brand" lang="en">Bangumi</p>
                    <p class="poster-year">${escapeHTML(data.year)}</p>
                    <h1>年度小结</h1>
                </div>
                ${data.avatar?.trim() || data.nickname?.trim() ? `<div class="poster-profile">
                    ${data.avatar?.trim() ? `<div class="poster-avatar">${artwork(data.avatar)}</div>` : ''}
                    ${data.nickname?.trim() ? `<p class="title-text">@${escapeHTML(data.nickname)}</p>` : ''}
                </div>` : ''}
            </header>

            <dl class="poster-counts">
                ${counts.map(([label, value]) => `
                    <div><dt>${label}</dt><dd>${escapeHTML(value)}</dd></div>
                `).join('')}
            </dl>

            ${section('年度动画', grid(anime, 4))}
            ${section('年度角色', grid(characters, 4))}
            ${section('年度声优 & 歌手', grid(people, 3))}
            ${section('年度音乐', music)}
            ${section('年度单集', grid(episodes, 5))}

            <footer class="poster-footer" lang="en">Designed by Konico</footer>
        </article>`;
}
