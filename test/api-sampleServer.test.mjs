import fs from 'fs'
import net from 'net'
import http from 'http'
import path from 'path'
import crypto from 'crypto'
import assert from 'assert'
import axios from 'axios'
import { fileURLToPath } from 'url'
import zlib from 'zlib'
import { startSampleServer, isolateExternal, ISOLATE_KEYS, SAMPLE, GZIP, CUT, GATE, SERVER_COOKIE } from './tools/sampleServer.mjs'


//本機樣本服務(規則帳本R1)之自身測試: 樣本逐位元同原檔、服務只綁127.0.0.1並記錄請求、isolateExternal令axios之對外請求即失敗
//不連外網: 所有請求皆指向127.0.0.1; 對外請求之探測以RFC 5737之TEST-NET-1(192.0.2.1,文件用位址,不可路由)為目標, 且於不通代理下於本機即被拒絕

let dirTest = path.dirname(fileURLToPath(import.meta.url))


//以node之http取回應(不經axios, 使服務之測試不依賴被測之下載函式)
function request(url, method = 'GET') {
    return new Promise((resolve, reject) => {
        let req = http.request(url, { method }, (res) => {
            let chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
        })
        req.on('error', reject)
        req.end()
    })
}


//以node之http取回應之原始樣貌(含傳輸中斷之情形): resolve為{ status, headers, body, complete, error }; complete為回應是否完整結束, error為回應中途之錯誤(無則null)
function rawGet(url, opt = {}) {
    return new Promise((resolve, reject) => {
        let req = http.get(url, opt, (res) => {
            let chunks = []
            let error = null
            res.on('data', (c) => chunks.push(c))
            res.on('error', (e) => {
                error = e
            })
            res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), complete: res.complete, error }))
        })
        req.on('error', reject)
    })
}


//canConnect, 該埠是否仍可連線
function canConnect(port) {
    return new Promise((resolve) => {
        let s = net.connect({ port, host: '127.0.0.1' })
        s.once('connect', () => {
            s.destroy()
            resolve(true)
        })
        s.once('error', () => {
            resolve(false)
        })
    })
}


