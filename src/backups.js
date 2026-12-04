const RECAP_BACKUP_FORMAT = 'bangumi-recap-draft';
const RECAP_BACKUP_VERSION = 1;

function getDraftArtworkFields(draft) {
    const fields = Object.keys(draft.inputs)
        .filter(id => id.startsWith('data-img-'))
        .map(id => [draft.inputs, id]);
    for (const episode of draft.episodes) fields.push([episode, 'img']);
    return fields;
}

function getDraftArtworkReferences(draft) {
    return new Set(getDraftArtworkFields(draft).map(([object, key]) => object[key]).filter(isLocalArtwork));
}

function readArtworkBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function createRecapBackup(draft) {
    const artwork = {};
    for (const reference of getDraftArtworkReferences(draft)) {
        try {
            const blob = await readLocalArtwork(reference);
            if (!blob?.size) throw new Error('Missing artwork');
            artwork[reference] = { type: blob.type, base64: await readArtworkBase64(blob) };
        } catch {
            throw new Error('无法读取草稿中的本地图片。请重新添加或移除该图片后再试。');
        }
    }
    const backup = { format: RECAP_BACKUP_FORMAT, version: RECAP_BACKUP_VERSION, draft, artwork };
    return new Blob([JSON.stringify(backup)], { type: 'application/json' });
}

async function readRecapBackup(file) {
    let backup;
    try {
        backup = JSON.parse(await file.text());
    } catch {
        throw new Error('无法读取此文件。请选择年度小结导出的 JSON 草稿。');
    }
    if (backup?.format !== RECAP_BACKUP_FORMAT || backup.version !== RECAP_BACKUP_VERSION) {
        throw new Error('不支持此备份格式。请选择年度小结导出的 JSON 草稿。');
    }

    try {
        const draft = normalizeRecapDraft(backup.draft);
        const isString = value => typeof value === 'string';
        if (!draft || !Object.values(draft.inputs).every(isString) || !Array.isArray(backup.draft.episodes) ||
            (Object.hasOwn(backup.draft, 'name') && !isString(backup.draft.name)) ||
            !backup.draft.episodes.every(episode => [episode?.name, episode?.img, episode?.number].every(isString)) ||
            (backup.draft.collectionShortlist !== null &&
                (!draft.collectionShortlist || draft.collectionShortlist.entries.length !== backup.draft.collectionShortlist.entries.length)) ||
            (backup.draft.syncContext !== null && !draft.syncContext) ||
            (backup.draft.syncContext && Object.hasOwn(backup.draft.syncContext, 'allTimeRatingCounts') &&
                !draft.syncContext?.allTimeRatingCounts)) {
            throw new Error('Invalid draft');
        }

        const references = getDraftArtworkReferences(draft);
        if (!backup.artwork || typeof backup.artwork !== 'object' || Array.isArray(backup.artwork) ||
            Object.keys(backup.artwork).length !== references.size) {
            throw new Error('Invalid artwork manifest');
        }
        const artwork = new Map();
        for (const reference of references) {
            const image = backup.artwork[reference];
            if (!isString(image?.base64) || !isString(image.type) || (image.type && !image.type.startsWith('image/'))) {
                throw new Error('Invalid artwork');
            }
            const bytes = Uint8Array.from(atob(image.base64), character => character.charCodeAt(0));
            if (!bytes.length) throw new Error('Empty artwork');
            artwork.set(reference, new Blob([bytes], { type: image.type }));
        }
        return { draft, artwork };
    } catch {
        throw new Error('此草稿备份不完整或已损坏。请选择另一份备份。');
    }
}

async function restoreBackupArtwork(draft, artwork) {
    const references = await storeLocalArtworkBatch([...artwork.values()]);
    const replacements = new Map([...artwork.keys()].map((original, index) => [original, references[index]]));
    for (const [object, key] of getDraftArtworkFields(draft)) {
        if (replacements.has(object[key])) object[key] = replacements.get(object[key]);
    }
    return references;
}
