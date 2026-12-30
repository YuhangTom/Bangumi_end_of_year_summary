const POSTER_ARTWORK_TIMEOUT_MS = 5000;
const POSTER_ARTWORK_PLACEHOLDER = '<span class="poster-placeholder" aria-hidden="true"></span>';
const TALL_POSTER_MAX_EDGE = 32767;
const TALL_POSTER_PIXEL_BUDGET = 32_000_000;
const POSTER_FORMATS = new Map([
    ['full', { layout: 'full', width: 900, scale: 3 }],
    ['4k', { layout: 'landscape', width: 1280, height: 720, scale: 3 }]
]);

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
            if (url && await waitForPosterArtwork(img, url, signal)) {
                // Scale small covers to their 2:3 slot without cropping or stretching the artwork.
                if (img.closest('.poster-rank')) {
                    const axis = img.naturalWidth * 3 >= img.naturalHeight * 2 ? 'width' : 'height';
                    img.style[axis] = '100%';
                }
                return true;
            }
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

function getPosterFilename(year, username, format = 'full') {
    const account = username.trim()
        .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
        .replace(/^[-_.]+|[-_.]+$/g, '');
    const shortAccount = Array.from(account).slice(0, 48).join('');
    const sizeSuffix = format === 'full' ? '' : `-${format}`;
    return `bangumi-recap-${year}${shortAccount ? `-${shortAccount}` : ''}${sizeSuffix}.png`;
}

function encodePosterPNG(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('无法生成 PNG 文件'));
        }, 'image/png');
    });
}

async function renderPosterPNG(stage, format, signal) {
    if (typeof html2canvas !== 'function') throw new Error('无法加载图片生成器');
    const { width, height: fixedHeight, scale: requestedScale } = format;
    const contentHeight = fixedHeight ?? stage.getBoundingClientRect().height;
    const height = Math.ceil(contentHeight);
    // Bound tall canvases before allocating them, then halve the pixel area on each retry.
    const firstScale = fixedHeight ? requestedScale : Math.min(
        requestedScale, TALL_POSTER_MAX_EDGE / Math.max(width, height),
        Math.sqrt(TALL_POSTER_PIXEL_BUDGET / (width * height))
    );
    const scales = fixedHeight ? [firstScale] : [firstScale, firstScale / Math.SQRT2, firstScale / 2, firstScale / (2 * Math.SQRT2)];
    let failure = new Error('图片尺寸超出此浏览器可处理的范围');

    for (const scale of scales) {
        if (signal.aborted) return null;
        const pixelWidth = Math.floor(width * scale);
        // The rounded CSS viewport can extend past the paper by a few device pixels.
        const pixelHeight = Math.floor(contentHeight * scale);
        if (!pixelWidth || !pixelHeight) break;

        const canvas = document.createElement('canvas');
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        try {
            await html2canvas(stage, {
                canvas,
                useCORS: true,
                imageTimeout: POSTER_ARTWORK_TIMEOUT_MS,
                scale,
                backgroundColor: null,
                width,
                height,
                windowWidth: width,
                windowHeight: fixedHeight ? undefined : height
            });
            if (signal.aborted) return null;
            const pixels = canvas.getContext('2d');
            // The poster background is opaque at both ends. A browser can otherwise encode a blank canvas.
            const bottom = Math.min(pixelHeight - 1, Math.floor((contentHeight - 2) * scale));
            if (!pixels?.getImageData(0, 0, 1, 1).data[3] || !pixels.getImageData(0, bottom, 1, 1).data[3]) {
                throw new Error('图片绘制不完整');
            }
            const png = await encodePosterPNG(canvas);
            if (signal.aborted) return null;
            return { png, width: pixelWidth, height: pixelHeight, reduced: scale < requestedScale };
        } catch (error) {
            failure = error;
        } finally {
            canvas.width = 1;
            canvas.height = 1;
        }
    }
    if (signal.aborted) return null;
    throw failure;
}

function getPosterRatingsHTML(counts) {
    if (!counts?.some(count => count > 0)) return '';
    const max = Math.max(...counts);
    return `
        <figure class="poster-ratings">
            <ol class="poster-rating-bars" aria-label="全部已看动画各星级的数量">
                ${counts.map((count, index) => `
                    <li>
                        <span>${count}</span>
                        <span class="poster-rating-track" aria-hidden="true">
                            <span style="height: ${100 * count / max}%"></span>
                        </span>
                        <span class="poster-rating-score">${index + 1}★</span>
                    </li>`).join('')}
            </ol>
        </figure>`;
}

