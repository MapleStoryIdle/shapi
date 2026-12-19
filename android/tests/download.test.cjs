const {test} = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const {Buffer} = require('node:buffer')

test('claims an object URL before revocation, then sends bounded chunks only after save confirmation', async () => {
    const listeners = {}
    const messages = []
    const origin = 'https://example.org'
    let revoked = false
    const window = {addEventListener: (name, fn) => { listeners[name] = fn }}
    const bytes = Buffer.alloc(99300, 123)
    const port = {postMessage: text => messages.push(text)}
    class FileReader {
        async readAsDataURL(blob) {
            this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
            this.onload()
        }
    }
    vm.runInNewContext(fs.readFileSync('assets/download.js','utf8'), {
        window, location: {origin}, URL, Blob, FileReader,
        fetch: async () => { assert.equal(revoked, false); return new Response(bytes) }
    })
    listeners.message({data:'shapi:save',ports:[port],source:null})
    const target = {closest: () => ({href:'blob:' + origin + '/id', protocol:'blob:',download:'result.csv'})}
    let intercepted = false
    listeners.click({target, preventDefault: () => { intercepted = true }})
    revoked = true
    assert.ok(intercepted)
    const tick = () => new Promise(resolve => setImmediate(resolve))
    await tick()
    assert.deepEqual(messages, ['file:result.csv'])
    const parts = []
    for (let i = 0; i < 4; i++) {
        port.onmessage({data:'next'})
        await tick()
        const chunk = messages.pop()
        if (i === 3) assert.equal(chunk, 'done')
        else {
            assert.ok(chunk.startsWith('bytes:') && chunk.length <= 65542)
            parts.push(Buffer.from(chunk.slice(6),'base64'))
        }
    }
    assert.deepEqual(Buffer.concat(parts), bytes)
    await window.shapiSave('https://other.example.org/secret','private')
    assert.deepEqual(messages, ['file:result.csv'])
})
