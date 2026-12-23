// A file name's extension, in lower case with its dot, or ''.
export const extensionOf = (name) => (String(name || '').match(/\.[^./]+$/)?.[0] || '').toLowerCase();

// The name at the end of a path or address.
export function fileNameOf(address) {
    const path = String(address).replace(/[?#].*$/, '');
    const name = path.slice(path.lastIndexOf('/') + 1);
    try { return decodeURIComponent(name); } catch { return name; }
}

// XML's escapes undone.
export const unescape = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
