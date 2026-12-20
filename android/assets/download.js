// Claim a SHAPI object URL in the click handler: the app revokes it immediately after click().
(() => {
    if (window.shapiSave) return;
    let port, pending = false, blob, offset;
    const send = text => port.postMessage(text);
    const reset = () => { pending = false; blob = null; offset = 0; };
    const fail = () => { reset(); send('error'); };
    const save = async (url, name) => {
        if (!port || pending || new URL(url).origin !== location.origin) return;
        pending = true;
        try {
            const response = await fetch(url, {redirect: 'error', mode: 'same-origin'});
            if (!response.ok || Number(response.headers.get('content-length')) > 67108864) return fail();
            const reader = response.body.getReader();
            const parts = [];
            let size = 0;
            while (true) {
                const {done, value} = await reader.read();
                if (done) break;
                size += value.length;
                if (size > 67108864) {
                    await reader.cancel();
                    return fail();
                }
                parts.push(value);
            }
            blob = new Blob(parts);
            offset = 0;
            send('file:' + name.slice(0, 160));
        } catch { fail(); }
    };
    window.addEventListener('message', event => {
        if (event.data !== 'shapi:save' || !event.ports[0] || (event.source && event.source !== window)) return;
        port = event.ports[0];
        port.onmessage = ({data}) => {
            if (data !== 'next' || !blob) return reset();
            if (offset === blob.size) {
                reset();
                return send('done');
            }
            const reader = new FileReader();
            const piece = blob.slice(offset, offset + 49152);
            offset += piece.size;
            reader.onload = () => send('bytes:' + reader.result.split(',')[1]);
            reader.onerror = fail;
            reader.readAsDataURL(piece);
        };
    });
    window.shapiSave = save;
    window.addEventListener('click', e => {
        const a = e.target.closest?.('a[download]');
        if (!port || !a || a.protocol !== 'blob:' || new URL(a.href).origin !== location.origin) return;
        e.preventDefault();
        save(a.href, a.download || 'download');
    }, true);
})();