describe('sampleServer', function() {

    it('fixture is byte-identical to the original sample', function() {

        //樣本即w-demores之res/video/aigen.mp4, 大小與sha256與jsDelivr上之檔相同(2026-11-25核對: 140769 bytes、3af7e794...b70b)
        let buf = fs.readFileSync(path.join(dirTest, 'fixtures', 'aigen.mp4'))
        assert.strict.deepEqual(buf.length, 140769)
        assert.strict.deepEqual(buf.length, SAMPLE.size)
        assert.strict.deepEqual(crypto.createHash('sha256').update(buf).digest('hex'), '3af7e7948cc66db55a9e42723e68d7854ba5ba37fb2c97a139f967efce69b70b')
        assert.strict.deepEqual(SAMPLE.sha256, '3af7e7948cc66db55a9e42723e68d7854ba5ba37fb2c97a139f967efce69b70b')

    })

    it('binds 127.0.0.1 only and serves the sample', async function() {
        let srv = await startSampleServer()
        try {

            //只綁127.0.0.1, 埠由作業系統配發(非0)
            assert.strict.deepEqual(srv.host, '127.0.0.1')
            assert.ok(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(srv.origin), `origin=${srv.origin}`)
            assert.strict.deepEqual(srv.urls.mp4, `${srv.origin}/video/aigen.mp4`)

            //GET: 200、長度標頭、內容逐位元同樣本
            let r = await request(srv.urls.mp4)
            assert.strict.deepEqual(r.status, 200)
            assert.strict.deepEqual(r.headers['content-length'], String(SAMPLE.size))
            assert.strict.deepEqual(r.headers['content-type'], 'video/mp4')
            assert.strict.deepEqual(crypto.createHash('sha256').update(r.body).digest('hex'), SAMPLE.sha256)

            //帶查詢字串仍視為同一路徑
            let r2 = await request(`${srv.urls.mp4}?x=1`)
            assert.strict.deepEqual(r2.status, 200)
            assert.strict.deepEqual(r2.body.length, SAMPLE.size)

            //HEAD: 200、有長度標頭、無本文
            let h = await request(srv.urls.mp4, 'HEAD')
            assert.strict.deepEqual(h.status, 200)
            assert.strict.deepEqual(h.headers['content-length'], String(SAMPLE.size))
            assert.strict.deepEqual(h.body.length, 0)

        }
        finally {
            await srv.close()
        }
    })

    it('answers unknown paths and methods with 404/405 and records every request', async function() {
        let srv = await startSampleServer()
        try {
            let a = await request(`${srv.origin}/npm/w-demores/res/video/aigen.mp4`) //未知路徑
            let b = await request(`${srv.origin}/video/aigen.mp4x`) //相近路徑不得誤中
            let c = await request(srv.urls.mp4, 'POST')
            let d = await request(srv.urls.mp4)
            assert.strict.deepEqual([a.status, b.status, c.status, d.status], [404, 404, 405, 200])
            assert.strict.deepEqual(srv.requests.map(v => `${v.method} ${v.url} ${v.status}`), [
                'GET /npm/w-demores/res/video/aigen.mp4 404',
                'GET /video/aigen.mp4x 404',
                'POST /video/aigen.mp4 405',
                'GET /video/aigen.mp4 200',
            ])
        }
        finally {
            await srv.close()
        }
    })

    it('serves the defect-reproduction routes (規則帳本R2): chunked without length, gzip, redirects, fixed status, sized bytes', async function() {
        let srv = await startSampleServer()
        try {

            //分塊傳輸: 無Content-Length, 內容逐位元同樣本
            let a = await rawGet(srv.urls.nolen)
            assert.strict.deepEqual([a.status, a.headers['content-length'], a.headers['transfer-encoding'], a.complete], [200, undefined, 'chunked', true])
            assert.strict.deepEqual(crypto.createHash('sha256').update(a.body).digest('hex'), SAMPLE.sha256)

            //gzip: Content-Encoding為gzip, Content-Length為壓縮後大小(遠小於解壓後), 解壓後為GZIP樣本
            let g = await rawGet(srv.urls.gzip)
            assert.strict.deepEqual([g.status, g.headers['content-encoding'], g.headers['content-length']], [200, 'gzip', String(g.body.length)])
            assert.ok(g.body.length < GZIP.size / 10, `gz=${g.body.length}`)
            let plain = zlib.gunzipSync(g.body)
            assert.strict.deepEqual(plain.length, GZIP.size)
            assert.strict.deepEqual(crypto.createHash('sha256').update(plain).digest('hex'), GZIP.sha256)

            //轉址: 302帶本文與Location; hop(n)逐次轉址, 末次轉至樣本; 超出範圍為404
            let r = await rawGet(srv.urls.redirect)
            assert.strict.deepEqual([r.status, r.headers['location'], r.body.toString()], [302, SAMPLE.path, 'moved'])
            let h2 = await rawGet(srv.urls.hop(2))
            let h1 = await rawGet(srv.urls.hop(1))
            let h0 = await rawGet(srv.urls.hop(0))
            let h51 = await rawGet(srv.urls.hop(51))
            assert.strict.deepEqual([h2.status, h2.headers['location']], [302, '/hop/1'])
            assert.strict.deepEqual([h1.status, h1.headers['location']], [302, SAMPLE.path])
            assert.strict.deepEqual([h0.status, h51.status], [404, 404])

            //固定狀態碼: 200~599, 本文為'status <碼>'; 範圍外為404
            let s299 = await rawGet(srv.urls.status(299))
            let s304 = await rawGet(srv.urls.status(304))
            let s199 = await rawGet(srv.urls.status(199))
            assert.strict.deepEqual([s299.status, s299.body.toString()], [299, 'status 299'])
            assert.strict.deepEqual([s304.status, s304.headers['location']], [304, undefined])
            assert.strict.deepEqual(s199.status, 404)

            //指定長度: n個'a'並宣告Content-Length; 超過上限為404
            let b3 = await rawGet(srv.urls.bytes(3))
            let b0 = await rawGet(srv.urls.bytes(0))
            let bBig = await rawGet(srv.urls.bytes(1024 * 1024 + 1))
            assert.strict.deepEqual([b3.headers['content-length'], b3.body.toString(), b0.headers['content-length'], b0.body.length, bBig.status], ['3', 'aaa', '0', 0, 404])

            //請求紀錄含請求標頭
            let withHeader = await rawGet(srv.urls.bytes(1), { headers: { 'X-Probe': 'v1' } })
            assert.strict.deepEqual(withHeader.status, 200)
            assert.strict.deepEqual(srv.requests[srv.requests.length - 1].headers['x-probe'], 'v1')

            //帶Set-Cookie之固定狀態碼: 本文為'cookie <碼>', Set-Cookie含SERVER_COOKIE; 範圍外為404
            let c = await rawGet(srv.urls.cookie(401))
            assert.strict.deepEqual([c.status, c.body.toString()], [401, 'cookie 401'])
            assert.strict.deepEqual(c.headers['set-cookie'], [`sid=${SERVER_COOKIE}; Path=/files; HttpOnly`])
            let cBad = await rawGet(srv.urls.cookie(199))
            assert.strict.deepEqual(cBad.status, 404)

        }
        finally {
            await srv.close()
        }
    })

    it('cut routes close the connection after CUT.pieces pieces (declared length or chunked)', async function() {
        let srv = await startSampleServer()
        try {
            for (let [url, withLength] of [[srv.urls.cut, true], [srv.urls.cutChunked, false]]) {
                let c = await rawGet(url)
                assert.strict.deepEqual(c.status, 200)
                assert.strict.deepEqual(c.headers['content-length'], withLength ? String(SAMPLE.size) : undefined)
                assert.strict.deepEqual(c.complete, false, `${url} should be incomplete`)
                assert.strict.deepEqual(c.body.length, CUT.pieces * SAMPLE.pieceSize)
                assert.ok(c.body.equals(fs.readFileSync(path.join(dirTest, 'fixtures', 'aigen.mp4')).subarray(0, c.body.length)), 'the received part should be the head of the sample')
            }
        }
        finally {
            await srv.close()
        }
    })

    it('gate route pauses after GATE.pieces pieces until released, and close() releases a pending gate', async function() {
        let srv = await startSampleServer()
        try {

            //放行後完整送出
            let gate = srv.armGate()
            let pm = rawGet(srv.urls.gate)
            await gate.reached
            gate.release()
            let g = await pm
            assert.strict.deepEqual([g.status, g.complete], [200, true])
            assert.strict.deepEqual(crypto.createHash('sha256').update(g.body).digest('hex'), SAMPLE.sha256)

            //放行並送完後, closed落定
            assert.strict.deepEqual(await gate.closed, undefined)

            //未放行時用戶端自行中斷連線: closed落定(回應之close事件), 而閘門仍未放行
            let gateAbort = srv.armGate()
            let reqAbort = http.get(srv.urls.gate, (res) => {
                res.on('error', () => {})
                res.resume()
            })
            reqAbort.on('error', () => {})
            await gateAbort.reached
            let state = await Promise.race([gateAbort.closed.then(() => 'closed'), new Promise((resolve) => setTimeout(() => resolve('open'), 300))])
            assert.strict.deepEqual(state, 'open', 'closed should not settle while the client is still connected')
            reqAbort.destroy()
            assert.strict.deepEqual(await gateAbort.closed, undefined)
            gateAbort.release()

            //未備妥閘門時不等待
            let g2 = await rawGet(srv.urls.gate)
            assert.strict.deepEqual(g2.complete, true)
            assert.strict.deepEqual(g2.body.length, SAMPLE.size)
            assert.ok(GATE.pieces * SAMPLE.pieceSize < SAMPLE.size)

            //備妥而未放行: 前段已送出、尚未結束; close()放行閘門並關閉連線(不懸置), 用戶端收到之回應不完整
            let gate3 = srv.armGate()
            let pm3 = rawGet(srv.urls.gate).catch((e) => e)
            await gate3.reached
            await srv.close()
            let c = await pm3
            assert.ok(c instanceof Error || c.complete === false, 'the paused response should end incomplete when the server closes')
        }
        finally {
            await srv.close()
        }
    })

    it('close releases the port', async function() {
        let srv = await startSampleServer()
        let port = Number(new URL(srv.origin).port)
        assert.strict.deepEqual(await canConnect(port), true)
        await srv.close()
        assert.strict.deepEqual(await canConnect(port), false)
    })

    it('two servers use different ports (no fixed port)', async function() {
        let s1 = await startSampleServer()
        let s2 = await startSampleServer()
        try {
            assert.notStrictEqual(s1.origin, s2.origin)
        }
        finally {
            await s1.close()
            await s2.close()
        }
    })

})


