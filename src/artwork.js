const LOCAL_ARTWORK_PREFIX = 'recap-artwork:';
let artworkConnection;

function isLocalArtwork(reference) {
    return reference.startsWith(LOCAL_ARTWORK_PREFIX);
}

function openArtworkDatabase() {
    if (artworkConnection) return artworkConnection;

    const opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('bangumi-recap-artwork', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('images');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            database.onversionchange = () => {
                database.close();
                if (artworkConnection === opening) artworkConnection = null;
            };
            resolve(database);
        };
    });
    artworkConnection = opening;
    opening.catch(() => {
        if (artworkConnection === opening) artworkConnection = null;
    });
    return opening;
}

async function runArtworkTransaction(mode, operation) {
    const database = await openArtworkDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction('images', mode);
        let request;
        transaction.oncomplete = () => resolve(request?.result);
        transaction.onabort = () => reject(transaction.error ?? new Error('本地图片存储未完成'));
        try {
            request = operation(transaction.objectStore('images'));
        } catch (error) {
            reject(error);
            transaction.abort();
        }
    });
}

async function storeLocalArtworkBatch(blobs) {
    if (!blobs.length) return [];
    const references = blobs.map(() => LOCAL_ARTWORK_PREFIX + crypto.getRandomValues(new Uint32Array(4)).join('-'));
    await runArtworkTransaction('readwrite', store => {
        blobs.forEach((blob, index) => store.add(blob, references[index]));
    });
    return references;
}

async function storeLocalArtwork(blob) {
    const [reference] = await storeLocalArtworkBatch([blob]);
    return reference;
}

async function readLocalArtwork(reference, signal) {
    if (signal?.aborted) return undefined;
    const read = runArtworkTransaction('readonly', store => store.get(reference));
    if (!signal) return read;

    let stop;
    const interrupted = new Promise(resolve => {
        stop = () => resolve(undefined);
        signal.addEventListener('abort', stop, { once: true });
    });
    try {
        return await Promise.race([read, interrupted]);
    } finally {
        signal.removeEventListener('abort', stop);
    }
}

async function discardLocalArtworkBatch(references) {
    if (!references.length) return;
    await runArtworkTransaction('readwrite', store => {
        references.forEach(reference => store.delete(reference));
    });
}

function discardLocalArtwork(reference) {
    return discardLocalArtworkBatch([reference]);
}