function getTemplateHTML(data, layout = 'full') {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => entities[character]);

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

    const cardTitle = name => `<p class="poster-card-title title-text">${escapeHTML(name?.trim() || '—')}</p>`;

    const itemCard = (item, label) => `
        <div class="poster-card">
            ${cardLabel(label)}
            <div class="poster-artwork">${artwork(item.img)}</div>
            ${cardTitle(item.name)}
        </div>`;

    const characterPair = members => {
        const names = members.map(member => member.name?.trim());
        const pairName = names.some(Boolean) ? names.map(name => name || '—').join(' × ') : '';
        if (data.useJoint) return itemCard({ name: pairName, img: data.items['cp-joint']?.img }, 'CP');
        return `
        <div class="poster-card">
            ${cardLabel('CP')}
            <div class="poster-pair">
                ${members.map(member => `<div class="poster-artwork">${artwork(member.img)}</div>`).join('')}
            </div>
            ${cardTitle(pairName)}
        </div>`;
    };

    const episodeCard = episode => `
        <div class="poster-card poster-episode">
            <div class="poster-artwork">${artwork(episode.img)}</div>
            <div class="poster-episode-copy">
                ${cardTitle(episode.name)}
                ${episode.number ? `<p class="poster-label">Ep. ${escapeHTML(episode.number)}</p>` : ''}
            </div>
        </div>`;

    const pickCards = (ids, withLabel = true) => ids
        .map(id => data.items[id] ?? {})
        .map(item => itemCard(item, withLabel ? item.label : ''));

    const grid = (cards, maxColumns) => cards.length
        ? `<div class="poster-grid" style="--columns: ${Math.min(cards.length, maxColumns)}">
            ${cards.join('')}
        </div>`
        : '';

    const section = (title, body, style = '') => `
        <section class="poster-section${style ? ` ${style}` : ''}">
            <h2>${escapeHTML(title)}</h2>
            ${body}
        </section>`;

    const splitRanks = data.animeIds.includes('rank-air-1');
    const anime = data.animeIds.map(id => {
        const item = data.items[id] ?? {};
        const rank = Number(id.split('-').at(-1));
        const period = splitRanks ? (id === 'rank-air-1' ? '播出' : '完结') : '';
        return `
            <div class="poster-rank" data-rank="${rank}">
                <div class="poster-rank-art">
                    <div class="poster-rank-info">${period}<b>${rank}</b></div>
                    <div class="poster-artwork">${artwork(item.img)}</div>
                </div>
                ${cardTitle(item.name)}
            </div>`;
    }).join('');
    const ranks = `<div class="poster-ranks${splitRanks ? ' poster-ranks--split' : ''}">${anime}</div>`;
    const characters = pickCards(['char-female', 'char-male', 'char-other']);
    characters.push(characterPair([data.items['cp-1'] ?? {}, data.items['cp-2'] ?? {}]));
    const { people: showPeople = true, music: showMusic = true, episodes: showEpisodes = true } = data.sections ?? {};
    const people = showPeople ? pickCards(['staff-seiyuu-female', 'staff-seiyuu-male', 'music-artist']) : [];
    const musicRows = showMusic ? ['OP', 'ED', 'IN'].map(label => {
        const ids = [1, 2, 3].map(position => `music-${label.toLowerCase()}-${position}`);
        return `<div class="poster-music-row"><h3>${label}</h3>${grid(pickCards(ids, false), 3)}</div>`;
    }).join('') : '';
    const episodeCards = showEpisodes ? data.episodes
        .filter(episode => episode.name?.trim() || episode.img?.trim() || episode.number)
        .map(episodeCard) : [];
    const count = value => escapeHTML(value ?? '—');
    const annualBar = data.watched > 0 && Number.isSafeInteger(data.rewatched) ? `
        <div class="poster-split-track" aria-hidden="true">
            ${data.watching ? `<span class="poster-watching" style="flex: ${data.watching}"></span>` : ''}
            ${data.rewatched ? `<span class="poster-catch-up" style="flex: ${data.rewatched}"></span>` : ''}
        </div>` : '';
    const episodeColumns = layout === 'landscape' ? 4 : 5;
    const episodeGrid = `${grid(episodeCards, episodeColumns)}
        <div class="poster-card poster-episode-empty"${episodeCards.length ? ' hidden' : ''}>—</div>`;
    const animation = section('年度动画', ranks);
    const cast = section('年度角色', grid(characters, 4), 'poster-characters')
        + (showPeople ? section('年度声优 & 歌手', grid(people, 3)) : '');
    const extras = (showMusic ? section('年度音乐', musicRows) : '')
        + (showEpisodes ? section('年度单集', episodeGrid, 'poster-episode-section') : '');
    // Keep both landscape columns in use even without music and episodes.
    const splitAwards = layout === 'landscape' && !extras;

    return `
        <article class="poster poster--${layout}">
            <div class="poster-intro">
                <header class="poster-masthead">
                    <div class="poster-edition">
                        <p class="poster-brand" lang="en">Bangumi</p>
                        <h1 class="poster-year">${escapeHTML(data.year)}</h1>
                    </div>
                    ${data.avatar?.trim() || data.nickname?.trim() ? `<div class="poster-profile">
                        ${data.avatar?.trim() ? `<div class="poster-avatar">${artwork(data.avatar)}</div>` : ''}
                        ${data.nickname?.trim() ? `<p class="title-text">@${escapeHTML(data.nickname)}</p>` : ''}
                    </div>` : ''}
                </header>
                <div class="poster-stats">
                    <div class="poster-counts">
                        <div class="poster-annual">
                            <dl class="poster-count"><dt>看番</dt><dd>${count(data.watched)}</dd></dl>
                            <div class="poster-split">
                                ${annualBar}
                                <dl class="poster-split-counts">
                                    <div class="poster-watching"><dt>追番</dt><dd>${count(data.watching)}</dd></div>
                                    <div class="poster-catch-up"><dt>补番</dt><dd>${count(data.rewatched)}</dd></div>
                                </dl>
                            </div>
                        </div>
                        <dl class="poster-count poster-total"><dt>累计</dt><dd>${count(data.total)}</dd></dl>
                    </div>
                    ${getPosterRatingsHTML(data.allTimeRatingCounts)}
                </div>
            </div>
            <div class="poster-sections${splitAwards ? ' poster-sections--awards' : ''}">
                <div class="poster-lane poster-awards">${animation}${splitAwards ? '' : cast}</div>
                ${splitAwards ? `<div class="poster-lane poster-awards">${cast}</div>` : ''}
                ${extras ? `<div class="poster-lane">${extras}</div>` : ''}
            </div>
            <footer class="poster-footer"><span lang="en">Designed by Konico</span><span class="poster-omissions"></span></footer>
        </article>`;
}

