// Fetches a file, saying how much has come as it comes: progress({ stage:
// 'downloading', received, total }), total 0 where the server doesn't say.
export async function download(url, progress = () => {}, { signal, fetch = globalThis.fetch } = {}) {
    const response = await fetch(url, { credentials: 'same-origin', signal });
    if (!response.ok) throw new Error(`the file couldn't be fetched (${response.status})`);
    const total = Number(response.headers.get('Content-Length')) || 0;
    if (!response.body) return response.arrayBuffer();
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    // The size shows as soon as it is known, then how much has come.
    progress({ stage: 'downloading', received, total });
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        progress({ stage: 'downloading', received, total });
    }
    const bytes = new Uint8Array(received);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return bytes.buffer;
}

// How big a file is, without fetching it, or 0 where the server doesn't say.
export async function sizeOf(url, { fetch = globalThis.fetch } = {}) {
    try {
        const response = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
        return Number(response.headers.get('Content-Length')) || 0;
    } catch {
        return 0;
    }
}
