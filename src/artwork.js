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
        const request = operation(transaction.objectStore('images'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error ?? new Error('本地图片存储未完成'));
    });
}

async function storeLocalArtwork(blob) {
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const reference = LOCAL_ARTWORK_PREFIX + id;
    await runArtworkTransaction('readwrite', store => store.add(blob, reference));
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

function discardLocalArtwork(reference) {
    return runArtworkTransaction('readwrite', store => store.delete(reference));
}