function largestFittingCount(max, fits) {
    let low = 0;
    let high = max;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits(middle)) low = middle;
        else high = middle - 1;
    }
    return low;
}

function fitWidePoster(poster, height) {
    const episodeCards = [...poster.querySelectorAll('.poster-episode')];
    const omissions = poster.querySelector('.poster-omissions');
    const fits = () => poster.getBoundingClientRect().height <= height;
    let omitted = 0;

    // Keep the same episode layout while measuring how many entries fit.
    if (episodeCards.length && (episodeCards.length > 8 || !fits())) {
        poster.querySelector('.poster-episode-section').classList.add('poster-episodes--compact');
    }
    if (episodeCards.length && !fits()) {
        const grid = poster.querySelector('.poster-episode-section .poster-grid');
        const empty = poster.querySelector('.poster-episode-empty');
        const showEpisodes = count => {
            grid.hidden = count === 0;
            empty.hidden = count !== 0;
            episodeCards.forEach((card, index) => { card.hidden = index >= count; });
            omissions.textContent = `另有 ${episodeCards.length - count} 条单集`;
        };
        const visible = largestFittingCount(episodeCards.length - 1, count => {
            showEpisodes(count);
            return fits();
        });
        showEpisodes(visible);
        omitted = episodeCards.length - visible;
        episodeCards.slice(visible).forEach(card => card.remove());
    }
    if (!fits()) throw new Error('宽图无法容纳此草稿，请选择竖版长图。');

    let shortened = 0;
    poster.querySelectorAll('.title-text').forEach(title => {
        const titleFits = () => title.scrollHeight <= title.clientHeight + 1;
        if (titleFits()) return;
        const characters = Array.from(title.textContent);
        const shorten = count => { title.textContent = `${characters.slice(0, count).join('').trimEnd()}…`; };
        const visible = largestFittingCount(characters.length - 1, count => {
            shorten(count);
            return titleFits();
        });
        shorten(visible);
        shortened++;
    });
    return { omitted, shortened };
}