describe('isolateExternal', function() {

    //所有被isolateExternal改寫之環境變數(含大小寫)
    let keys = ISOLATE_KEYS

    //對外請求之探測: 回傳錯誤物件(請求成功則回傳null)
    async function probe(url) {
        try {
            await axios.get(url, { timeout: 10000 })
        }
        catch (e) {
            return e
        }
        return null
    }

    it('diverts external requests of axios (http and https) to a dead proxy and keeps loopback direct', async function() {
        let srv = await startSampleServer()
        let restore = isolateExternal()
        try {

            //對外(TEST-NET-1)請求, http與https(原下載網址為https)皆: 於本機即連線被拒(連的是不通代理127.0.0.1:9, 不是目標), 與網路是否暢通無關
            for (let url of ['http://192.0.2.1/video/aigen.mp4', 'https://192.0.2.1/video/aigen.mp4']) {
                let err = await probe(url)
                assert.ok(err !== null, `external request should fail: ${url}`)
                let cause = err.cause || err
                assert.ok(cause.code === 'ECONNREFUSED', `${url} code=${cause.code}`)
                assert.ok(cause.address === '127.0.0.1' && cause.port === 9, `${url} address=${cause.address} port=${cause.port}`)
            }

            //同環境下對本機服務之請求直連、成功
            let res = await axios.get(srv.urls.mp4, { responseType: 'arraybuffer', timeout: 10000 })
            assert.strict.deepEqual(res.status, 200)
            assert.strict.deepEqual(crypto.createHash('sha256').update(res.data).digest('hex'), SAMPLE.sha256)

        }
        finally {
            restore()
            await srv.close()
        }
    })

    it('restores the original environment (set values and unset values)', function() {

        //預設各變數:一半設定特定值, 一半不設
        let saved = {}
        for (let k of keys) {
            saved[k] = process.env[k]
        }
        for (let k of keys) {
            delete process.env[k]
        }
        process.env.HTTPS_PROXY = 'http://127.0.0.1:8080'
        process.env.no_proxy = 'corp.invalid'
        let before = {}
        for (let k of keys) {
            before[k] = process.env[k]
        }

        let restore = null
        try {
            restore = isolateExternal()

            //啟用中: 代理指向不通之127.0.0.1:9, NO_PROXY只含本機
            assert.strict.deepEqual(process.env.HTTP_PROXY, 'http://127.0.0.1:9')
            assert.strict.deepEqual(process.env.HTTPS_PROXY, 'http://127.0.0.1:9')
            assert.strict.deepEqual(process.env.NO_PROXY, '127.0.0.1,localhost')

            restore()
            restore = null

            //還原: 原有值回復、原無值者仍無值(不得留空字串)
            for (let k of keys) {
                assert.strict.deepEqual(process.env[k], before[k], `${k} not restored`)
            }
        }
        finally {
            if (restore) {
                restore()
            }
            for (let k of keys) {
                if (saved[k] === undefined) {
                    delete process.env[k]
                }
                else {
                    process.env[k] = saved[k]
                }
            }
        }
    })

})
