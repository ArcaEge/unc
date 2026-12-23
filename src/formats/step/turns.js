// How long the page may be kept busy at a time, in milliseconds.
const TURN = 12;

// A function to be awaited between bodies, of which a big file has thousands:
// it gives the page a turn when it has had none for a while, and says whether
// it did.
export function turns() {
    let since = Date.now();
    return async () => {
        if (Date.now() - since < TURN) return false;
        await new Promise((resolve) => { setTimeout(resolve); });
        since = Date.now();
        return true;
    };
}
