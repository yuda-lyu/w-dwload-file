import fs from 'fs'
import path from 'path'
import net from 'net'
import http from 'http'
import cp from 'child_process'
import crypto from 'crypto'
import assert from 'assert'
import util from 'util'
import { Readable } from 'stream'
import streams from 'stream/promises'
import { syncBuiltinESMExports } from 'module'
import { getEventListeners } from 'events'
import { mock } from 'node:test'
import axios from 'axios'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsChkFileTarget from 'wsemi/src/fsChkFileTarget.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import { fileURLToPath } from 'url'
import WDwloadFile from '../src/WDwloadFile.mjs'
import { startSampleServer, isolateExternal, SAMPLE, GZIP, CUT, SERVER_COOKIE } from './tools/sampleServer.mjs'
import { errText } from './tools/errText.mjs'


//下載缺陷之重現與修正驗證(規則帳本R2: M5、DF1~DF5與「下載其他缺陷」): 全部由本機服務供應, 不連外網
//各案對應之需求句見規則帳本R2〈需求項→測試〉; 修前紅/修後綠之結果記於帳本

//下載檔之落點(test/_tmp/<案名>/<案例>/, 由本檔之after刪除)
let fdTmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'api-WDwloadFile')

//子行程之工具: 呼叫後立即切換工作目錄
let fpLateChdir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'lateChdirChild.mjs')
let execFileAsync = util.promisify(cp.execFile)

//OLD, 既有檔之內容(下載失敗時須保持原樣)
let OLD = Buffer.from('OLD-CONTENT-must-survive-a-failed-download')


//sha256
function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex')
}


//dl, 預期成功之下載: 非預期之reject改丟摘要文字(axios之錯誤物件含循環結構, 會使mocha之json報告消失), 見tools/errText.mjs
async function dl(url, fp, opt) {
    try {
        return await WDwloadFile(url, fp, opt)
    }
    catch (err) {
        throw new Error(`WDwloadFile rejected: ${errText(err)}`)
    }
}


//assertOld, 斷言檔案內容仍為OLD(以位元組比較; 不用deepEqual: 失敗時比對大緩衝區之差異會耗盡記憶體)
function assertOld(fp, msg) {
    assert.ok(fs.readFileSync(fp).equals(OLD), msg || `${path.basename(fp)} should still hold the old content`)
}


//settle, 等Promise落定: { ok: true, value } 或 { ok: false, err }
async function settle(pm) {
    try {
        return { ok: true, value: await pm }
    }
    catch (err) {
        return { ok: false, err }
    }
}


//waitFor, 輪詢可觀察條件至成立(以事件之後之狀態為準, 設上限防懸置)
async function waitFor(cond, what, ms = 10000) {
    let t0 = Date.now()
    while (!cond()) {
        if (Date.now() - t0 > ms) {
            throw new Error(`timeout waiting for: ${what}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}


//atGate, 等伺服端送出前段並扣住回應(閘門); 下載若先落定(受測碼未發出請求或提早失敗)即失敗, 不懸置到測試逾時
async function atGate(gate, pm) {
    let early = await Promise.race([gate.reached.then(() => null), pm])
    assert.ok(early === null, `the download settled before the server held the response: ok=${early && early.ok}`)
}


//whilePending, 閘門扣住回應期間等可觀察條件成立; 下載先落定即失敗, 不等到waitFor之上限
async function whilePending(pm, cond, what) {
    let done = false
    pm.then(() => {
        done = true
    })
    await waitFor(() => done || cond(), what)
    assert.ok(!done, `the download settled while waiting for: ${what}`)
}


//listenPort與closeSrv, 案例自建之本機服務
let listenPort = (srv) => new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)))
let closeSrv = (srv) => new Promise((resolve) => {
    srv.close(resolve)
    srv.closeAllConnections()
})


describe('api-WDwloadFile', function() {

    let server = null
    let restore = null

    before(async function() {
        fs.rmSync(fdTmp, { recursive: true, force: true })

        //樣本由本機服務供應, 且axios之對外請求一律經不通之代理(規則帳本R1)
        restore = isolateExternal()
        server = await startSampleServer()
    })

    after(async function() {
        try {
            if (server) {
                await server.close()
            }
        }
        finally {
            if (restore) {
                restore()
            }
            fs.rmSync(fdTmp, { recursive: true, force: true })
        }
    })

    //每案開始前清空請求紀錄(就地清空, 與server.requests同一陣列)
    beforeEach(function() {
        server.requests.length = 0
    })

    //fdOf, 案例之落點資料夾(不預先建立)
    function fdOf(name) {
        let fd = path.join(fdTmp, name)
        fs.rmSync(fd, { recursive: true, force: true })
        return fd
    }

    //mkOld, 建立資料夾與既有檔(內容OLD), 回傳檔案路徑
    function mkOld(name) {
        let fd = fdOf(name)
        fs.mkdirSync(fd, { recursive: true })
        let fp = path.join(fd, 'abc.bin')
        fs.writeFileSync(fp, OLD)
        return fp
    }

    //run, 下載並收集進度回報
    async function run(url, fp, opt = {}) {
        let calls = []
        let funProg = (prog, nn, na) => {
            calls.push([prog, nn, na])
        }
        let r = await dl(url, fp, { funProg, ...opt })
        return { r, calls }
    }

    //只有fp之落點資料夾內之檔名清單(排序)
    function names(fp) {
        return fs.readdirSync(path.dirname(fp)).sort()
    }


    describe('progress with unknown total (M5-1, DF4)', function() {

        it('no content-length: progress never Infinity, total reported as 0, final reports the downloaded size', async function() {
            let url = server.urls.nolen
            let fp = path.join(fdOf('nolen'), 'abc.bin')
            let { r, calls } = await run(url, fp)

            //結果檔不變
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)

            //之前之回報(至少1次: throttle之leading在第1塊觸發)為處理中: 總量未知時prog為有限數0、na為0、nn為遞增之已下載量
            let pre = calls.slice(0, -1)
            assert.ok(pre.length >= 1, 'funProg should report progress before the final 100%')
            for (let k = 0; k < pre.length; k++) {
                assert.ok(Number.isFinite(pre[k][0]), `prog[${k}]=${pre[k][0]} should be finite`)
                assert.strict.deepEqual(pre[k][0], 0)
                assert.strict.deepEqual(pre[k][2], 0)
                assert.ok(pre[k][1] > 0 && pre[k][1] <= SAMPLE.size, `nn[${k}]=${pre[k][1]}`)
                if (k > 0) {
                    assert.ok(pre[k][1] >= pre[k - 1][1], `nn[${k}] should not decrease`)
                }
            }

            //完成後固定回報(100, 已下載量, 已下載量)
            assert.strict.deepEqual(calls[calls.length - 1], [100, SAMPLE.size, SAMPLE.size])
        })

        it('compressed (gzip) response: content-length is the compressed size, so progress must not exceed 100 and the total is unknown', async function() {
            let url = server.urls.gzip
            let fp = path.join(fdOf('gzip'), 'abc.bin')
            let { r, calls } = await run(url, fp)

            //結果檔為解壓後之內容(行為不變)
            assert.strict.deepEqual(r, 'ok')
            let buf = fs.readFileSync(fp)
            assert.strict.deepEqual(buf.length, GZIP.size)
            assert.strict.deepEqual(sha256(buf), GZIP.sha256)

            //壓縮後大小遠小於解壓後大小(本案前提, 否則無鑑別力)
            let res = await axios.get(url, { responseType: 'arraybuffer' })
            assert.ok(Number(res.headers['content-length']) < GZIP.size / 10, `content-length=${res.headers['content-length']}`)

            //進度: 處理中為未知總量(0, nn, 0), 任何時刻不超過100; 完成後(100, 解壓後大小, 解壓後大小)
            let pre = calls.slice(0, -1)
            assert.ok(pre.length >= 1, 'funProg should report progress before the final 100%')
            for (let k = 0; k < pre.length; k++) {
                assert.ok(pre[k][0] <= 99, `prog[${k}]=${pre[k][0]} should not exceed 99`)
                assert.strict.deepEqual(pre[k][0], 0)
                assert.strict.deepEqual(pre[k][2], 0)
            }
            assert.strict.deepEqual(calls[calls.length - 1], [100, GZIP.size, GZIP.size])
        })

        it('a content-length of 1 byte is a valid total, and an empty body (content-length 0) downloads as an empty file', async function() {

            //1位元組: 總量有效(1), 處理中之進度為1/1*99
            let url = server.urls.bytes(1)
            let fp = path.join(fdOf('bytes1'), 'abc.bin')
            let a = await run(url, fp)
            assert.strict.deepEqual(a.r, 'ok')
            assert.strict.deepEqual(fs.readFileSync(fp), Buffer.from('a'))
            assert.strict.deepEqual(a.calls, [[99, 1, 1], [100, 1, 1]])

            //0位元組: 空檔, 回報(100, 0, 0)
            let url0 = server.urls.bytes(0)
            let fp0 = path.join(fdOf('bytes0'), 'abc.bin')
            let b = await run(url0, fp0)
            assert.strict.deepEqual(b.r, 'ok')
            assert.strict.deepEqual(fs.readFileSync(fp0).length, 0)
            assert.strict.deepEqual(b.calls[b.calls.length - 1], [100, 0, 0])
            assert.ok(b.calls.every((v) => Number.isFinite(v[0])), 'prog should be finite')
        })

        it('only a content-length of decimal digits, above 0 and a safe integer, is the total; any other (signed, fractional, exponent, hex, with spaces, several values, too large, 0) is an unknown total (na 0)', async function() {

            //FakeIncoming, 不經網路之回應本體(http.IncomingMessage之子類, 內容於建構時備妥); axios.get以替身回傳之, 不發出請求
            class FakeIncoming extends http.IncomingMessage {
                constructor(body) {
                    super(new net.Socket())
                    this.push(body)
                    this.push(null)
                }

                _read() {}
            }
            let body = Buffer.from('abcd')
            let cl = ''
            let get = axios.get
            axios.get = async function() {
                return { status: 200, headers: { 'content-length': cl }, data: new FakeIncoming(body) }
            }
            let bad = ['-5', '-0.5', '3.5', '4.0', '1e2', '+4', ' 4 ', '4 ', '4, 4', '4,4', '0x4', 'abc', '4a', '', '0', '00', '9007199254740992']
            let got = []
            try {
                for (let v of [...bad, '4']) {
                    cl = v
                    let fp = path.join(fdOf('clFake'), 'abc.bin')
                    let { r, calls } = await run(server.urls.bytes(1), fp)
                    assert.strict.deepEqual(r, 'ok', `content-length=${JSON.stringify(v)}`)
                    assert.strict.deepEqual(fs.readFileSync(fp), body, `content-length=${JSON.stringify(v)}`)
                    got.push([v, calls])
                }
            }
            finally {
                axios.get = get
            }

            //無效或0: 總量未知, 處理中為(0, 已下載量, 0)(na不為負數或小數, prog不超過99), 完成後(100, 4, 4); 有效之'4': 總量為4, 處理中為(99, 4, 4)
            assert.strict.deepEqual(got, [
                ...bad.map((v) => [v, [[0, 4, 0], [100, 4, 4]]]),
                ['4', [[99, 4, 4], [100, 4, 4]]],
            ])
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
        })

        it('with content-length: progress is nn/total*99, then (100, total, total) (unchanged)', async function() {
            let url = server.urls.mp4
            let fp = path.join(fdOf('known'), 'abc.bin')
            let { r, calls } = await run(url, fp)
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            let pre = calls.slice(0, -1)
            assert.ok(pre.length >= 1)
            for (let k = 0; k < pre.length; k++) {
                assert.strict.deepEqual(pre[k][2], SAMPLE.size)
                assert.ok(Math.abs(pre[k][0] - pre[k][1] / SAMPLE.size * 99) < 1e-9, `prog[${k}]=${pre[k][0]}`)
            }
            assert.strict.deepEqual(calls[calls.length - 1], [100, SAMPLE.size, SAMPLE.size])
        })

    })


    describe('an interrupted or failed download does not touch the existing file (M5-2, DF5)', function() {

        it('connection cut before the declared content-length: rejects, existing file intact, no temp file left', async function() {
            let url = server.urls.cut
            let fp = mkOld('cut')
            let r = await settle(WDwloadFile(url, fp))
            assert.strict.deepEqual(r.ok, false)
            assert.ok(r.err instanceof Error, 'the original error object is rejected')
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('connection cut in chunked transfer: rejects, existing file intact, no temp file left', async function() {
            let url = server.urls.cutChunked
            let fp = mkOld('cutChunked')
            let r = await settle(WDwloadFile(url, fp))
            assert.strict.deepEqual(r.ok, false)
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('connection cut without an existing file: no partial file is left behind', async function() {
            let url = server.urls.cut
            let fp = path.join(fdOf('cutNew'), 'abc.bin')
            let r = await settle(WDwloadFile(url, fp))
            assert.strict.deepEqual(r.ok, false)
            assert.strict.deepEqual(names(fp), [])
        })

        it('the existing file stays intact during the transfer and is replaced only when complete (temp file in the same folder)', async function() {
            let url = server.urls.gate
            let fp = mkOld('gate')
            let gate = server.armGate()
            let pm = null
            try {
                pm = settle(WDwloadFile(url, fp))
                await atGate(gate, pm)

                //伺服端已送出前段並暫停: 等用戶端已寫出資料(暫存檔有內容, 或修前版之fp被改寫)
                let others = () => names(fp).filter(v => v !== 'abc.bin')
                let size = (f) => fs.statSync(path.join(path.dirname(fp), f)).size
                await whilePending(pm, () => others().some(v => size(v) > 0) || !fs.readFileSync(fp).equals(OLD), 'the client wrote the first pieces')

                //既有檔原樣; 暫存檔為fp之資料夾內之一個'.tmp'檔(名稱格式不釘, 唯一性另見temporary file各案)
                assertOld(fp, 'fp must not change before the download completes')
                let o = others()
                assert.strict.deepEqual(o.length, 1)
                assert.ok(o[0].endsWith('.tmp'), `temp name=${o[0]}`)
            }
            finally {
                gate.release()
            }

            //放行後完成: fp為新內容, 暫存檔已改名
            let r = await pm
            assert.strict.deepEqual(r, { ok: true, value: 'ok' })
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('a successful download replaces the existing file and leaves no temp file', async function() {
            let url = server.urls.mp4
            let fp = mkOld('replace')
            let r = await dl(url, fp)
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('a successful download replaces the file (not in place): a hard link to the old file keeps the old content', async function() {
            let url = server.urls.mp4
            let fp = mkOld('hardLink')
            let hard = path.join(path.dirname(fp), 'hard.bin')
            let linked = true
            try {
                fs.linkSync(fp, hard)
            }
            catch (err) {
                linked = false //無法建立硬連結之檔案系統
            }
            if (!linked) {
                this.skip()
            }
            let r = await dl(url, fp)
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.ok(fs.readFileSync(hard).equals(OLD), 'the hard link should keep the old content') //不用deepEqual: 失敗時比對大緩衝區之差異會耗盡記憶體
            assert.strict.deepEqual(names(fp), ['abc.bin', 'hard.bin'])
        })

        it('fp that is a symbolic link is not written through: rejects with a fixed message after the transfer, link and target untouched', async function() {
            let url = server.urls.mp4
            let fd = fdOf('symlink')
            fs.mkdirSync(fd, { recursive: true })
            let target = path.join(fd, 'real.bin')
            let fp = path.join(fd, 'abc.bin')
            fs.writeFileSync(target, OLD)
            let linked = true
            try {
                fs.symlinkSync(target, fp, 'file')
            }
            catch (err) {
                linked = false //無權限建立符號連結(如未開啟開發人員模式之Windows)
            }
            if (!linked) {
                this.skip()
            }
            let r = await settle(WDwloadFile(url, fp))
            assert.strict.deepEqual(r, { ok: false, err: 'failed to save the file to fp' })
            assert.ok(fs.lstatSync(fp).isSymbolicLink(), 'the link should be kept')
            assertOld(target)
            assert.strict.deepEqual(names(fp), ['abc.bin', 'real.bin'])
        })

        it('timeout during the transfer rejects, existing file intact, no temp file left', async function() {
            let url = server.urls.gate
            let fp = mkOld('stall')
            let gate = server.armGate()
            try {
                let pm = settle(WDwloadFile(url, fp, { timeout: 300 }))
                await Promise.race([gate.reached, pm]) //極慢之環境下逾時可能先於伺服端到達閘門, 不因此懸置
                let r = await pm
                assert.strict.deepEqual(r.ok, false)
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])
            }
            finally {
                gate.release()
            }
        })

        it('fp turned into a folder during the transfer: rejects with a fixed message, the folder is kept, temp file removed', async function() {
            let url = server.urls.gate
            let fp = mkOld('saveFail')
            let gate = server.armGate()
            let pm = null
            try {
                pm = settle(WDwloadFile(url, fp))
                await atGate(gate, pm)

                //傳輸中, 他方把fp換成資料夾(真實檔案操作)
                fs.rmSync(fp)
                fs.mkdirSync(fp)
            }
            finally {
                gate.release()
            }
            let r = await pm
            assert.strict.deepEqual(r, { ok: false, err: 'failed to save the file to fp' })
            assert.ok(fs.statSync(fp).isDirectory(), 'fp should still be a folder')
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('the temporary file cannot be created: rejects with a fixed message, existing file intact', async function() {
            let url = server.urls.mp4
            let fp = mkOld('tmpFail')

            //注入失敗: 暫存檔(以'.tmp'結尾)開檔時拋錯(其餘照舊)
            let openSync = fs.openSync
            let hit = 0
            fs.openSync = function(p, ...args) {
                if (typeof p === 'string' && p.endsWith('.tmp')) {
                    hit++
                    throw new Error('injected open failure')
                }
                return openSync.call(fs, p, ...args)
            }
            let r = null
            try {
                r = await settle(WDwloadFile(url, fp))
            }
            finally {
                fs.openSync = openSync
            }
            assert.strict.deepEqual(hit, 1)
            assert.strict.deepEqual(r, { ok: false, err: 'failed to create the temporary file' })
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        //axios設有maxContentLength時, 未壓縮之回應本體外另包一層串流, 只銷毀該層不會結束連線
        for (let maxContentLength of [-1, 1000000000]) {
            it(`the temporary file cannot be created while the server still holds the response: the connection is released by the client (axios maxContentLength ${maxContentLength})`, async function() {
                let url = server.urls.gate
                let fp = mkOld('tmpFailClose')
                let gate = server.armGate()
                let mcl = axios.defaults.maxContentLength
                axios.defaults.maxContentLength = maxContentLength

                //注入失敗: 暫存檔開檔時拋錯
                let openSync = fs.openSync
                fs.openSync = function(p, ...args) {
                    if (typeof p === 'string' && p.endsWith('.tmp')) {
                        throw new Error('injected open failure')
                    }
                    return openSync.call(fs, p, ...args)
                }
                let pm = null
                let r = null
                let released = null
                try {
                    pm = settle(WDwloadFile(url, fp))
                    await Promise.race([gate.reached, pm]) //本案預期下載會在扣住回應期間失敗, 兩者先到者皆可

                    //下載於伺服端仍在等放行(閘門未放行)時即失敗(不等3秒內之放行); 未失敗則判為'pending'
                    r = await Promise.race([pm, new Promise((resolve) => setTimeout(() => resolve('pending'), 3000))])

                    //此時連線須已由用戶端關閉(回應之close事件); 未關閉則2秒後視為否
                    released = await Promise.race([
                        gate.closed.then(() => true),
                        new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
                    ])
                }
                finally {
                    fs.openSync = openSync
                    axios.defaults.maxContentLength = mcl
                    gate.release()
                }
                await pm
                assert.strict.deepEqual(r, { ok: false, err: 'failed to create the temporary file' })
                assert.strict.deepEqual(released, true, 'the client should close the connection when it gives up')
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])
            })
        }

    })


    describe('funProg never affects the download (規則帳本R4)', function() {

        //MSG與SAFE, funProg失敗時之固定訊息與其摘要(不含拋出值)
        let MSG = '[w-dwload-file WDwloadFile] opt.funProg threw or rejected: the download is not affected, and only the first failure is reported'
        let SAFE = { fn: 'w-dwload-file WDwloadFile', reason: 'failed', key: 'funProg' }

        //collectUnhandled, 執行fun期間收集未處理之拒絕(mocha不因此判敗)
        async function collectUnhandled(fun) {
            let unhandled = []
            let collect = (reason) => unhandled.push(reason)
            process.on('unhandledRejection', collect)
            try {
                await fun()

                //讓出事件迴圈, 使未處理之拒絕得以回報
                await new Promise((resolve) => setImmediate(resolve))
                await new Promise((resolve) => setImmediate(resolve))
            }
            finally {
                process.off('unhandledRejection', collect)
            }
            return unhandled
        }

        //THROWN, 拋出或拒絕之值: 錯誤物件, 以及null、undefined等假值
        let THROWN = [['an Error', new Error('progress failed')], ['a string', 'progress failed'], ['null', null], ['undefined', undefined], ['an empty string', ''], ['0', 0], ['false', false]]

        for (let [how, mk] of [['throws', (v) => () => {
            throw v
        }], ['returns a promise rejected with', (v) => () => Promise.reject(v)]]) {
            it(`a funProg that ${how} an Error, a string, null, undefined, "", 0 or false: resolves "ok", the existing file is replaced by the complete one, later reports are still made, and the failure is reported once`, async function() {
                for (let [name, v] of THROWN) {
                    let url = server.urls.mp4
                    let fp = mkOld('funProgFail')
                    let calls = []
                    let logs = []
                    let r = null
                    let fail = mk(v)
                    let unhandled = await collectUnhandled(async () => {
                        r = await settle(WDwloadFile(url, fp, {
                            funProg: (...args) => {
                                calls.push(args)
                                return fail()
                            },
                            funLog: (...args) => logs.push(args),
                        }))
                    })
                    assert.strict.deepEqual(r, { ok: true, value: 'ok' }, name)
                    assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256, name)
                    assert.strict.deepEqual(names(fp), ['abc.bin'], name)

                    //第1塊之回報失敗後, 完成時之回報仍照常
                    assert.ok(calls.length >= 2, `${name}: ${calls.length} call(s)`)
                    assert.strict.deepEqual(calls[calls.length - 1], [100, SAMPLE.size, SAMPLE.size], name)

                    //每次下載只印一次: 固定訊息、摘要、原錯誤值
                    assert.strict.deepEqual(logs.length, 1, name)
                    assert.strict.deepEqual(logs[0].slice(0, 2), [MSG, SAFE], name)
                    assert.strict.deepEqual(logs[0][2] instanceof Error ? logs[0][2].message : logs[0][2], v instanceof Error ? v.message : v, name)
                    assert.strict.deepEqual(unhandled, [], name)
                }
            })
        }

        it('a funProg that throws only at the final report: resolves "ok" and the file is complete', async function() {
            let fp = mkOld('funProgFinal')
            let logs = []
            let funProg = (prog) => {
                if (prog === 100) {
                    throw new Error('final failed')
                }
            }
            let r = await settle(WDwloadFile(server.urls.mp4, fp, { funProg, funLog: (...args) => logs.push(args) }))
            assert.strict.deepEqual(r, { ok: true, value: 'ok' })
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(logs.map((v) => [v[0], v[2].message]), [[MSG, 'final failed']])
        })

        it('a funProg that throws in a report delayed by the throttle (called from a timer): no uncaught exception, resolves "ok"', async function() {
            let calls = []
            let srv = http.createServer(async (req, res) => {
                res.writeHead(200, { 'Content-Length': 6 })
                res.write('ab')
                await waitFor(() => calls.length >= 1, 'the first report')
                res.write('cd') //節流期間內之第2塊: 其回報排入尾端計時器
                await waitFor(() => calls.length >= 2, 'the delayed report')
                res.end('ef')
            })
            let port = await listenPort(srv)
            let logs = []
            try {
                let fp = path.join(fdOf('funProgTimer'), 'abc.bin')
                let funProg = (...args) => {
                    calls.push(args)
                    throw new Error('progress failed')
                }
                let r = await settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin`, fp, { funProg, funLog: (...args) => logs.push(args) }))
                assert.strict.deepEqual(r, { ok: true, value: 'ok' })
                assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'abcdef')
            }
            finally {
                await closeSrv(srv)
            }
            assert.strict.deepEqual([calls[0], calls[1], calls[calls.length - 1]], [[33, 2, 6], [66, 4, 6], [100, 6, 6]])
            assert.strict.deepEqual(logs.length, 1)
        })

        it('without funLog the failure goes to console.warn once, as the fixed message and the masked error; opt.debug is not needed', async function() {
            let warn = console.warn
            let outs = []
            console.warn = (...args) => outs.push(args)
            try {
                let opt = {
                    headers: { Authorization: 'Bearer WARN-a1b2c3d4' },
                    funProg: () => {
                        throw new Error('failed with WARN-a1b2c3d4')
                    },
                }
                assert.strict.deepEqual(await dl(server.urls.mp4, path.join(fdOf('funProgWarn'), 'abc.bin'), opt), 'ok')
            }
            finally {
                console.warn = warn
            }
            assert.strict.deepEqual(outs.length, 1)
            assert.strict.deepEqual([outs[0].length, outs[0][0], outs[0][1].message], [2, MSG, 'failed with ***'])
            assert.ok(!util.inspect(outs[0], { depth: Infinity, showHidden: true }).includes('WARN-a1b2c3d4'))
        })

        it('a funLog that itself throws or rejects does not affect the download either', async function() {
            for (let funLog of [() => {
                throw new Error('log failed')
            }, async () => {
                throw new Error('log failed')
            }]) {
                let fp = mkOld('funLogFail')
                let r = null
                let unhandled = await collectUnhandled(async () => {
                    r = await settle(WDwloadFile(server.urls.mp4, fp, {
                        funLog,
                        funProg: () => {
                            throw new Error('progress failed')
                        },
                    }))
                })
                assert.strict.deepEqual([r, unhandled], [{ ok: true, value: 'ok' }, []])
                assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            }
        })

        it('each report calls funProg with (prog, nn, na) and no this; a funProg that works prints nothing', async function() {
            let seen = []
            let logs = []
            let funProg = function(...args) {
                seen.push([this, args.length])
                return { then: () => seen.push('then') } //一般thenable: 不呼叫其then
            }
            assert.strict.deepEqual(await dl(server.urls.bytes(1), path.join(fdOf('funProgArgs'), 'abc.bin'), { funProg, funLog: (...args) => logs.push(args) }), 'ok')
            assert.strict.deepEqual(seen, [[undefined, 3], [undefined, 3]])
            assert.strict.deepEqual(logs, [])
        })

    })


    describe('fp is fixed when the function is called, and its folder is the one of the platform (規則帳本R4)', function() {

        it('a relative fp: changing the working folder after the request is sent does not move the download', async function() {
            let fdA = fdOf('cwdA')
            let fdB = fdOf('cwdB')
            fs.mkdirSync(fdA, { recursive: true })
            fs.mkdirSync(fdB, { recursive: true })
            fs.writeFileSync(path.join(fdB, 'abc.bin'), OLD)
            let cwd = process.cwd()
            let gate = server.armGate()
            let pm = null
            try {
                process.chdir(fdA)
                pm = settle(WDwloadFile(server.urls.gate, 'abc.bin'))
                process.chdir(fdB)
                await atGate(gate, pm)
                await whilePending(pm, () => fs.readdirSync(fdA).length > 0 || fs.readdirSync(fdB).length > 1, 'the temporary file')
                assert.strict.deepEqual([fs.readdirSync(fdA).length, fs.readdirSync(fdB)], [1, ['abc.bin']], 'the temporary file is in the first folder')
            }
            finally {
                gate.release()
                await pm
                process.chdir(cwd)
            }
            assert.strict.deepEqual(await pm, { ok: true, value: 'ok' })
            assert.strict.deepEqual(sha256(fs.readFileSync(path.join(fdA, 'abc.bin'))), SAMPLE.sha256)
            assertOld(path.join(fdB, 'abc.bin'))
            assert.strict.deepEqual([fs.readdirSync(fdA), fs.readdirSync(fdB)], [['abc.bin'], ['abc.bin']])
        })

        //子行程內呼叫後立即切換工作目錄(其間沒有任何等待): 兩夾各有同名之既有檔, 只有呼叫當下之夾者被取代
        for (let [key, name, fpOfA, out] of [
            ['plain', 'a plain name', () => 'abc.bin', 'abc.bin'],
            ['dot', '"./" in front', () => './abc.bin', 'abc.bin'],
            ['new', 'in a folder that does not exist yet', () => 'new/abc.bin', 'new/abc.bin'],
            ['full', 'a full path', (fdA) => path.join(fdA, 'abc.bin'), 'abc.bin'],
        ]) {
            it(`the working folder is changed right after the call, in a child process (${name}): the file goes to the folder at the time of the call`, async function() {
                let fdA = fdOf(`lateChdir/${key}/A`)
                let fdB = fdOf(`lateChdir/${key}/B`)
                fs.mkdirSync(fdA, { recursive: true })
                fs.mkdirSync(path.join(fdB, 'new'), { recursive: true })
                for (let fp of [path.join(fdA, 'abc.bin'), path.join(fdB, 'abc.bin'), path.join(fdB, 'new', 'abc.bin')]) {
                    fs.writeFileSync(fp, OLD)
                }
                let r = await execFileAsync(process.execPath, [fpLateChdir, server.urls.mp4, fdA, fdB, fpOfA(fdA)], { timeout: 60000, windowsHide: true })
                assert.strict.deepEqual(JSON.parse(r.stdout), { ok: 'ok' })
                assert.strict.deepEqual(sha256(fs.readFileSync(path.join(fdA, out))), SAMPLE.sha256)
                assertOld(path.join(fdB, 'abc.bin'))
                assertOld(path.join(fdB, 'new', 'abc.bin'))
                assert.strict.deepEqual(fs.readdirSync(fdB, { recursive: true }).length, 3, 'nothing is added to the other folder')
            })
        }

        it('a relative fp while the working folder is gone rejects with a fixed message before the request', async function() {
            let fp = path.relative(process.cwd(), path.join(fdOf('cwdGone'), 'abc.bin')) //未擋下時亦只寫入測試暫存夾
            let cwd = process.cwd
            let native = fs.realpathSync.native
            let gone = () => {
                throw Object.assign(new Error('ENOENT: no such file or directory, uv_cwd'), { code: 'ENOENT' })
            }
            process.cwd = gone
            fs.realpathSync.native = gone //Windows以外之平台以此取工作目錄
            let r = null
            try {
                r = await settle(WDwloadFile(server.urls.mp4, fp))
            }
            finally {
                process.cwd = cwd
                fs.realpathSync.native = native
            }
            assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be under a folder' })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
        })

        //withFakeFs, 期間fs之同步函數全為替身(dirs、files為既存者, 其餘不存在), 不碰磁碟與網路; 開檔一律拋錯, 使下載止於建立暫存檔
        //posix為true時另把path與process.platform換成POSIX者、工作目錄換成cwdPosix
        //回傳{ r, mkdirs(建立之資料夾), opens(開檔之路徑) }
        async function withFakeFs({ dirs, files = [], posix = false, cwdPosix = '/w' }, fp) {
            let resolvePosix = path.posix.resolve
            let key = (p) => posix ? resolvePosix(cwdPosix, String(p)) : String(p).replace(/\//g, '\\').replace(/\\+$/, '')
            let ds = new Set(dirs.map(key))
            let fsets = new Set(files.map(key))
            let mkdirs = []
            let opens = []
            let stat = (p) => {
                let isDir = ds.has(key(p))
                if (!isDir && !fsets.has(key(p))) {
                    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
                }
                let no = () => false
                return { mode: 0o666, isDirectory: () => isDir, isFile: () => !isDir, isSymbolicLink: no, isFIFO: no, isSocket: no, isCharacterDevice: no, isBlockDevice: no }
            }
            let stubs = {
                statSync: stat,
                lstatSync: stat,
                mkdirSync: (p) => {
                    mkdirs.push(p)
                    ds.add(key(p))
                },
                openSync: (p) => {
                    opens.push(p)
                    throw new Error('stop here')
                },
                //Windows以外之平台以realpathSync.native('.')取工作目錄
                realpathSync: Object.assign(() => {
                    throw new Error('unexpected fs.realpathSync')
                }, { native: () => cwdPosix }),
            }
            let saved = {}
            for (let k of Object.keys(fs)) {
                if (typeof fs[k] === 'function' && k.endsWith('Sync')) {
                    saved[k] = fs[k]
                    fs[k] = stubs[k] || (() => {
                        throw new Error(`unexpected fs.${k}`)
                    })
                }
            }
            let savedPath = {}
            let platform = Object.getOwnPropertyDescriptor(process, 'platform')
            let cwd = process.cwd
            let get = axios.get
            axios.get = async () => ({ status: 200, headers: {}, data: Readable.from(['ok']) })
            if (posix) {
                for (let k of ['basename', 'dirname', 'extname', 'format', 'isAbsolute', 'join', 'normalize', 'parse', 'relative', 'resolve', 'toNamespacedPath', 'sep', 'delimiter']) {
                    savedPath[k] = path[k]
                }
                let px = { ...path.posix }
                for (let k of Object.keys(savedPath)) {
                    path[k] = px[k]
                }
                Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
                process.cwd = () => cwdPosix
            }
            try {
                let r = await settle(WDwloadFile(server.urls.mp4, fp))
                return { r, mkdirs, opens }
            }
            finally {
                Object.assign(fs, saved)
                Object.assign(path, savedPath)
                Object.defineProperty(process, 'platform', platform)
                process.cwd = cwd
                axios.get = get
            }
        }

        it('where "\\" is an ordinary character of a file name (POSIX, by stand-in): the folder of fp is the part before the last "/", no extra folder is created, and the temporary file keeps the file name as its prefix', async function() {
            //[說明, fp, 既存資料夾, 既存檔, 建立之資料夾, 暫存檔]
            let cases = [
                ['a file named a exists', 'a\\b.txt', ['/', '/w'], ['/w/a'], [], /^\/w\/a_b\.txt\.\d+\.\w{8}\.tmp$/],
                ['nothing named a', 'a\\b.txt', ['/', '/w'], [], [], /^\/w\/a_b\.txt\.\d+\.\w{8}\.tmp$/],
                ['absolute, folder missing', '/w/sub/a\\b.txt', ['/', '/w'], [], ['/w/sub'], /^\/w\/sub\/a_b\.txt\.\d+\.\w{8}\.tmp$/],
                ['".." is kept as written, for the system to resolve through links', 'link/../c.txt', ['/', '/w', '/w/link'], [], [], /^\/w\/link\/\.\.\/c\.txt\.\d+\.\w{8}\.tmp$/],
                ['absolute, ".." kept as written', '/w/link/../c.txt', ['/', '/w', '/w/link'], [], [], /^\/w\/link\/\.\.\/c\.txt\.\d+\.\w{8}\.tmp$/],
                ['plain name', 'c.txt', ['/', '/w'], [], [], /^\/w\/c\.txt\.\d+\.\w{8}\.tmp$/],
                ['the working folder is the root', 'c.txt', ['/'], [], [], /^\/(?:\.\/)?c\.txt\.\d+\.\w{8}\.tmp$/, '/'],
                ['the working folder is the root, "./" before a name that starts with "\\"', './\\b.txt', ['/'], [], [], /^\/\.\/_b\.txt\.\d+\.\w{8}\.tmp$/, '/'],
                ['a name that starts with "\\"', '\\b.txt', ['/', '/w'], [], [], /^\/w\/_b\.txt\.\d+\.\w{8}\.tmp$/],
            ]
            for (let [title, fp, dirs, files, mkdirs, re, cwdPosix] of cases) {
                let t = await withFakeFs({ dirs, files, posix: true, cwdPosix }, fp)
                assert.strict.deepEqual(t.r, { ok: false, err: 'failed to create the temporary file' }, title)
                assert.strict.deepEqual(t.mkdirs, mkdirs, title)
                assert.ok(t.opens.length === 1 && re.test(t.opens[0]), `${title}: ${t.opens}`)
            }

            //工作目錄為根而檔名以反斜線起首: 接成之'/\b.txt'同網路路徑之寫法, 不收
            let t = await withFakeFs({ dirs: ['/'], posix: true, cwdPosix: '/' }, '\\b.txt')
            assert.strict.deepEqual(t, { r: { ok: false, err: 'invalid fp: must be a file path' }, mkdirs: [], opens: [] })
        })

        it('a UNC path written with "/" (Windows, by stand-in): the folder of fp is path.win32.dirname of it, not created when it exists', async function() {
            if (process.platform !== 'win32') {
                this.skip()
            }
            let fp = '//wdf-fake/share/dir/out.bin'
            let fd = path.win32.dirname(path.win32.resolve(fp))
            assert.strict.deepEqual(fd, '\\\\wdf-fake\\share\\dir')
            for (let [dirs, mkdirs] of [[['//wdf-fake/share', fd], []], [['//wdf-fake/share'], [fd]]]) {
                let t = await withFakeFs({ dirs }, fp)
                assert.strict.deepEqual(t.r, { ok: false, err: 'failed to create the temporary file' })
                assert.strict.deepEqual(t.mkdirs.map((v) => path.win32.resolve(v)), mkdirs) //兩種分隔字元之寫法為同一夾
                assert.strict.deepEqual(t.opens.map((v) => path.win32.dirname(path.win32.resolve(v))), [fd])
            }
        })

        it('an existing fp with the read-only attribute (Windows) rejects with the fixed message before the request; other platforms are not checked', async function() {
            if (process.platform !== 'win32') {
                this.skip()
            }
            let fp = mkOld('readOnly')
            fs.chmodSync(fp, 0o444)
            let platform = Object.getOwnPropertyDescriptor(process, 'platform')
            try {
                let r = await settle(WDwloadFile(server.urls.mp4, fp))
                assert.strict.deepEqual(r, { ok: false, err: 'failed to save the file to fp' })
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])

                //其他平台(以替身改平台名稱): 唯讀不妨礙取代, 不檢查, 請求照送
                Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
                await settle(WDwloadFile(server.urls.mp4, fp))
                Object.defineProperty(process, 'platform', platform)
                assert.strict.deepEqual(server.requests.length, 1, 'the request should be sent')
            }
            finally {
                Object.defineProperty(process, 'platform', platform)
                fs.chmodSync(fp, 0o666)
            }
        })

    })


    describe('fp is checked before any request or folder creation (M5-3, DF2, DF3)', function() {

        //[說明, fp, 預期之reject值]
        let bad = [
            ['empty string', '', 'invalid fp: must be a non-empty string'],
            ['blank string', '   ', 'invalid fp: must be a non-blank string'],
            ['fullwidth blank string', '\u{3000}', 'invalid fp: must be a non-blank string'],
            ['contains NUL', 'a\0b.bin', 'invalid fp: must not contain a NUL character'],
            ['null', null, 'invalid fp: must be a non-empty string'],
            ['undefined', undefined, 'invalid fp: must be a non-empty string'],
            ['object', {}, 'invalid fp: must be a non-empty string'],
            ['array', ['a.bin'], 'invalid fp: must be a non-empty string'],
            ['number', -1, 'invalid fp: must be a non-empty string'],
        ]
        for (let [title, fp, msg] of bad) {
            it(`${title}: rejects with a fixed message before the request`, async function() {
                let url = server.urls.mp4

                //以夾具資料夾為工作目錄: 萬一相對值未被拒收, 寫出之檔只落在夾具內(隨之清除)
                let fd = fdOf('badFp')
                fs.mkdirSync(fd, { recursive: true })
                let cwd = process.cwd()
                process.chdir(fd)
                let r = null
                try {
                    r = await settle(WDwloadFile(url, fp))
                }
                finally {
                    process.chdir(cwd)
                }
                assert.strict.deepEqual(r, { ok: false, err: msg })
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assert.strict.deepEqual(fs.readdirSync(fd), [], 'nothing should be written')
            })
        }

        it('fp that is an existing folder or ends with a separator: rejects before the request', async function() {
            let url = server.urls.mp4
            let fd = fdOf('fpFolder')
            fs.mkdirSync(fd, { recursive: true })
            //[fp, 訊息]: 尾端分隔字元依字面拒收, 既存資料夾依目前狀態拒收
            let sep = 'invalid fp: must be a file path'
            let dir = 'invalid fp: must be a file or not exist'
            for (let [fp, err] of [[fd, dir], [`${fd}/`, sep], [`${fd}\\`, sep], [path.join(fdOf('fpNotYet'), 'sub') + '/', sep]]) {
                let r = await settle(WDwloadFile(url, fp))
                assert.strict.deepEqual(r, { ok: false, err }, `fp=${fp}`)
            }
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.ok(!fs.existsSync(path.join(fdTmp, 'fpNotYet')), 'no folder should be created')
        })

        //檔名長度上限: Windows以UTF-16碼元計, 其他平台以UTF-8位元組計(由fsChkFileTarget判定, 訊息不帶單位)
        let msgLong = 'invalid fp: file name too long'

        it('a file name over the limit is rejected with a fixed message before any request or folder creation; a name of exactly the limit downloads', async function() {
            let url = server.urls.mp4
            let fd = path.join(fdOf('nameLong'), 'sub')

            let r = await settle(WDwloadFile(url, path.join(fd, 'a'.repeat(256))))
            assert.strict.deepEqual(r, { ok: false, err: msgLong })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.ok(!fs.existsSync(fd), 'no folder should be created')

            let fp = path.join(fd, 'a'.repeat(255))
            await dl(url, fp)
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(names(fp), ['a'.repeat(255)])
        })

        it('the file name limit counts UTF-16 code units on Windows and UTF-8 bytes on other platforms', async function() {
            //[檔名, 是否超過上限]: 依本平台之單位(另一平台之單位由wsemi之測試涵蓋)
            let cases = process.platform === 'win32'
                ? [['中'.repeat(100), false], ['😀'.repeat(128), true]] //100碼元(300位元組); 128字而256碼元
                : [['中'.repeat(85), false], [`${'中'.repeat(85)}a`, true]] //255位元組; 86字而256位元組
            for (let [i, [name, over]] of cases.entries()) {
                server.requests.length = 0
                let r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('nameUnits'), name)))
                if (over) {
                    assert.strict.deepEqual(r, { ok: false, err: msgLong }, `case ${i}`)
                    assert.strict.deepEqual(server.requests.length, 0, `case ${i}: no request`)
                }
                else {
                    assert.strict.deepEqual(r, { ok: true, value: 'ok' }, `case ${i}`)
                }
            }
        })

        it('url is checked first, with a message that states the actual check (non-empty string)', async function() {
            let msg = 'invalid url: must be a non-empty string'
            let r = await settle(WDwloadFile('', ''))
            assert.strict.deepEqual(r, { ok: false, err: msg })
            for (let url of [5, null, undefined, {}, ['a']]) {
                let r2 = await settle(WDwloadFile(url, 'a.bin'))
                assert.strict.deepEqual(r2, { ok: false, err: msg }, `url=${String(url)}`)
            }
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
        })

        it('fp that is a link to a folder (junction or symbolic link) is a folder: rejects before the request, link and folder untouched', async function() {
            let url = server.urls.mp4
            let fd = fdOf('folderLink')
            let real = path.join(fd, 'real')
            fs.mkdirSync(real, { recursive: true })
            let fp = path.join(fd, 'abc.bin')
            fs.symlinkSync(real, fp, 'junction')
            try {
                let r = await settle(WDwloadFile(url, fp))
                assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be a file or not exist' })
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assert.ok(fs.lstatSync(fp).isSymbolicLink(), 'the link should be kept')
                assert.strict.deepEqual(fs.readdirSync(real), [])
                assert.strict.deepEqual(names(fp), ['abc.bin', 'real'])
            }
            finally {
                fs.unlinkSync(fp) //只拆連結
            }
            assert.ok(fs.statSync(real).isDirectory(), 'the link target should be intact')
        })

        it('fp that is not a writable file path (dot segment, share root, device namespace, Windows reserved name or character) rejects before the request', async function() {
            let fd = fdOf('fpPath')
            fs.mkdirSync(fd, { recursive: true })

            //axios.get以替身回報: 萬一某值未被拒收, 只會到替身(不發請求、不寫檔), 由訊息不同而轉紅
            let get = axios.get
            axios.get = async function() {
                throw new Error('reached the request')
            }
            let bad = [
                `${fd}/sub/.`, `${fd}/sub\\.`,
                '\\\\localhost', '\\\\localhost\\wdf-noshare', '//localhost/wdf-noshare', //分享根以本機名, 萬一未被拒收亦不對外查名
                '\\\\?\\GLOBALROOT\\Device\\a', '\\\\.\\NUL', '\\\\.\\pipe\\wdf-x', '\\\\localhost\\pipe\\x',
                `${fd}/nul`, `${fd}/con.txt`, `${fd}/sub/COM1.log`,
                `${fd}/a.`, `${fd}/a `, `${fd}/a<b`, `${fd}/a|b`, `${fd}/a?b`, `${fd}/a*b`, `${fd}/a"b`, `${fd}/a\u0001b`,
            ]
            try {
                for (let fp of bad) {
                    let r = await settle(WDwloadFile(server.urls.mp4, fp))
                    assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be a file path' }, `fp=${JSON.stringify(fp)}`)
                }
            }
            finally {
                axios.get = get
            }
            assert.strict.deepEqual(fs.readdirSync(fd), [], 'no folder or file should be created')

            //合法之近似值照常下載(開頭空白、連續兩點、以點開頭)
            let url = server.urls.bytes(1)
            for (let name of [' a.bin', 'a..b', '.hidden']) {
                let fp = path.join(fd, name)
                assert.strict.deepEqual(await dl(url, fp), 'ok', name)
                assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'a', name)
            }
        })

        it('a part of the folder of fp is a file: rejects with a fixed message before the request', async function() {
            let url = server.urls.mp4

            //上層路徑中有一段為一般檔案, 無法建立資料夾
            let fd = fdOf('fdFail')
            fs.mkdirSync(fd, { recursive: true })
            let fpBlock = path.join(fd, 'block')
            fs.writeFileSync(fpBlock, 'x')
            let r = await settle(WDwloadFile(url, path.join(fpBlock, 'sub', 'abc.bin')))
            assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be under a folder' })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.strict.deepEqual(fs.readFileSync(fpBlock, 'utf8'), 'x')
        })

        it('the folder of fp cannot be created (the system refuses): rejects with a fixed message before the request', async function() {
            let fd = path.join(fdOf('fdNoSpace'), 'sub')

            //檢查通過而建立資料夾失敗(磁碟已滿等): 只對本案之資料夾, 於最末端之mkdirSync拋錯
            let mkdirSync = fs.mkdirSync
            let hits = 0
            fs.mkdirSync = function(p, ...args) {
                if (String(p).includes('fdNoSpace')) {
                    hits++
                    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
                }
                return mkdirSync.call(this, p, ...args)
            }
            let r = null
            try {
                r = await settle(WDwloadFile(server.urls.mp4, path.join(fd, 'abc.bin')))
            }
            finally {
                fs.mkdirSync = mkdirSync
            }
            assert.ok(hits > 0, 'the failure should have been injected')
            assert.strict.deepEqual(r, { ok: false, err: 'failed to create the folder of fp' })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.ok(!fs.existsSync(path.dirname(fd)))
        })

        //目前狀態不可寫入者(懸空或循環之連結、指向檔案之連結、上層為檔案或懸空連結): 依fsChkFileTarget拒收, 訊息即其回傳
        it('fp that cannot be written because of what is on disk (dangling or looping link, link to a file, a parent that is a file) is rejected as fsChkFileTarget says, before the request', async function() {
            let fd = fdOf('fpState')
            fs.mkdirSync(fd, { recursive: true })
            let file = path.join(fd, 'file.bin')
            fs.writeFileSync(file, OLD)
            let links = []
            let link = (name, target) => {
                let p = path.join(fd, name)
                fs.symlinkSync(target, p, 'junction')
                links.push(p)
                return p
            }
            let gone = path.join(fd, 'gone')
            fs.mkdirSync(gone)
            let dangling = link('dangling', gone)
            fs.rmdirSync(gone)
            let loopA = path.join(fd, 'loopA')
            let loopB = path.join(fd, 'loopB')
            link('loopA', loopB)
            link('loopB', loopA)

            let NOT = 'invalid fp: must be a file or not exist'
            let UNDER = 'invalid fp: must be under a folder'
            let cases = [
                [dangling, NOT],
                [loopA, NOT],
                [path.join(file, 'abc.bin'), UNDER],
                [path.join(dangling, 'abc.bin'), UNDER],
                [path.join(loopA, 'abc.bin'), UNDER],
            ]
            //指向檔案之junction(Windows; 其他平台之連結至檔案即一般檔)
            if (process.platform === 'win32') {
                cases.push([link('toFile', file), NOT])
            }
            try {
                for (let [fp, msg] of cases) {
                    assert.strict.deepEqual(fsChkFileTarget(fp), msg, `fsChkFileTarget: ${fp}`)
                    let r = await settle(WDwloadFile(server.urls.mp4, fp))
                    assert.strict.deepEqual(r, { ok: false, err: msg }, `fp=${fp}`)
                }
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assert.ok(!fs.existsSync(gone), 'the missing target should not be created')
                assertOld(file)
                assert.strict.deepEqual(fs.readdirSync(fd).length, links.length + 1, 'nothing should be added')
            }
            finally {
                for (let p of links) {
                    fs.unlinkSync(p) //只拆連結
                }
            }
            assertOld(file)
        })

        it('fp whose state cannot be read is rejected before the request (it is not treated as absent)', async function() {
            let fp = path.join(fdOf('fpUnread'), 'abc.bin')
            let statSync = fs.statSync
            let hits = 0
            fs.statSync = function(p, ...args) {
                if (p === fp) {
                    hits++
                    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
                }
                return statSync.call(this, p, ...args)
            }
            let r = null
            try {
                r = await settle(WDwloadFile(server.urls.mp4, fp))
            }
            finally {
                fs.statSync = statSync
            }
            assert.ok(hits > 0, 'the failure should have been injected')
            assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be a file or not exist' })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
        })

        it('creates the missing folders of fp, and a bare file name (working folder) needs none', async function() {
            let url = server.urls.bytes(1)

            //不存在之多層上層資料夾: 建立
            let fp = path.join(fdOf('deep'), 'a', 'b', 'abc.bin')
            assert.strict.deepEqual(await dl(url, fp), 'ok')
            assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'a')

            //純檔名(上層為工作目錄): 不建立資料夾, 檔案落在工作目錄(以子行程之工作目錄隔離, 不汙染本庫)
            let fd = fdOf('bare')
            fs.mkdirSync(fd, { recursive: true })
            let cwd = process.cwd()
            process.chdir(fd)
            try {
                assert.strict.deepEqual(await dl(url, 'bare.bin'), 'ok')
            }
            finally {
                process.chdir(cwd)
            }
            assert.strict.deepEqual(fs.readFileSync(path.join(fd, 'bare.bin'), 'utf8'), 'a')
            assert.strict.deepEqual(fs.readdirSync(fd), ['bare.bin'])
        })

    })


    describe('links: fp under a link to a folder (junction, or symbolic link to a folder) (規則帳本R3)', function() {

        //連結以'junction'型別建立(Windows不需權限; 其他平台忽略型別而為符號連結); 各案finally只拆連結, 再回驗目標完好

        it('the parent folder of fp is a link to a folder: downloads into the linked folder (existing file replaced), removing the link keeps the target', async function() {
            let fd = fdOf('linkParent')
            let real = path.join(fd, 'real')
            fs.mkdirSync(real, { recursive: true })
            fs.writeFileSync(path.join(real, 'abc.bin'), OLD)
            fs.writeFileSync(path.join(real, 'keep.bin'), 'keep')
            let link = path.join(fd, 'link')
            fs.symlinkSync(real, link, 'junction')
            try {
                assert.strict.deepEqual(await dl(server.urls.mp4, path.join(link, 'abc.bin')), 'ok')
                assert.strict.deepEqual(sha256(fs.readFileSync(path.join(real, 'abc.bin'))), SAMPLE.sha256)
                assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link should be kept')
                assert.strict.deepEqual(fs.readdirSync(real).sort(), ['abc.bin', 'keep.bin']) //無暫存檔殘留
            }
            finally {
                fs.unlinkSync(link)
            }
            assert.strict.deepEqual(fs.readdirSync(real).sort(), ['abc.bin', 'keep.bin'])
            assert.strict.deepEqual(fs.readFileSync(path.join(real, 'keep.bin'), 'utf8'), 'keep')
        })

        it('missing folders below a link to a folder are created inside the linked folder', async function() {
            let fd = fdOf('linkNested')
            let real = path.join(fd, 'real')
            fs.mkdirSync(real, { recursive: true })
            let link = path.join(fd, 'link')
            fs.symlinkSync(real, link, 'junction')
            try {
                assert.strict.deepEqual(await dl(server.urls.bytes(1), path.join(link, 'a', 'b', 'abc.bin')), 'ok')
                assert.strict.deepEqual(fs.readFileSync(path.join(real, 'a', 'b', 'abc.bin'), 'utf8'), 'a')
            }
            finally {
                fs.unlinkSync(link)
            }
        })

        it('a parent folder that is a dangling link or a link to a file: rejects with a fixed message before the request, nothing is created', async function() {
            let fd = fdOf('linkBad')
            let gone = path.join(fd, 'gone')
            fs.mkdirSync(gone, { recursive: true })
            let file = path.join(fd, 'file.bin')
            fs.writeFileSync(file, OLD)
            let dangling = path.join(fd, 'dangling')
            let toFile = path.join(fd, 'toFile')
            fs.symlinkSync(gone, dangling, 'junction')
            fs.symlinkSync(file, toFile, 'junction')
            fs.rmdirSync(gone)
            try {
                for (let link of [dangling, toFile]) {
                    for (let fp of [path.join(link, 'abc.bin'), path.join(link, 'sub', 'abc.bin')]) {
                        let r = await settle(WDwloadFile(server.urls.mp4, fp))
                        assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be under a folder' }, `fp=${fp}`)
                    }
                }
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assertOld(file)
                assert.ok(!fs.existsSync(gone), 'the missing target should not be created')
            }
            finally {
                fs.unlinkSync(dangling)
                fs.unlinkSync(toFile)
            }
        })

    })


    describe('temporary file: in the same folder as fp, unique every time, ends with .tmp (規則帳本R3)', function() {

        it('two downloads of the same fp at the same time use two different temporary files, and both complete', async function() {
            let fp = mkOld('tmpUnique')
            let others = () => names(fp).filter(v => v !== 'abc.bin')
            let gates = []
            let pms = []
            let done = 0
            let seen = null
            try {
                for (let k = 0; k < 2; k++) {
                    let gate = server.armGate()
                    gates.push(gate)
                    let pm = settle(WDwloadFile(server.urls.gate, fp))
                    pm.then(() => done++)
                    pms.push(pm)
                    await Promise.race([gate.reached, pm])
                }
                await waitFor(() => others().length === 2 || done > 0, 'two temporary files')
                seen = others()
                assertOld(fp)
            }
            finally {
                for (let gate of gates) {
                    gate.release()
                }
            }
            let rs = await Promise.all(pms)
            assert.strict.deepEqual(rs, [{ ok: true, value: 'ok' }, { ok: true, value: 'ok' }])
            assert.strict.deepEqual(seen.length, 2, `temp names=${seen}`)
            assert.ok(seen.every(v => v.endsWith('.tmp')), `temp names=${seen}`)
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('a relative fp (through "..", or a bare file name) keeps the temporary file in the folder of fp', async function() {
            let fd = fdOf('tmpRel')
            let w = path.join(fd, 'w')
            let out = path.join(fd, 'out')
            fs.mkdirSync(w, { recursive: true })
            fs.mkdirSync(out)
            let cwd = process.cwd()
            process.chdir(w)
            try {
                for (let [fp, fdOfFp] of [['../out/abc.bin', out], ['abc.bin', w]]) {
                    let gate = server.armGate()
                    let pm = settle(WDwloadFile(server.urls.gate, fp))
                    try {
                        await atGate(gate, pm)
                        await whilePending(pm, () => fs.readdirSync(fdOfFp).some(v => v.endsWith('.tmp')), `a temporary file in the folder of ${fp}`)
                    }
                    finally {
                        gate.release()
                    }
                    assert.strict.deepEqual(await pm, { ok: true, value: 'ok' }, fp)
                    assert.strict.deepEqual(fs.readdirSync(fdOfFp), ['abc.bin'], fp)
                }
            }
            finally {
                process.chdir(cwd)
            }
        })

        it('a long file name (234 characters) still gets a temporary file and is saved', async function() {
            let fp = path.join(fdOf('tmpLong'), `${'a'.repeat(230)}.bin`)
            assert.strict.deepEqual(await dl(server.urls.bytes(1), fp), 'ok')
            assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'a')
            assert.strict.deepEqual(fs.readdirSync(path.dirname(fp)), [path.basename(fp)])
        })

    })


    describe('rejection values carry no credentials: request headers, URL userinfo and query, Set-Cookie (規則帳本R3)', function() {

        //SEC, 各來源之假憑證(逐一相異, 出現即知來自何處)
        let SEC = {
            query: 'QRY-SECRET-7f3a9c1e',
            bearer: 'HDR-SECRET-5b2d8e0f',
            cookie1: 'CK1-SECRET-a1b2c3d4',
            cookie2: 'CK2-SECRET-e5f6a7b8',
            apiKey: 'KEY-SECRET-9d8c7b6a',
            session: 'SES-SECRET-3c4d5e6f',
            user: 'USR-SECRET-1a2b3c4d',
            pass: 'PWD-SECRET-4d3c2b1a',
            defaults: 'DEF-SECRET-0f9e8d7c',
        }

        //headers, 帶憑證之請求標頭(每次新物件); SENT, 其中與查詢字串之憑證
        let headers = () => ({
            'Authorization': `Bearer ${SEC.bearer}`,
            'Cookie': `session=${SEC.cookie1}; pref=${SEC.cookie2}`,
            'X-Api-Key': SEC.apiKey,
            'X-Session-Id': SEC.session,
        })
        let SENT = [SEC.query, SEC.bearer, SEC.cookie1, SEC.cookie2, SEC.apiKey, SEC.session]

        //texts, 拒絕值可讀到之全部文字: util.inspect(含不可列舉屬性)之全文, 加上遞迴走訪各自有屬性之字串、緩衝區(以latin1解讀)與Map、Set之成員
        function texts(v) {
            let out = [util.inspect(v, { depth: Infinity, showHidden: true, maxArrayLength: Infinity, maxStringLength: Infinity, breakLength: Infinity, getters: false })]
            let seen = new Set()
            let walk = (x) => {
                if (typeof x === 'string') {
                    out.push(x)
                    return
                }
                if (x === null || (typeof x !== 'object' && typeof x !== 'function') || seen.has(x)) {
                    return
                }
                seen.add(x)
                if (ArrayBuffer.isView(x)) {
                    out.push(Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('latin1'))
                    return
                }
                if (x instanceof Map || x instanceof Set) {
                    for (let e of x) {
                        walk(e)
                    }
                }
                for (let k of Reflect.ownKeys(x)) {
                    let d = Object.getOwnPropertyDescriptor(x, k)
                    if (d && 'value' in d) {
                        walk(d.value)
                    }
                }
            }
            walk(v)
            return out.join('\n')
        }

        //assertNoSecret, 拒絕值之任何文字皆不含secrets
        function assertNoSecret(err, secrets, msg = '') {
            let s = texts(err)
            for (let v of secrets) {
                assert.ok(!s.includes(v), `the rejection value carries the credential ${v} ${msg}`)
            }
        }

        it('status error (404): no credential anywhere in the rejection value; code, status, axios identity and the response body stay', async function() {
            let url = `${server.urls.status(404)}?token=${SEC.query}`

            //正對照: axios之原錯誤帶有這些字串, 故下列檢查有鑑別力
            let raw = await settle(axios.get(url, { responseType: 'stream', headers: headers() }))
            raw.err.response.data.resume()
            let s = texts(raw.err)
            assert.ok(SENT.every(v => s.includes(v)), 'precondition: the raw axios error carries the credentials')
            server.requests.length = 0

            let r = await settle(WDwloadFile(url, path.join(fdOf('mask404'), 'abc.bin'), { headers: headers() }))
            assert.strict.deepEqual(r.ok, false)
            assert.ok(r.err instanceof axios.AxiosError, 'still an AxiosError')
            assert.ok(axios.isAxiosError(r.err))
            assert.strict.deepEqual([r.err.code, r.err.message, r.err.response.status], ['ERR_BAD_REQUEST', 'Request failed with status code 404', 404])
            assert.strict.deepEqual(server.requests.map(v => v.headers.authorization), [`Bearer ${SEC.bearer}`]) //請求本身照常帶憑證
            assertNoSecret(r.err, SENT)

            //回應本體仍為可讀之串流, 內容同伺服端回應
            let chunks = []
            for await (let c of r.err.response.data) {
                chunks.push(c)
            }
            assert.strict.deepEqual(Buffer.concat(chunks).toString(), 'status 404')
        })

        it('the Set-Cookie of the response (credential issued by the server) is masked, with headers given as AxiosHeaders', async function() {
            let url = `${server.urls.cookie(403)}?token=${SEC.query}`
            let r = await settle(WDwloadFile(url, path.join(fdOf('maskSetCookie'), 'abc.bin'), { headers: new axios.AxiosHeaders(headers()) }))
            assert.strict.deepEqual([r.ok, r.err.response.status], [false, 403])
            assert.ok('set-cookie' in r.err.response.headers, 'the header name stays')
            assertNoSecret(r.err, [...SENT, SERVER_COOKIE])
        })

        it('credentials in the URL userinfo are masked, including the Basic header built from them', async function() {
            let u = new URL(server.urls.status(500))
            u.username = SEC.user
            u.password = SEC.pass
            u.search = `?token=${SEC.query}`
            let basic = Buffer.from(`${SEC.user}:${SEC.pass}`).toString('base64')
            let r = await settle(WDwloadFile(u.href, path.join(fdOf('maskUserinfo'), 'abc.bin')))
            assert.strict.deepEqual([r.ok, r.err.response.status], [false, 500])
            assert.strict.deepEqual(server.requests.map(v => v.headers.authorization), [`Basic ${basic}`]) //請求本身照常以userinfo認證
            assertNoSecret(r.err, [SEC.pass, `${SEC.user}:${SEC.pass}`, SEC.query, basic]) //單獨帳號依遮蔽規格不屬憑證, 不斷言
        })

        it('a URL userinfo without a password is a token: it is masked as a credential', async function() {
            let u = new URL(server.urls.status(401))
            u.username = SEC.user
            let basic = Buffer.from(`${SEC.user}:`).toString('base64')
            let r = await settle(WDwloadFile(u.href, path.join(fdOf('maskTokenUrl'), 'abc.bin')))
            assert.strict.deepEqual([r.ok, r.err.response.status], [false, 401])
            assert.strict.deepEqual(server.requests.map(v => v.headers.authorization), [`Basic ${basic}`])
            assertNoSecret(r.err, [SEC.user, basic])
        })

        it('connection errors keep their code (ECONNREFUSED, ECONNRESET, ECONNABORTED) and carry no credential', async function() {
            let reset = http.createServer((req) => req.socket.destroy()) //收到請求即切斷
            let silent = http.createServer(() => {}) //收到請求不回應(逾時)
            let closed = http.createServer()
            let portReset = await listenPort(reset)
            let portSilent = await listenPort(silent)
            let portClosed = await listenPort(closed)
            await closeSrv(closed)
            try {
                for (let [port, code] of [[portClosed, 'ECONNREFUSED'], [portReset, 'ECONNRESET'], [portSilent, 'ECONNABORTED']]) {
                    let r = await settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin?token=${SEC.query}`, path.join(fdOf('maskConn'), 'abc.bin'), { headers: headers(), timeout: 500 }))
                    assert.strict.deepEqual([r.ok, r.err.code, axios.isAxiosError(r.err)], [false, code, true])
                    assertNoSecret(r.err, SENT, code)
                }
            }
            finally {
                await closeSrv(reset)
                await closeSrv(silent)
            }
        })

        it('a URL that cannot be requested (relative, protocol-relative, or unparseable) keeps its own error code and carries no credential', async function() {
            //查詢鍵用預設樣式不認得之credential: 僅由本套件之宣告遮到
            //帳密段只有帳號者即權杖; 下列皆發不出請求(協定相對、埠號或主機寫法錯誤、漏寫斜線或整個方案)
            let q = `credential=${SEC.query}`
            let token = `${SEC.user} x==` //含URL解析時會百分比編碼之字元
            let urls = [
                `/relative/a.bin?${q}`,
                `//${SEC.user}@localhost/a.bin`,
                `//name:${SEC.pass}@localhost:80a/a.bin?${q}`,
                `http://localhost:80a/a.bin?${q}`,
                `http://${token}@localhost:80a/a.bin`,
                `//${SEC.user}%zz@localhost/a.bin`, //百分比編碼寫法錯誤: 仍回原錯誤, 權杖照遮
                `https:ho st/a.bin?${q}`,
                `https:name:${SEC.pass}@localhost:80a/a.bin`,
                `http://localhost:80a/a.bin?sig=${SEC.query}`, //解析不了者之查詢值取原字面
                `${SEC.user}@localhost:80/a.bin?${q}`, //無方案之權杖(帳密段沒有「:」不屬固定訊息之拒收), 照遮
            ]
            for (let [i, url] of urls.entries()) {
                let r = await settle(WDwloadFile(url, path.join(fdOf('maskBadUrl'), 'abc.bin'), { headers: headers() }))
                assert.strict.deepEqual([r.ok, r.err.code], [false, 'ERR_INVALID_URL'], `case ${i}`)
                assertNoSecret(r.err, [...SENT, SEC.user, SEC.pass], `case ${i}`)
            }
        })

        //failWrite, 使寫檔以thrown失敗(寫入流之替身), 回傳下載之落定結果
        async function failWrite(url, fp, thrown, opt = {}) {
            let createWriteStream = fs.createWriteStream
            fs.createWriteStream = function(...args) {
                let ws = createWriteStream.apply(fs, args)
                ws._write = (chunk, enc, cb) => cb(thrown)
                ws._writev = null
                return ws
            }
            try {
                return await settle(WDwloadFile(url, fp, opt))
            }
            finally {
                fs.createWriteStream = createWriteStream
            }
        }

        //failIn, 帶訊息message之錯誤自兩個出口交出: 'transfer'為傳輸中寫檔失敗之拒絕值, 'report'為funProg拋錯時交給funLog之細節(下載本身成功)
        async function failIn(at, url, message, opt = {}) {
            let fp = path.join(fdOf('maskWhere'), 'abc.bin')
            if (at === 'transfer') {
                let r = await failWrite(url, fp, new Error(message), opt)
                assert.strict.deepEqual(r.ok, false, at)
                return r.err
            }
            let logs = []
            let funProg = () => {
                throw new Error(message)
            }
            assert.strict.deepEqual(await dl(url, fp, { ...opt, funProg, funLog: (...args) => logs.push(args) }), 'ok')
            assert.strict.deepEqual(logs.length, 1, at)
            return logs[0][2]
        }

        it('every credential the request used (URL userinfo and query, caller headers, cookies, axios defaults, Set-Cookie) is replaced, and other text stays', async function() {
            let u = new URL(server.urls.cookie(200))
            u.username = 'user-acct-77'
            u.password = 'URLPASS-q1w2e3'
            u.search = '?token=URLQ-r4t5y6'
            let opt = {
                headers: {
                    'X-Auth-Token': 'XTOK-z7x8c9',
                    'Cookie': 'a=CKA-v1b2n3; b="CKB-m4k5j6"',
                    'X-Trace-Id': 'TRACE-open-1',
                },
            }
            let message = `acct [user-acct-77] pass [URLPASS-q1w2e3] q [URLQ-r4t5y6] hdr [XTOK-z7x8c9] ck [CKA-v1b2n3] [CKB-m4k5j6] def [DEFK-h7g8f9] srv [${SERVER_COOKIE}] path [/files] trace [TRACE-open-1]`
            let want = 'acct [user-acct-77] pass [***] q [***] hdr [***] ck [***] [***] def [***] srv [***] path [/files] trace [TRACE-open-1]'
            axios.defaults.headers.common['X-Api-Key'] = 'DEFK-h7g8f9'
            try {
                assert.strict.deepEqual((await failIn('transfer', u.href, message, opt)).message, want)

                //交給funLog之細節另遮單獨帳號(wsemi之細節清單)
                assert.strict.deepEqual((await failIn('report', u.href, message, opt)).message, want.replace('user-acct-77', '***'))
            }
            finally {
                delete axios.defaults.headers.common['X-Api-Key']
            }
        })

        it('cookie values that are true, false or null stay readable; every other value of a Cookie header is masked, including short percent-encoded ones and pairs named like a Set-Cookie attribute', async function() {
            let opt = { headers: { 'Cookie': 'a=true; b=FALSE; c=null; d=%41%42; path=/ck-app9; e="CKE-j8k9l0"; f=q7; g="%45%46"; h=x y' } }
            let message = 'a [true] b [FALSE] c [null] d [%41%42] p [/ck-app9] e [CKE-j8k9l0] f [q7] g [%45%46] h [x%20y] pair [path=/ck-app9]'
            let want = 'a [true] b [FALSE] c [null] d [***] p [***] e [***] f [q7] g [***] h [***] pair [***]'
            assert.strict.deepEqual((await failIn('transfer', server.urls.mp4, message, opt)).message, want)

            //交給funLog之細節不設4字元之下限(wsemi之細節清單)
            assert.strict.deepEqual((await failIn('report', server.urls.mp4, message, opt)).message, want.replace('q7', '***'))
        })

        it('the Set-Cookie of a response: values that are true, false or null and the attributes stay readable, the other values are masked', async function() {
            let get = axios.get
            axios.get = async () => {
                throw Object.assign(new Error('a [true] b [SRVB-n1m2k3] c [%43%44] path [/files-area] [/files%2Darea] domain [host.example]'), {
                    response: { headers: { 'set-cookie': ['a=true; Path=/files-area', 'b=SRVB-n1m2k3; Domain=host.example; HttpOnly', 'c=%43%44; Path=/files%2Darea'] } },
                })
            }
            try {
                let r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('maskSetCookieFlags'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.message], [false, 'a [true] b [***] c [***] path [/files-area] [/files%2Darea] domain [host.example]'])
            }
            finally {
                axios.get = get
            }
        })

        it('caller headers stay masked when an interceptor rewrites what is actually sent; the host is not a credential', async function() {
            let url = server.urls.cookie(200)
            let host = new URL(url).host
            let id = axios.interceptors.request.use((config) => {
                config.headers.set('Authorization', 'Bearer SIGNED-u1i2o3')
                return config
            })
            try {
                for (let at of ['transfer', 'report']) {
                    let err = await failIn(at, url, `given [AUTH-p4a5s6] sent [SIGNED-u1i2o3] host [${host}]`, { headers: { Authorization: 'Bearer AUTH-p4a5s6' } })
                    assert.strict.deepEqual(err.message, `given [***] sent [***] host [${host}]`, at)
                }
            }
            finally {
                axios.interceptors.request.eject(id)
            }
        })

        it('a URL userinfo with only a password or only a token is masked together with its Basic form', async function() {
            for (let [user, pass] of [['', 'PWONLY-d7f8g9'], ['TOKONLY-h1j2k3', '']]) {
                let u = new URL(server.urls.cookie(200))
                u.username = user
                u.password = pass
                let basic = Buffer.from(`${user}:${pass}`).toString('base64')
                let err = await failIn('transfer', u.href, `v [${user || pass}] b [${basic}]`)
                assert.strict.deepEqual(err.message, 'v [***] b [***]', `user=${user !== ''}`)
            }
        })

        it('an error raised before the request is configured (request interceptor) is masked with the caller headers', async function() {
            let id = axios.interceptors.request.use(() => {
                throw new Error('blocked [AUTH-l4z5x6]')
            })
            let r = null
            try {
                r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('maskIntercept'), 'abc.bin'), { headers: { Authorization: 'Bearer AUTH-l4z5x6' } }))
            }
            finally {
                axios.interceptors.request.eject(id)
            }
            assert.strict.deepEqual([r.ok, r.err.message], [false, 'blocked [***]'])
            assert.strict.deepEqual(server.requests.length, 0)
        })

        it('a transfer cut midway keeps its code ECONNRESET', async function() {
            let url = `${server.urls.cut}?token=${SEC.query}`
            let r = await settle(WDwloadFile(url, path.join(fdOf('maskCut'), 'abc.bin'), { headers: headers() }))
            assert.strict.deepEqual([r.ok, r.err.code], [false, 'ECONNRESET'])
            assertNoSecret(r.err, SENT)
        })

        it('an error that is not from axios is masked too, both in the rejection value and in what is printed when funProg fails; its code stays', async function() {
            let url = `${server.urls.mp4}?token=${SEC.query}`
            let mkErr = () => Object.assign(new Error(`cannot report for Bearer ${SEC.bearer} at /a?token=${SEC.query}`), { code: 'EOUTSIDE', sent: headers() })

            let r = await failWrite(url, path.join(fdOf('maskFun'), 'abc.bin'), mkErr(), { headers: headers() })
            assert.strict.deepEqual([r.ok, r.err.code], [false, 'EOUTSIDE'])
            assert.ok(r.err.message.startsWith('cannot report for '))
            assertNoSecret(r.err, SENT)

            let logs = []
            let funProg = () => {
                throw mkErr()
            }
            await dl(url, path.join(fdOf('maskFun'), 'abc.bin'), { funProg, funLog: (...args) => logs.push(args), headers: headers() })
            assert.strict.deepEqual([logs.length, logs[0][2].code], [1, 'EOUTSIDE'])
            assert.ok(logs[0][2].message.startsWith('cannot report for '))
            assertNoSecret(logs[0], SENT)
        })

        it('an error or value with nothing to mask, and no shared agent or socket in it, is rejected as the very same one', async function() {
            let url = `${server.urls.mp4}?token=${SEC.query}`
            for (let thrown of [new Error('write failed'), 'plain text']) {
                let r = await failWrite(url, path.join(fdOf('maskSame'), 'abc.bin'), thrown, { headers: headers() })
                assert.ok(r.ok === false && r.err === thrown, typeof thrown)
            }

            //自帶response.data串流之非axios錯誤, 無可遮時連串流物件亦不換
            let data = Readable.from(['x'])
            let thrown = Object.assign(new Error('write failed'), { response: { data } })
            let r = await failWrite(url, path.join(fdOf('maskSame'), 'abc.bin'), thrown, { headers: headers() })
            assert.ok(r.ok === false && r.err === thrown && r.err.response.data === data, 'the error and its stream stay the same')
        })

        it('credentials that reach the request only through axios defaults are masked', async function() {
            axios.defaults.headers.common['Cookie'] = `sid=${SEC.defaults}`
            try {
                let r = await settle(WDwloadFile(server.urls.status(404), path.join(fdOf('maskDefaults'), 'abc.bin')))
                assert.strict.deepEqual(server.requests.map(v => v.headers.cookie), [`sid=${SEC.defaults}`]) //請求確實帶了
                assert.strict.deepEqual(r.ok, false)
                assertNoSecret(r.err, [SEC.defaults])
            }
            finally {
                delete axios.defaults.headers.common['Cookie']
            }
        })

        it('destroying the response body of a status error still releases the connection', async function() {
            let onClose = null
            let closedByClient = new Promise((resolve) => {
                onClose = resolve
            })
            let srv = http.createServer((req, res) => {
                res.once('close', onClose)
                res.writeHead(404, { 'Content-Type': 'text/plain' })
                res.write('partial') //不結束回應
            })
            let port = await listenPort(srv)
            try {
                let r = await settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin`, path.join(fdOf('maskDestroy'), 'abc.bin'), { headers: headers() }))
                assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404])
                r.err.response.data.destroy()
                let released = await Promise.race([closedByClient.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 3000))])
                assert.strict.deepEqual(released, true, 'the connection should be closed by the client')
            }
            finally {
                await closeSrv(srv)
            }
        })

        //withFetch, 期間改用axios之fetch adapter(回應本體為Web ReadableStream), 其餘案走Node之http adapter
        async function withFetch(fun) {
            let adapter = axios.defaults.adapter
            axios.defaults.adapter = 'fetch'
            try {
                return await fun()
            }
            finally {
                axios.defaults.adapter = adapter
            }
        }

        it('with the fetch adapter (web streams): a status error carries no credential and keeps its response body readable', async function() {
            await withFetch(async () => {
                let url = `${server.urls.status(404)}?token=${SEC.query}`

                //正對照: 原錯誤帶有這些字串, 回應本體確為Web ReadableStream
                let raw = await settle(axios.get(url, { responseType: 'stream', headers: headers() }))
                let s = texts(raw.err)
                assert.ok(SENT.every(v => s.includes(v)), 'precondition: the raw axios error carries the credentials')
                assert.ok(raw.err.response.data instanceof ReadableStream, 'precondition: a web stream')
                await raw.err.response.data.cancel()

                let r = await settle(WDwloadFile(url, path.join(fdOf('fetch404'), 'abc.bin'), { headers: headers() }))
                assert.strict.deepEqual([r.ok, r.err.code, r.err.response.status], [false, 'ERR_BAD_REQUEST', 404])
                assertNoSecret(r.err, SENT)
                assert.ok(r.err.response.data instanceof ReadableStream, 'the body stays a readable stream')
                assert.strict.deepEqual(await new Response(r.err.response.data).text(), 'status 404')
            })
        })

        it('with the fetch adapter: a cut transfer and a failed write reject with their own error, the existing file stays, no temp file and no unhandled rejection is left', async function() {
            //放棄已出錯之Web串流時cancel()回拒絕的Promise, 未接住者於使用端即未處理之拒絕(預設使行程結束); mocha不因此判敗, 故自行收集
            let unhandled = new Set()
            let collect = (reason) => unhandled.add(reason)
            process.on('unhandledRejection', collect)
            try {
                await withFetch(async () => {
                    for (let url of [server.urls.cut, server.urls.cutChunked]) {
                        let fp = mkOld('fetchCut')
                        let r = await settle(WDwloadFile(`${url}?token=${SEC.query}`, fp, { headers: headers() }))
                        assert.ok(r.ok === false && r.err instanceof Error && !r.err.message.includes('destroy'), `${r.ok} ${r.err?.message}`)
                        assertNoSecret(r.err, SENT)
                        assertOld(fp)
                        assert.strict.deepEqual(names(fp), ['abc.bin'])
                    }

                    let thrown = new Error('write failed')
                    let fp = mkOld('fetchFun')
                    let r = await failWrite(server.urls.mp4, fp, thrown)
                    assert.ok(r.ok === false && r.err === thrown, `the write error itself, got ${r.err?.message}`)
                    assertOld(fp)
                    assert.strict.deepEqual(names(fp), ['abc.bin'])
                })

                //讓出事件迴圈, 使未處理之拒絕得以回報
                await new Promise((resolve) => setImmediate(resolve))
                await new Promise((resolve) => setImmediate(resolve))
                assert.strict.deepEqual(unhandled.size, 0, 'no unhandled rejection')
            }
            finally {
                process.off('unhandledRejection', collect)
            }
        })

        it('with the fetch adapter the total is unknown while downloading (na 0), even with a content-length, and a throwing funProg does not affect the download', async function() {
            await withFetch(async () => {
                let fp = mkOld('fetchTotal')
                let calls = []
                let logs = []
                let funProg = (...args) => {
                    calls.push(args)
                    throw new Error('progress failed')
                }
                assert.strict.deepEqual(await dl(server.urls.mp4, fp, { funProg, funLog: (...args) => logs.push(args) }), 'ok')
                assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
                assert.ok(calls.length >= 2 && calls.slice(0, -1).every((v) => v[0] === 0 && v[1] > 0 && v[2] === 0), JSON.stringify(calls))
                assert.strict.deepEqual(calls[calls.length - 1], [100, SAMPLE.size, SAMPLE.size])
                assert.strict.deepEqual(logs.length, 1)
            })
        })

        it('with the fetch adapter: a temporary file that cannot be created rejects with its fixed message and releases the connection', async function() {
            await withFetch(async () => {
                let fp = mkOld('fetchTmpFail')
                let gate = server.armGate()
                let openSync = fs.openSync
                fs.openSync = function(p, ...args) {
                    if (typeof p === 'string' && p.endsWith('.tmp')) {
                        throw new Error('injected open failure')
                    }
                    return openSync.call(fs, p, ...args)
                }
                let pm = null
                let r = null
                let released = null
                try {
                    pm = settle(WDwloadFile(server.urls.gate, fp))
                    r = await Promise.race([pm, new Promise((resolve) => setTimeout(() => resolve('pending'), 3000))])
                    released = await Promise.race([
                        gate.closed.then(() => true),
                        new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
                    ])
                }
                finally {
                    fs.openSync = openSync
                    gate.release()
                }
                await pm
                assert.strict.deepEqual(r, { ok: false, err: 'failed to create the temporary file' })
                assert.strict.deepEqual(released, true, 'the client should close the connection when it gives up')
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])
            })
        })

        it('every query value of url is a credential whatever the parameter is called (sig, signature, auth, accesskey, X-Amz-Signature, a bare token)', async function() {
            let secrets = ['SIG-1a2b3c4d', 'SGN-4d5e6f7a', 'ATH-7a8b9c0d', 'ACK-0c1d2e3f', 'AMZ-3e4f5a6b', 'BARE-6a7b8c9d']
            let q = `sig=${secrets[0]}&signature=${secrets[1]}&auth=${secrets[2]}&accesskey=${secrets[3]}&X-Amz-Signature=${secrets[4]}&${secrets[5]}`
            let url = `${server.urls.status(404)}?${q}`

            //正對照: axios之原錯誤帶有這些字串, 故下列檢查有鑑別力
            let raw = await settle(axios.get(url, { responseType: 'stream' }))
            raw.err.response.data.resume()
            let s = texts(raw.err)
            assert.ok(secrets.every(v => s.includes(v)), 'precondition: the raw axios error carries the query values')
            server.requests.length = 0

            let r = await settle(WDwloadFile(url, path.join(fdOf('query404'), 'abc.bin')))
            assert.strict.deepEqual([r.ok, r.err.code, r.err.response.status], [false, 'ERR_BAD_REQUEST', 404])
            assert.strict.deepEqual(server.requests.map(v => v.url), [`/status/404?${q}`]) //請求本身照常帶查詢字串
            assertNoSecret(r.err, secrets)

            //傳輸中途斷線
            let r2 = await settle(WDwloadFile(`${server.urls.cut}?${q}`, path.join(fdOf('queryCut'), 'abc.bin')))
            assert.strict.deepEqual([r2.ok, r2.err.code], [false, 'ECONNRESET'])
            assertNoSecret(r2.err, secrets, 'cut')
        })

        it('query values are replaced in the text of the rejection value, "+" also as a space; true, false, null, short values and a URL without query stay', async function() {
            let base = server.urls.cookie(200)
            let url = `${base}?sig=SIG-Aa11&BARE-Bb22&q=PLUS+SPACE+Cc33&p=PL+US/Ff=66&n=true-NOTBOOL-Ee55&t=true&f=FALSE&z=null&s=ab1&h=HASH-Dd44#frag`
            let message = `sig [SIG-Aa11] bare [BARE-Bb22] plus [PLUS SPACE Cc33] raw [PLUS+SPACE+Cc33] b64 [PL+US/Ff=66] nb [true-NOTBOOL-Ee55] hash [HASH-Dd44] bool [true] [FALSE] [null] short [ab1] at [${base}]`
            let want = `sig [***] bare [***] plus [***] raw [***] b64 [***] nb [***] hash [***] bool [true] [FALSE] [null] short [ab1] at [${base}]`
            for (let at of ['transfer', 'report']) {
                let err = await failIn(at, url, message)
                assert.strict.deepEqual(err.message, at === 'report' ? want.replace('[ab1]', '[***]') : want, at) //印出之細節自3字元起遮(wsemi之細節清單)
                let err2 = await failIn(at, base, `at [${base}] [200] [cookie]`)
                assert.strict.deepEqual(err2.message, `at [${base}] [200] [cookie]`, at)
            }
        })

        it('query values are masked by wsemi rules (queryValues all): any name, and the parts of a value split by ";"; the text agrees with wsemi', async function() {
            let q = 'zz9=AAAA-1234&x_y.z=BBBB+5678%2FccccDD&list=SEGA-111;SEGB-222&BARE-Kk33'
            let url = `${server.urls.cookie(200)}?${q}`
            let message = 'a [AAAA-1234] b [BBBB 5678/ccccDD] c [BBBB+5678%2FccccDD] d [SEGB-222] e [SEGA-111] f [BARE-Kk33]'
            let want = 'a [***] b [***] c [***] d [***] e [***] f [***]'
            let wsemiText = maskDiagErr(new Error(message), getDiagSecrets({ urls: [url] }, { queryValues: 'all' })).message
            assert.strict.deepEqual(wsemiText, want, 'precondition: wsemi masks all of them')
            for (let at of ['transfer', 'report']) {
                let err = await failIn(at, url, message)
                assert.strict.deepEqual(err.message, want, at)
            }
        })

        it('a rejection value does not carry the shared agent: the query of another download running at the same time is not in it', async function() {
            let held = null
            let srv = http.createServer((req, res) => {
                if (req.url.startsWith('/hold')) {
                    held = res //扣住, 不回應: 此下載進行中
                    return
                }
                res.writeHead(404)
                res.end('nope')
            })
            let port = await listenPort(srv)
            let other = 'OTHER-DOWNLOAD-SECRET-55aa'
            let original = null
            let id = axios.interceptors.response.use(null, (err) => {
                original = err
                return Promise.reject(err)
            })
            let pending = null
            try {
                pending = settle(WDwloadFile(`http://127.0.0.1:${port}/hold?sig=${other}`, path.join(fdOf('agentHold'), 'abc.bin')))
                await waitFor(() => held !== null, 'the first download to reach the server')
                let r = await settle(WDwloadFile(`http://127.0.0.1:${port}/miss`, path.join(fdOf('agentMiss'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404])
                assert.ok(texts(original).includes(other), 'precondition: the live axios error can reach the other download through the shared agent')
                assertNoSecret(r.err, [other])
                assert.ok(r.err !== original, 'an error that refers to a shared agent is rejected as a copy, even with nothing of its own to mask')
            }
            finally {
                axios.interceptors.response.eject(id)
                if (held !== null) {
                    held.end()
                }
                if (pending !== null) {
                    await pending
                }
                await closeSrv(srv)
            }
        })

        it('a query value is masked even when no request is ever sent, also in the form the URL parser turns it into', async function() {
            let url = `${server.urls.mp4}?sig=中文/SIG-Ff66&k=NL-Gg\n7788`
            let id = axios.interceptors.request.use(() => {
                throw new Error('blocked [中文/SIG-Ff66] [%E4%B8%AD%E6%96%87/SIG-Ff66] [NL-Gg7788]')
            })
            let r = null
            try {
                r = await settle(WDwloadFile(url, path.join(fdOf('queryUnsent'), 'abc.bin')))
            }
            finally {
                axios.interceptors.request.eject(id)
            }
            assert.strict.deepEqual([r.ok, r.err.message], [false, 'blocked [***] [***] [***]'])
            assert.strict.deepEqual(server.requests.length, 0)
        })

        it('other written forms of a query value are masked too: a bare token before a fragment, a query-only url, a relative url in parsed form', async function() {
            //[說明, 網址, 攔截器拋出之訊息, 預期訊息]
            let cases = [
                ['bare token before a fragment', `${server.urls.mp4}?BARE-Xx12#frag`, 'rejected BARE-Xx12', 'rejected ***'],
                ['query-only url, raw form with a newline', '?sig=NL-Yy34\n56zz', 'blocked [NL-Yy34\n56zz]', 'blocked [***]'],
                ['relative url, parsed form', 'files/a.bin?sig=Ab\'Cd/Rr34', 'blocked [Ab%27Cd/Rr34]', 'blocked [***]'],
            ]
            for (let [title, url, message, want] of cases) {
                let id = axios.interceptors.request.use(() => {
                    throw new Error(message)
                })
                let r = null
                try {
                    r = await settle(WDwloadFile(url, path.join(fdOf('queryForms'), 'abc.bin')))
                }
                finally {
                    axios.interceptors.request.eject(id)
                }
                assert.strict.deepEqual([r.ok, r.err.message], [false, want], title)
            }
            assert.strict.deepEqual(server.requests.length, 0)
        })

        it('a password or token in the url that contains tab or newline (removed by the URL parser) is masked as written and as sent', async function() {
            //[說明, 帳密段之原字面, 實際送出之帳密, 不得出現之片段]
            let cases = [
                ['password', 'usr:PWD-Ss12\t34Tt\n-TAIL-Uu56', 'usr:PWD-Ss1234Tt-TAIL-Uu56', ['PWD-Ss12', '-TAIL-Uu56']],
                ['token', 'TKN-Vv78\n90Ww-TAIL-Xx12', 'TKN-Vv7890Ww-TAIL-Xx12:', ['TKN-Vv78', '-TAIL-Xx12']],
            ]
            for (let [title, raw, sent, parts] of cases) {
                let url = server.urls.status(404).replace('http://', `http://${raw}@`)
                let basic = Buffer.from(sent).toString('base64')
                server.requests.length = 0

                let r = await settle(WDwloadFile(url, path.join(fdOf('userinfoTab'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404], title)
                assert.strict.deepEqual(server.requests.map(v => v.headers.authorization), [`Basic ${basic}`], title) //送出者已無tab與換行
                assertNoSecret(r.err, [...parts, basic], title)
                r.err.response.data.resume()

                //訊息內之原字面與送出形
                let [a, b] = [raw.slice(raw.indexOf(':') + 1), sent.replace(/:$/, '').slice(sent.indexOf(':') + 1)]
                if (title === 'token') {
                    [a, b] = [raw, sent.slice(0, -1)]
                }
                let err = await failIn('transfer', server.urls.mp4.replace('http://', `http://${raw}@`), `written [${a}] sent [${b}]`)
                assert.strict.deepEqual(err.message, 'written [***] sent [***]', title)
            }
        })

        it('query values of the url an interceptor rewrote are masked (status error and transfer error, fetch adapter)', async function() {
            let id = axios.interceptors.request.use((config) => {
                config.url = `${config.url}?added=ICPT-Hh8899`
                return config
            })
            try {
                await withFetch(async () => {
                    let r = await settle(WDwloadFile(server.urls.status(404), path.join(fdOf('queryRewrite'), 'abc.bin')))
                    assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404])
                    assert.strict.deepEqual(server.requests.map(v => v.url), ['/status/404?added=ICPT-Hh8899'])
                    assertNoSecret(r.err, ['ICPT-Hh8899'])
                    await r.err.response.data.cancel()

                    let err = await failIn('transfer', server.urls.mp4, 'sent [ICPT-Hh8899]')
                    assert.strict.deepEqual(err.message, 'sent [***]')
                })
            }
            finally {
                axios.interceptors.request.eject(id)
            }
        })

        it('query values added by axios defaults.params are masked (the path actually sent)', async function() {
            axios.defaults.params = { k1: 'DPAR-Ii1122' }
            try {
                let r = await settle(WDwloadFile(server.urls.status(404), path.join(fdOf('queryParams'), 'abc.bin'), { maxRedirects: 0 }))
                assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404])
                assert.strict.deepEqual(server.requests.map(v => v.url), ['/status/404?k1=DPAR-Ii1122'])
                assertNoSecret(r.err, ['DPAR-Ii1122'])

                let err = await failIn('transfer', server.urls.mp4, 'sent [DPAR-Ii1122]', { maxRedirects: 0 })
                assert.strict.deepEqual(err.message, 'sent [***]')

                await withFetch(async () => {
                    let r2 = await settle(WDwloadFile(server.urls.status(404), path.join(fdOf('queryParams'), 'abc.bin')))
                    assert.strict.deepEqual([r2.ok, r2.err.response.status], [false, 404])
                    assertNoSecret(r2.err, ['DPAR-Ii1122'], 'fetch')
                    await r2.err.response.data.cancel()
                })
            }
            finally {
                delete axios.defaults.params
            }
        })

        it('query values of redirect targets are masked: followed, not followed, refused on the next hop, over the redirect limit', async function() {
            let dead = http.createServer()
            let portDead = await listenPort(dead)
            await closeSrv(dead)
            let routes = {
                '/r404': '/gone?X-Amz-Signature=RDR-Jj3344',
                '/rok': '/ok?sig=RDR-Kk5566',
                '/rmark': '/ok?sig=r7?w9', //值內含「?」, 各段皆短而不單獨遮蔽: 須以整值遮蔽
                '/rdead': `http://127.0.0.1:${portDead}/x?sig=RDR-Ll7788`,
                '/h0': '/h1?sig=HOP-Mm9900',
                '/h1': '/h2?sig=HOP-Nn1122',
            }
            let srv = http.createServer((req, res) => {
                let pathname = req.url.split('?')[0]
                if (routes[pathname]) {
                    res.writeHead(302, { Location: routes[pathname] })
                    return res.end()
                }
                res.writeHead(pathname === '/ok' ? 200 : 404, { 'Content-Length': 2 })
                res.end('ok')
            })
            let port = await listenPort(srv)
            let base = `http://127.0.0.1:${port}`
            try {
                //[說明, 路徑, opt, 預期之code, 不得出現之值]
                let cases = [
                    ['followed, then 404', '/r404', {}, 'ERR_BAD_REQUEST', ['RDR-Jj3344']],
                    ['not followed', '/r404', { maxRedirects: 0 }, 'ERR_BAD_RESPONSE', ['RDR-Jj3344']],
                    ['next hop refused', '/rdead', {}, 'ECONNREFUSED', ['RDR-Ll7788']],
                    ['over the limit', '/h0', { maxRedirects: 1 }, 'ERR_FR_TOO_MANY_REDIRECTS', ['HOP-Mm9900', 'HOP-Nn1122']],
                ]
                for (let [title, p, opt, code, secrets] of cases) {
                    let r = await settle(WDwloadFile(`${base}${p}`, path.join(fdOf('queryRedirect'), 'abc.bin'), opt))
                    assert.strict.deepEqual([r.ok, r.err.code], [false, code], title)
                    assertNoSecret(r.err, secrets, title)
                    r.err.response?.data?.resume?.()
                }

                for (let [p, value] of [['/rok', 'RDR-Kk5566'], ['/rmark', 'r7?w9']]) {
                    let err = await failIn('transfer', `${base}${p}`, `at [${value}]`)
                    assert.strict.deepEqual(err.message, 'at [***]', p)
                }
            }
            finally {
                await closeSrv(srv)
            }
        })

        it('credentials the request takes from the axios configuration are masked: auth, baseURL (user info, token, query) and proxy.auth (object, text, token)', async function() {
            let port = Number(new URL(server.origin).port)
            let proxy = { host: '127.0.0.1', port }
            let b64 = (v) => Buffer.from(v).toString('base64')
            let url = server.urls.status(404)

            //[說明, axios.defaults之鍵與值, url, 伺服端應收到之標頭, 不得出現之值]
            let cases = [
                ['auth', { auth: { username: 'usr', password: 'CAPW-a1b2:c3' } }, url, ['authorization', `Basic ${b64('usr:CAPW-a1b2:c3')}`], ['CAPW-a1b2:c3', b64('usr:CAPW-a1b2:c3')]],
                ['auth, a token as the user name', { auth: { username: 'CTOK-d4e5f6' } }, url, ['authorization', `Basic ${b64('CTOK-d4e5f6:')}`], ['CTOK-d4e5f6', b64('CTOK-d4e5f6:')]],
                ['auth, characters a URL would encode', { auth: { username: 'a:b', password: '密%4 @/#CAPW' } }, url, ['authorization', `Basic ${b64('a:b:密%4 @/#CAPW')}`], ['密%4 @/#CAPW', b64('a:b:密%4 @/#CAPW')]],
                ['auth, only a password', { auth: { username: '', password: 'CAPO-e7f8g9' } }, url, ['authorization', `Basic ${b64(':CAPO-e7f8g9')}`], ['CAPO-e7f8g9', b64(':CAPO-e7f8g9')]],
                ['auth, a number', { auth: { username: 'usr', password: 24681357 } }, url, ['authorization', `Basic ${b64('usr:24681357')}`], [b64('usr:24681357')]],
                ['baseURL, user info', { baseURL: server.origin.replace('://', '://usr:CBPW-g7h8i9@') }, '/status/404', ['authorization', `Basic ${b64('usr:CBPW-g7h8i9')}`], ['CBPW-g7h8i9', b64('usr:CBPW-g7h8i9')]],
                ['baseURL, a token', { baseURL: server.origin.replace('://', '://CBTK-j1k2l3@') }, '/status/404', ['authorization', `Basic ${b64('CBTK-j1k2l3:')}`], ['CBTK-j1k2l3', b64('CBTK-j1k2l3:')]],
                ['baseURL, a query', { baseURL: `${server.origin}/x?k=CBQY-m4n5o6` }, '/a', null, ['CBQY-m4n5o6']],
                ['proxy.auth', { proxy: { ...proxy, auth: { username: 'usr', password: 'CPPW-p7q8r9' } } }, url, ['proxy-authorization', `Basic ${b64('usr:CPPW-p7q8r9')}`], ['CPPW-p7q8r9', b64('usr:CPPW-p7q8r9')]],
                ['proxy.auth, a token', { proxy: { ...proxy, auth: { username: 'CPTK-s1t2u3', password: '' } } }, url, ['proxy-authorization', `Basic ${b64('CPTK-s1t2u3:')}`], ['CPTK-s1t2u3', b64('CPTK-s1t2u3:')]],
                ['proxy.auth, text', { proxy: { ...proxy, auth: 'usr:CPTX-v4w5:x6' } }, url, ['proxy-authorization', `Basic ${b64('usr:CPTX-v4w5:x6')}`], ['CPTX-v4w5:x6', b64('usr:CPTX-v4w5:x6')]],
                ['proxy.auth, text without ":"', { proxy: { ...proxy, auth: 'CPTN-y7z8a9' } }, url, ['proxy-authorization', `Basic ${b64('CPTN-y7z8a9')}`], ['CPTN-y7z8a9']],
                ['proxy.username', { proxy: { ...proxy, username: 'CPUN-b1c2d3' } }, url, ['proxy-authorization', `Basic ${b64('CPUN-b1c2d3:')}`], ['CPUN-b1c2d3']],
            ]
            for (let [title, set, u, sent, secrets] of cases) {
                let old = Object.keys(set).map((k) => [k, axios.defaults[k]])
                Object.assign(axios.defaults, set)
                try {
                    for (let maxRedirects of [5, 0]) {
                        server.requests.length = 0
                        let at = `${title}, maxRedirects ${maxRedirects}`
                        let r = await settle(WDwloadFile(u, path.join(fdOf('maskConfig'), 'abc.bin'), { maxRedirects }))
                        assert.strict.deepEqual([r.ok, r.err.response?.status, server.requests.length], [false, 404, 1], at)
                        if (sent !== null) {
                            assert.strict.deepEqual(server.requests[0].headers[sent[0]], sent[1], at) //請求確實採用
                        }
                        assertNoSecret(r.err, secrets, at)
                        r.err.response.data.resume()
                    }

                    //錯誤值不帶設定(攔截器拋錯)者, 其訊息內之同字亦遮
                    let id = axios.interceptors.request.use(() => {
                        throw new Error(secrets.map((v) => `[${v}]`).join(' '))
                    })
                    let r = null
                    try {
                        r = await settle(WDwloadFile(u, path.join(fdOf('maskConfig'), 'abc.bin')))
                    }
                    finally {
                        axios.interceptors.request.eject(id)
                    }
                    assert.strict.deepEqual(r.err.message, secrets.map(() => '[***]').join(' '), title)
                }
                finally {
                    for (let [k, v] of old) {
                        axios.defaults[k] = v
                    }
                }
            }
        })

        it('user info that an interceptor puts in the url, and default headers when the error carries no configuration, are masked', async function() {
            let id = axios.interceptors.request.use((config) => {
                config.url = config.url.replace('://', '://ITKN-e4f5g6@')
                return config
            })
            try {
                let basic = Buffer.from('ITKN-e4f5g6:').toString('base64')
                let err = await failIn('transfer', server.urls.mp4, `token [ITKN-e4f5g6] basic [${basic}]`)
                assert.strict.deepEqual(server.requests.map((v) => v.headers.authorization), [`Basic ${basic}`])
                assert.strict.deepEqual(err.message, 'token [***] basic [***]')
            }
            finally {
                axios.interceptors.request.eject(id)
            }

            axios.defaults.headers.common['X-Api-Key'] = 'DHCM-h7i8j9'
            axios.defaults.headers.get['X-Auth-Token'] = 'DHGT-k1l2m3'
            let id2 = axios.interceptors.request.use(() => {
                throw new Error('blocked [DHCM-h7i8j9] [DHGT-k1l2m3]')
            })
            try {
                let r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('maskDefHeaders'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.message], [false, 'blocked [***] [***]'])
            }
            finally {
                axios.interceptors.request.eject(id2)
                delete axios.defaults.headers.common['X-Api-Key']
                delete axios.defaults.headers.get['X-Auth-Token']
            }
        })

        it('credentials that an interceptor adds to the request (a header, auth, user info in the url) are masked in a status error', async function() {
            let url = server.urls.status(404)
            let basic = Buffer.from('IAUT-n4o5p6:').toString('base64')

            //[說明, 攔截器所加者, 伺服端應收到之標頭, 不得出現之值]
            let cases = [
                ['a header', (config) => config.headers.set('X-Session-Id', 'IHDR-k1l2m3'), ['x-session-id', 'IHDR-k1l2m3'], ['IHDR-k1l2m3']],
                ['auth', (config) => {
                    config.auth = { username: 'IAUT-n4o5p6', password: '' }
                }, ['authorization', `Basic ${basic}`], ['IAUT-n4o5p6', basic]],
                ['user info in the url', (config) => {
                    config.url = config.url.replace('://', '://IAUT-n4o5p6@')
                }, ['authorization', `Basic ${basic}`], ['IAUT-n4o5p6', basic]],
            ]
            for (let [title, set, sent, secrets] of cases) {
                server.requests.length = 0
                let id = axios.interceptors.request.use((config) => {
                    set(config)
                    return config
                })
                let r = null
                try {
                    r = await settle(WDwloadFile(url, path.join(fdOf('maskAdded'), 'abc.bin')))
                }
                finally {
                    axios.interceptors.request.eject(id)
                }
                assert.strict.deepEqual([r.ok, r.err.response?.status, server.requests.length], [false, 404, 1], title)
                assert.strict.deepEqual(server.requests[0].headers[sent[0]], sent[1], title)
                assertNoSecret(r.err, secrets, title)
                r.err.response.data.resume()
            }
        })

        it('when the credentials of the axios configuration cannot be derived, the rejection value is Error("***")', async function() {
            axios.defaults.auth = { username: 'usr', password: 'LONE-\u{d800}-n4o5p6' } //孤立之代理碼元: 組不出網址形式
            try {
                let r = await settle(WDwloadFile(server.urls.status(404), path.join(fdOf('maskAuthFail'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.constructor, r.err.message], [false, Error, '***'])
                assertNoSecret(r.err, ['n4o5p6'])
            }
            finally {
                delete axios.defaults.auth
            }
        })

        it('credential headers given as a number or a String object are masked, also inside Authorization and Cookie; one header that cannot be read does not leave the others unmasked', async function() {
            let id = axios.interceptors.request.use(() => {
                throw new Error('num [987654321] str [WSTR-q7r8s9] auth [WAUT-t1u2v3] cookie [WCKA-w4x5y6] list [WLST-z7a8b9]')
            })
            let want = 'num [***] str [***] auth [***] cookie [***] list [***]'
            let mk = () => ({
                'X-Api-Key': 987654321,
                'X-Auth-Token': new String('WSTR-q7r8s9'), //eslint-disable-line no-new-wrappers
                'Authorization': new String('Custom WAUT-t1u2v3'), //eslint-disable-line no-new-wrappers
                'Cookie': new String('a=1; b="WCKA-w4x5y6"'), //eslint-disable-line no-new-wrappers
                'X-Session-Id': ['x', 'WLST-z7a8b9'],
            })
            try {
                let r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('maskWrap'), 'abc.bin'), { headers: mk() }))
                assert.strict.deepEqual([r.ok, r.err.message], [false, want])
            }
            finally {
                axios.interceptors.request.eject(id)
            }

            //axios讀過一次之後才讀取失敗之標頭(以替身之axios.get代表已讀過), 列於最前
            let get = axios.get
            axios.get = async () => {
                throw new Error('num [987654321] str [WSTR-q7r8s9] auth [WAUT-t1u2v3] cookie [WCKA-w4x5y6] list [WLST-z7a8b9]')
            }
            try {
                let headers = Object.defineProperties({}, {
                    'X-Secret': {
                        enumerable: true,
                        get: () => {
                            throw new Error('unreadable')
                        },
                    },
                    ...Object.getOwnPropertyDescriptors(mk()),
                })
                let r = await settle(WDwloadFile(server.urls.mp4, path.join(fdOf('maskWrap'), 'abc.bin'), { headers }))
                assert.strict.deepEqual([r.ok, r.err.message], [false, want])
            }
            finally {
                axios.get = get
            }
        })

        it('user info of a url without a scheme that starts with spaces is masked as written, tab included', async function() {
            let id = axios.interceptors.request.use(() => {
                throw new Error('written [LSPW\t1a2b3c] sent [LSPW1a2b3c]')
            })
            try {
                for (let head of ['  ', ' \n\u0001 ']) {
                    let r = await settle(WDwloadFile(`${head}//usr:LSPW\t1a2b3c@localhost:80a/a.bin`, path.join(fdOf('maskLead'), 'abc.bin')))
                    assert.strict.deepEqual([r.ok, r.err.message], [false, 'written [***] sent [***]'])
                }
            }
            finally {
                axios.interceptors.request.eject(id)
            }
        })

        it('values after every "?" of the url are masked, in the query and in the fragment, also when encoded', async function() {
            //[說明, 網址之查詢段與片段, 不得出現之值, 仍留之字樣]
            let cases = [
                ['a query, and a "?" in the fragment', '?a=QRYA-1a2b#frag?z=FRGZ-3c4d&y=FRGY-5e6f', ['QRYA-1a2b', 'FRGZ-3c4d', 'FRGY-5e6f']],
                ['two "?" in the fragment', '#x?a=FRGA-7g8h?b=FRGB-9i0j', ['FRGA-7g8h', 'FRGB-9i0j']],
                ['two "?" in the query', '?a=QRYB-1k2l?b=QRYC-3m4n', ['QRYB-1k2l', 'QRYC-3m4n']],
                ['a value that contains "?" itself, each part too short to be masked alone', '?sig=q7?z9', ['q7?z9']],
                ['encoded, in the fragment', '?a=1#x?k=FRGE%2F5o6p', ['FRGE%2F5o6p', 'FRGE/5o6p']],
                ['two fragments', '#p?a=FRGC-7q8r#q?b=FRGD-9s0t', ['FRGC-7q8r', 'FRGD-9s0t']],
            ]
            for (let [title, tail, secrets] of cases) {
                let r = await settle(WDwloadFile(`${server.urls.status(404)}${tail}`, path.join(fdOf('queryFrag'), 'abc.bin')))
                assert.strict.deepEqual([r.ok, r.err.response.status], [false, 404], title)
                assertNoSecret(r.err, secrets, title)
                r.err.response.data.resume()

                let err = await failIn('transfer', `${server.urls.mp4}${tail}`, `${secrets.map((v) => `[${v}]`).join(' ')} [frag]`)
                assert.strict.deepEqual(err.message, `${secrets.map(() => '[***]').join(' ')} [frag]`, title)
            }
        })

        it('a URL with user info but no scheme is rejected with a fixed message before any request, even with an axios baseURL that would send it as a path', async function() {
            let msg = 'invalid url: must include a scheme such as "https://" when it contains user info'
            let host = new URL(server.origin).host
            let fd = fdOf('noScheme')
            axios.defaults.baseURL = server.origin
            try {
                let urls = [
                    `usr:${SEC.pass}@${host}/a.bin`,
                    `u_1:${SEC.pass}@${host}/a.bin`,
                    `usr:pa/${SEC.pass}@${host}/a.bin`,
                    ` \t usr:${SEC.pass}@${host}/a.bin`,
                    `u\nsr:${SEC.pass}@${host}/a.bin`,
                    `:${SEC.pass}@${host}/a.bin`,
                    `name.x+y-z:${SEC.pass}@${host}/a.bin`,
                    `usr:@${host}/a.bin`,
                ]
                for (let [i, url] of urls.entries()) {
                    let r = await settle(WDwloadFile(url, path.join(fd, 'abc.bin')))
                    assert.strict.deepEqual(r, { ok: false, err: msg }, `case ${i}`)
                }
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
                assert.ok(!fs.existsSync(fd), 'no folder should be created')

                //不含帳密段之相對路徑照舊送出
                for (let url of ['a@2x.png', 'dir/a:b@c', 'a.bin?t=12:00@x', 'a.bin#t=1:2@x']) {
                    let r = await settle(WDwloadFile(url, path.join(fd, 'abc.bin')))
                    assert.strict.deepEqual([r.ok, r.err.response?.status], [false, 404], url)
                    r.err.response.data.resume()
                }
                assert.strict.deepEqual(server.requests.length, 4)
            }
            finally {
                delete axios.defaults.baseURL
            }

            //有方案者不受此檢查
            for (let url of ['file:x:y@z', 'blob:x:y@z', 'ftp://u:pw1234@h/a', 'ws:\\\\u:pw1234@h/a', '  file:x:y@z', ' \n data:text/plain,x@y', 'localhost:80/a.bin']) {
                let r = await settle(WDwloadFile(url, path.join(fd, 'abc.bin')))
                assert.ok(r.ok === false && r.err !== msg, `${url}: ${String(r.err?.message ?? r.err)}`)
            }
            let fpData = path.join(fd, 'data.txt')
            await dl('data:text/plain,x:y@z', fpData)
            assert.strict.deepEqual(fs.readFileSync(fpData, 'utf8'), 'x:y@z')
            let u = new URL(server.urls.mp4)
            u.username = 'usr'
            u.password = 'pw1234'
            let fpHttp = path.join(fd, 'http.bin')
            //大寫方案、開頭空白、方案內之換行: URL解析器皆照常認得, 不屬漏寫方案
            for (let url of [u.href.replace('http://', 'HTTP://'), `  \t${u.href}`, u.href.replace('http://', 'ht\ntp://')]) {
                fs.rmSync(fpHttp, { force: true })
                await dl(url, fpHttp)
                assert.strict.deepEqual(sha256(fs.readFileSync(fpHttp)), SAMPLE.sha256, JSON.stringify(url))
            }
        })

        it('when the credentials of the url cannot be derived, the rejection value is Error("***") instead of the original error, and the response body is released', async function() {
            let URLReal = globalThis.URL
            class URLFail extends URLReal {
                constructor(input, base) {
                    if (String(input).includes('wdf.invalid')) {
                        throw Object.assign(new TypeError('Invalid URL'), { input: `http://${SEC.user}:${SEC.pass}@wdf.invalid` })
                    }
                    super(input, base)
                }
            }
            let data = null
            let id = axios.interceptors.response.use(null, (err) => {
                data = err.response.data
                assert.ok(data.destroyed === false)
                return Promise.reject(err)
            })
            let r = null
            let r2 = null
            let logs = []
            globalThis.URL = URLFail
            try {
                r = await settle(WDwloadFile(`${server.urls.status(404)}?sig=${SEC.query}`, path.join(fdOf('secretsFail'), 'abc.bin'), { headers: headers() }))

                //錯誤值之回應讀取即拋錯者亦同
                r2 = await failWrite(server.urls.mp4, path.join(fdOf('secretsFail'), 'abc.bin'), Object.defineProperty(new Error(`Bearer ${SEC.bearer}`), 'response', {
                    get: () => {
                        throw new Error(`Bearer ${SEC.bearer}`)
                    },
                }))

                //funProg之錯誤印出時亦同: 只有固定字樣
                await dl(server.urls.mp4, path.join(fdOf('secretsFail'), 'abc.bin'), {
                    funLog: (...args) => logs.push(args),
                    funProg: () => {
                        throw new Error(`Bearer ${SEC.bearer}`)
                    },
                })
            }
            finally {
                globalThis.URL = URLReal
                axios.interceptors.response.eject(id)
            }
            for (let v of [r, r2]) {
                assert.strict.deepEqual([v.ok, v.err.constructor, v.err.message], [false, Error, '***'])
                assertNoSecret(v.err, [...SENT, SEC.pass])
            }
            assert.ok(data !== null && data.destroyed === true, 'the response body should be released')
            assert.strict.deepEqual(logs.map((v) => v[2]), ['(unprintable)'])
        })

        it('response headers given by a custom adapter as a WHATWG Headers object reach the masking as AxiosHeaders: every Set-Cookie is masked', async function() {
            let adapter = axios.defaults.adapter
            axios.defaults.adapter = async (config) => {
                let h = new Headers()
                h.append('set-cookie', 'a=WHAT-Oo3344; Path=/')
                h.append('set-cookie', 'b=WHAT-Pp5566')
                let response = { status: 403, statusText: 'Forbidden', headers: h, config, request: {}, data: Readable.from(['x']) }
                throw new axios.AxiosError('rejected with WHAT-Oo3344 and WHAT-Pp5566', 'ERR_BAD_REQUEST', config, {}, response)
            }
            let r = null
            try {
                r = await settle(WDwloadFile('http://127.0.0.1/a.bin', path.join(fdOf('webHeaders'), 'abc.bin')))
            }
            finally {
                axios.defaults.adapter = adapter
            }
            assert.strict.deepEqual([r.ok, r.err.message], [false, 'rejected with *** and ***'])
            assertNoSecret(r.err, ['WHAT-Oo3344', 'WHAT-Pp5566'])
        })

    })


    describe('status and redirects (§2)', function() {

        it('maxRedirects 0: a redirect response is rejected (not saved as the file), existing file intact', async function() {
            let url = server.urls.redirect
            let fp = mkOld('redirect0')
            let r = await settle(WDwloadFile(url, fp, { maxRedirects: 0 }))
            assert.strict.deepEqual(r.ok, false)
            assert.strict.deepEqual(r.err.response.status, 302)
            assert.strict.deepEqual(r.err.response.headers['location'], SAMPLE.path)
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
            assert.strict.deepEqual(server.requests.map(v => `${v.method} ${v.url} ${v.status}`), ['GET /redirect/aigen.mp4 302'])
        })

        it('redirects are followed by default, and the saved file is the final response', async function() {
            let url = server.urls.redirect
            let fp = path.join(fdOf('redirect'), 'abc.bin')
            let { r, calls } = await run(url, fp)
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)

            //轉址後之回應帶content-length: 進度為有限總量
            assert.strict.deepEqual(calls[0][2], SAMPLE.size)
            assert.strict.deepEqual(calls[calls.length - 1], [100, SAMPLE.size, SAMPLE.size])
            assert.strict.deepEqual(server.requests.map(v => `${v.method} ${v.url} ${v.status}`), ['GET /redirect/aigen.mp4 302', 'GET /video/aigen.mp4 200'])
        })

        it('maxRedirects default is 5: 5 redirects succeed, 6 fail; maxRedirects 6 allows 6', async function() {
            let fp = path.join(fdOf('hops'), 'abc.bin')
            let url = server.urls.hop(5)
            assert.strict.deepEqual(await dl(url, fp), 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)

            fs.rmSync(fp)
            let url6 = server.urls.hop(6)
            let r = await settle(WDwloadFile(url6, fp))
            assert.strict.deepEqual(r.ok, false)
            assert.ok(/redirect/i.test(r.err.message), `message=${r.err.message}`)
            assert.ok(!fs.existsSync(fp))

            assert.strict.deepEqual(await dl(url6, fp, { maxRedirects: 6 }), 'ok')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
        })

        it('only 2xx responses are saved: 299 is saved; 300, 304, 404, 500 are rejected and nothing is written', async function() {
            let fp = mkOld('status')

            //2xx: 存下(本文為'status <碼>')
            let url = server.urls.status(299)
            assert.strict.deepEqual(await dl(url, fp), 'ok')
            assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'status 299')
            fs.writeFileSync(fp, OLD)

            //非2xx: reject, 原檔不動
            for (let code of [300, 304, 404, 500]) {
                let urlBad = server.urls.status(code)
                let r = await settle(WDwloadFile(urlBad, fp))
                assert.strict.deepEqual(r.ok, false, `status ${code}`)
                assert.strict.deepEqual(r.err.response.status, code)
                assertOld(fp, `status ${code}`)
                assert.strict.deepEqual(names(fp), ['abc.bin'], `status ${code}`)
            }
        })

    })


    describe('progress is throttled (規則帳本R4)', function() {

        it('reports come at once, then one per 1000 ms with the latest counts, and nothing follows the final report', async function() {

            //until, 以真實時鐘設上限之輪詢(setTimeout與Date已換為假時鐘)
            let until = async (cond, what) => {
                let t0 = performance.now()
                while (!cond()) {
                    assert.ok(performance.now() - t0 < 10000, `timeout waiting for: ${what}`)
                    await new Promise((resolve) => setImmediate(resolve))
                }
            }

            let res = null
            let srv = http.createServer((_req, r) => {
                res = r
                res.writeHead(200, { 'Content-Length': 8 })
                res.write('ab')
            })
            let port = await listenPort(srv)
            let fp = path.join(fdOf('throttle'), 'abc.bin')
            let calls = []
            let funProg = (...args) => {
                calls.push(args)
            }

            //saved, 暫存檔已寫入之位元組數: 已寫入者必已計數並交給節流
            let saved = () => names(fp).reduce((n, name) => n + fs.statSync(path.join(path.dirname(fp), name)).size, 0)

            mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
            try {
                let pm = settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin`, fp, { funProg }))
                await until(() => calls.length >= 1, 'the first report')
                assert.strict.deepEqual(calls, [[24.75, 2, 8]])

                //1000毫秒內之後續各塊不立即回報, 滿1000毫秒才以最新之計數回報1次
                res.write('c')
                await until(() => saved() === 3, 'the 2nd piece')
                res.write('d')
                await until(() => saved() === 4, 'the 3rd piece')
                mock.timers.tick(999)
                assert.strict.deepEqual(calls.length, 1)
                mock.timers.tick(1)
                assert.strict.deepEqual(calls.slice(1), [[49.5, 4, 8]])

                //最後一塊之回報仍在等候時下載完成: 先送出該回報(取代fp之前)再回報完成, 其後不再有回報
                mock.timers.tick(1000)
                res.write('ef')
                await until(() => calls.length >= 3, 'the report of the 4th piece')
                res.end('gh')
                assert.strict.deepEqual(await pm, { ok: true, value: 'ok' })
                mock.timers.tick(5000)
                assert.strict.deepEqual(calls.slice(2), [[74.25, 6, 8], [99, 8, 8], [100, 8, 8]])
            }
            finally {
                mock.timers.reset()
                await closeSrv(srv)
            }
        })

    })


    describe('no progress report after a failure (§2)', function() {

        it('a response whose destroy() throws: the own error is rejected, the temporary file is removed and the other step still runs', async function() {
            for (let bad of ['request', 'data']) {
                let steps = []
                let body = new Readable({ read() {} })
                body.push('partial')
                let org = body.destroy
                let request = {
                    destroy() {
                        steps.push('request')
                        if (bad === 'request') {
                            throw new Error('request cleanup failed')
                        }
                    },
                }
                let fp = mkOld(`destroyThrows-${bad}`)
                let old = axios.defaults.adapter
                axios.defaults.adapter = async (config) => ({ data: body, status: 200, statusText: 'OK', headers: {}, config, request })
                try {
                    let pm = settle(WDwloadFile('http://127.0.0.1:1/a.bin', fp, {
                        funProg: () => {

                            //收到第1塊後傳輸中斷; 其後由本套件呼叫之destroy()才換為會拋錯者
                            setImmediate(() => {
                                org.call(body, new Error('transfer interrupted'))
                                body.destroy = () => {
                                    steps.push('data')
                                    if (bad === 'data') {
                                        throw new Error('data cleanup failed')
                                    }
                                }
                            })
                        },
                    }))
                    let r = await pm
                    assert.strict.deepEqual([r.ok, r.err?.message], [false, 'transfer interrupted'], bad)
                }
                finally {
                    axios.defaults.adapter = old
                    body.destroy = org
                }
                assert.strict.deepEqual(steps, ['data', 'request'], bad)
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'], bad)
            }
        })

        it('the throttled trailing call is cancelled when the download fails', async function() {
            let url = server.urls.cut
            let fp = path.join(fdOf('trailing'), 'abc.bin')
            let calls = []
            let funProg = (prog, nn, na) => {
                calls.push([prog, nn, na])
            }
            let r = await settle(WDwloadFile(url, fp, { funProg }))
            assert.strict.deepEqual(r.ok, false)

            //失敗時至少已回報第1塊(throttle之leading), 其後各塊間隔CUT.pieceGapMs, 尾端呼叫已排程(修前於約1秒內補發)
            let n = calls.length
            assert.ok(n >= 1, 'the leading call should have been made')
            assert.ok(CUT.pieces >= 2)

            //否定斷言: 觀察窗大於throttle之1秒, 其間不得再有回報
            await new Promise((resolve) => setTimeout(resolve, 1200))
            assert.strict.deepEqual(calls.length, n, `funProg was called ${calls.length - n} more time(s) after the failure`)
        })

    })


    describe('opt.signal cancels the download (規則帳本R5)', function() {

        //listeners, signal上尚未移除之中止監聽數
        let listeners = (signal) => getEventListeners(signal, 'abort').length

        //within, 等Promise落定至多3秒(未取消者不懸置到測試逾時)
        let within = (pm, late) => {
            let t = null
            return Promise.race([pm, new Promise((resolve) => {
                t = setTimeout(() => resolve(late), 3000)
            })]).finally(() => clearTimeout(t))
        }

        //eachAdapter, 兩種adapter各跑一次
        async function eachAdapter(fun) {
            for (let adapter of ['http', 'fetch']) {
                let old = axios.defaults.adapter
                axios.defaults.adapter = adapter
                try {
                    await fun(adapter)
                }
                finally {
                    axios.defaults.adapter = old
                }
            }
        }

        it('aborted before the call: rejects with signal.reason, no request, no folder', async function() {
            let ac = new AbortController()
            let reason = new Error('no longer needed')
            ac.abort(reason)
            let fd = fdOf('signalBefore')
            let r = await settle(WDwloadFile(server.urls.bytes(1), path.join(fd, 'sub', 'abc.bin'), { signal: ac.signal }))
            assert.ok(r.ok === false && r.err === reason, 'the reason itself')
            assert.strict.deepEqual(server.requests.length, 0)
            assert.strict.deepEqual(fs.existsSync(fd), false)
        })

        it('aborted while waiting for the response: rejects with signal.reason, the connection is released, nothing is written', async function() {
            await eachAdapter(async (adapter) => {
                let closed = null
                let got = null
                let pmGot = new Promise((resolve) => {
                    got = resolve
                })
                let pmClosed = new Promise((resolve) => {
                    closed = resolve
                })
                let srv = http.createServer((req) => {
                    req.socket.once('close', () => closed(true))
                    got()
                })
                let port = await listenPort(srv)
                try {
                    let fp = mkOld(`signalWait-${adapter}`)
                    let ac = new AbortController()
                    let pm = settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin`, fp, { signal: ac.signal }))
                    await pmGot
                    ac.abort()
                    let r = await within(pm, { ok: null })
                    assert.ok(r.ok === false && r.err === ac.signal.reason && r.err.name === 'AbortError', `${adapter}: ${r.err?.name}`)
                    assert.strict.deepEqual(await within(pmClosed, false), true, `${adapter}: the connection should be closed`)
                    assertOld(fp)
                    assert.strict.deepEqual(names(fp), ['abc.bin'])
                    assert.strict.deepEqual(listeners(ac.signal), 0, `${adapter}: no listener is left on the signal`)
                }
                finally {
                    await closeSrv(srv)
                }
            })
        })

        it('aborted while downloading: rejects with signal.reason, the existing file stays, no temp file, no later report, the connection is released', async function() {
            await eachAdapter(async (adapter) => {
                let fp = mkOld(`signalMid-${adapter}`)
                let gate = server.armGate()
                let ac = new AbortController()
                let calls = []
                let pm = settle(WDwloadFile(server.urls.gate, fp, { signal: ac.signal, funProg: (...args) => calls.push(args) }))
                try {
                    await atGate(gate, pm)
                    await whilePending(pm, () => calls.length > 0 && names(fp).length === 2, 'the first report and the temporary file')
                    ac.abort('stop')
                    let r = await within(pm, { ok: null })
                    assert.strict.deepEqual(r, { ok: false, err: 'stop' }, adapter)
                    assert.strict.deepEqual(await within(gate.closed.then(() => true), false), true, `${adapter}: the connection should be closed`)
                }
                finally {
                    gate.release()
                }
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])
                assert.strict.deepEqual(listeners(ac.signal), 0, `${adapter}: no listener is left on the signal`)

                //否定斷言: 觀察窗大於節流之1秒, 其間不得再有回報
                let n = calls.length
                await new Promise((resolve) => setTimeout(resolve, 1200))
                assert.strict.deepEqual(calls.length, n, `${adapter}: funProg was called after the cancellation`)
            })
        })

        it('aborted from funProg: cancelled as long as fp has not been replaced, even when all bytes have arrived; without effect in the final report', async function() {
            await eachAdapter(async (adapter) => {

                //只有1塊之小檔: 第1次回報時全部位元組皆已收到
                let fp = mkOld(`signalFun-${adapter}`)
                let ac = new AbortController()
                let calls = []
                let funProg = (...args) => {
                    calls.push(args)
                    ac.abort('enough')
                }
                let r = await settle(WDwloadFile(server.urls.bytes(1), fp, { signal: ac.signal, funProg }))
                assert.strict.deepEqual(r, { ok: false, err: 'enough' }, adapter)
                assert.strict.deepEqual(calls.length, 1, 'no final report')
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])

                //最後一次回報時fp已被取代
                let ac2 = new AbortController()
                let fp2 = mkOld(`signalEnd-${adapter}`)
                let r2 = await settle(WDwloadFile(server.urls.mp4, fp2, {
                    signal: ac2.signal,
                    funProg: (prog) => {
                        if (prog === 100) {
                            ac2.abort('too late')
                        }
                    },
                }))
                assert.strict.deepEqual(r2, { ok: true, value: 'ok' }, adapter)
                assert.strict.deepEqual(sha256(fs.readFileSync(fp2)), SAMPLE.sha256)
            })
        })

        it('an axios adapter that does not look at the signal: the download is cancelled all the same', async function() {
            let body = new Readable({ read() {} })
            body.push('first piece')
            let fp = mkOld('signalAdapter')
            let ac = new AbortController()
            let calls = []
            let old = axios.defaults.adapter
            axios.defaults.adapter = async (config) => ({ data: body, status: 200, statusText: 'OK', headers: {}, config, request: {} })
            try {
                let pm = settle(WDwloadFile('http://127.0.0.1:1/a.bin', fp, { signal: ac.signal, funProg: (...args) => calls.push(args) }))
                await whilePending(pm, () => calls.length > 0, 'the first report')
                ac.abort('stop')
                assert.strict.deepEqual(await within(pm, { ok: null }), { ok: false, err: 'stop' })
            }
            finally {
                axios.defaults.adapter = old
                body.destroy()
            }
            assert.ok(body.destroyed)
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
            assert.strict.deepEqual(listeners(ac.signal), 0)
        })

        it('the report held back by the throttle comes before fp is replaced: aborted in it, or between the last byte and the replacement, the old file is kept', async function() {

            //runBy, 以自訂adapter給回應本體(各塊於1秒內傳完)
            let runBy = async (name, pieces, ac, funProg) => {
                let fp = mkOld(name)
                let old = axios.defaults.adapter
                axios.defaults.adapter = async (config) => ({ data: Readable.from(pieces.map((s) => Buffer.from(s))), status: 200, statusText: 'OK', headers: {}, config, request: {} })
                try {
                    return { fp, r: await settle(WDwloadFile('http://127.0.0.1:1/a.bin', fp, { signal: ac.signal, funProg })) }
                }
                finally {
                    axios.defaults.adapter = old
                }
            }

            //大小限制(README之範例): 逾限之塊落在節流期間, 仍於取代fp之前回報
            for (let [limit, bOver] of [[2, true], [3, false]]) {
                let ac = new AbortController()
                let calls = []
                let { fp, r } = await runBy(`signalLimit-${limit}`, ['a', 'bc'], ac, (prog, nn) => {
                    calls.push([prog, nn])
                    if (nn > limit) {
                        ac.abort('too large')
                    }
                })
                if (bOver) {
                    assert.strict.deepEqual([r, calls], [{ ok: false, err: 'too large' }, [[0, 1], [0, 3]]])
                    assertOld(fp)
                }
                else {
                    assert.strict.deepEqual([r, calls], [{ ok: true, value: 'ok' }, [[0, 1], [0, 3], [100, 3]]])
                    assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'abc')
                }
                assert.strict.deepEqual(names(fp), ['abc.bin'])
                assert.strict.deepEqual(listeners(ac.signal), 0)
            }

            //各塊皆已寫入(pipeline已完成, 其後不再理會signal)而尚未取代fp時中止: 以替身使中止恰排在完成之後
            let { pipeline } = streams
            let ac = new AbortController()
            let n = 0
            streams.pipeline = (...args) => {
                let pm = pipeline(...args)
                pm.then(() => {
                    n++
                    ac.abort('stop')
                }, () => {})
                return pm
            }
            syncBuiltinESMExports()
            try {
                let { fp, r } = await runBy('signalGap', ['new'], ac)
                assert.strict.deepEqual([n, r], [1, { ok: false, err: 'stop' }])
                assertOld(fp)
                assert.strict.deepEqual(names(fp), ['abc.bin'])
            }
            finally {
                streams.pipeline = pipeline
                syncBuiltinESMExports()
            }
        })

        it('a signal shared by several downloads: one abort cancels those still running, a finished one keeps its file, no listener is left', async function() {
            let ac = new AbortController()
            let fpDone = path.join(fdOf('signalShared'), 'done.bin')
            assert.strict.deepEqual(await dl(server.urls.mp4, fpDone, { signal: ac.signal }), 'ok')
            assert.strict.deepEqual(listeners(ac.signal), 0, 'no listener is left after a success')

            let r0 = await settle(WDwloadFile(server.urls.cut, mkOld('signalCut'), { signal: ac.signal }))
            assert.ok(r0.ok === false && r0.err !== undefined && !ac.signal.aborted, 'a failure for another reason keeps its own error')
            assert.strict.deepEqual(r0.err.code, 'ECONNRESET')
            assert.strict.deepEqual(listeners(ac.signal), 0, 'no listener is left after a failure')

            let gate = server.armGate()
            let fpRun = mkOld('signalRun')
            let pm = settle(WDwloadFile(server.urls.gate, fpRun, { signal: ac.signal }))
            try {
                await atGate(gate, pm)
                ac.abort('all')
                assert.strict.deepEqual(await within(pm, { ok: null }), { ok: false, err: 'all' })
            }
            finally {
                gate.release()
            }
            assertOld(fpRun)
            assert.strict.deepEqual(sha256(fs.readFileSync(fpDone)), SAMPLE.sha256)
            assert.strict.deepEqual(listeners(ac.signal), 0, 'no listener is left after the last abort')
        })

        it('a 404 whose connection stays open: aborted at that moment, rejects with signal.reason and the response and the connection are released; not aborted, the body is still readable', async function() {
            await eachAdapter(async (adapter) => {
                for (let abort of [true, false]) {
                    let name = `${adapter}, ${abort ? 'aborted' : 'not aborted'}`

                    //回404並送出前段後保持連線開啟
                    let closed = null
                    let pmClosed = new Promise((resolve) => {
                        closed = resolve
                    })
                    let bClosed = false
                    let resSrv = null
                    let srv = http.createServer((req, res) => {
                        resSrv = res
                        req.socket.once('close', () => {
                            bClosed = true
                            closed(true)
                        })
                        res.writeHead(404, { 'Content-Type': 'text/plain' })
                        res.write('not found')
                    })
                    let port = await listenPort(srv)

                    //攔截器: 取得axios拒絕時所帶之回應本體, 並於此刻中止(axios已不再理會signal, 本函數尚未收到該拒絕)
                    let ac = new AbortController()
                    let reason = new Error('no longer needed')
                    let data = null
                    let id = axios.interceptors.response.use(null, (err) => {
                        data = err.response.data
                        if (abort) {
                            ac.abort(reason)
                        }
                        return Promise.reject(err)
                    })
                    try {
                        let fp = mkOld(`signal404-${adapter}-${abort}`)
                        let r = await within(settle(WDwloadFile(`http://127.0.0.1:${port}/a.bin`, fp, { signal: ac.signal })), { ok: null })
                        assert.strict.deepEqual(r.ok, false, name)
                        if (abort) {
                            assert.ok(r.err === reason, `${name}: the reason itself`)
                            if (adapter === 'http') {
                                assert.strict.deepEqual(data.destroyed, true, `${name}: the response should be destroyed`)
                            }
                            else {
                                let v = await within(data.getReader().read(), { done: null })
                                assert.strict.deepEqual(v.done, true, `${name}: the response should be cancelled`)
                            }
                        }
                        else {
                            assert.strict.deepEqual([r.err.response.status, bClosed], [404, false], name)
                            let body = r.err.response.data
                            if (adapter === 'http') {
                                let chunk = await within(new Promise((resolve) => body.once('data', resolve)), '')
                                assert.strict.deepEqual(String(chunk), 'not found', name)
                                body.destroy()
                            }
                            else {
                                let reader = body.getReader()
                                let v = await within(reader.read(), { value: '' })
                                assert.strict.deepEqual(Buffer.from(v.value).toString(), 'not found', name)
                                reader.cancel().catch(() => {})
                            }
                        }

                        //fetch adapter另包一層串流: 正等待下一塊時取消者, 至伺服端再送資料才關閉連線(axios之trackStream)
                        if (adapter === 'fetch') {
                            resSrv.write('more')
                        }
                        assert.strict.deepEqual(await within(pmClosed, false), true, `${name}: the connection should be closed`)
                        assert.strict.deepEqual(listeners(ac.signal), 0, `${name}: no listener is left on the signal`)
                        assertOld(fp)
                        assert.strict.deepEqual(names(fp), ['abc.bin'], name)
                    }
                    finally {
                        axios.interceptors.response.eject(id)
                        await closeSrv(srv)
                    }
                }
            })
        })

        it('a rejection without a response, or whose response cannot be read, while aborted: still rejects with signal.reason', async function() {
            let bad = Object.defineProperty(new Error('x'), 'response', {
                get: () => {
                    throw new Error('getter throws')
                },
            })
            for (let v of [undefined, null, 'x', new Error('x'), { response: null }, bad]) {
                let ac = new AbortController()
                let reason = new Error('no longer needed')
                let old = axios.defaults.adapter
                axios.defaults.adapter = async () => {
                    throw new Error('no connection')
                }

                //由攔截器中止並拋出: 於adapter內中止者, axios改以自己之取消錯誤拒絕, 走不到此處
                let n = 0
                let id = axios.interceptors.response.use(null, () => {
                    n++
                    ac.abort(reason)
                    throw v
                })
                try {
                    let fp = mkOld('signalNoRes')
                    let r = await settle(WDwloadFile('http://127.0.0.1:1/a.bin', fp, { signal: ac.signal }))
                    assert.ok(r.ok === false && r.err === reason, 'the reason itself')
                    assert.strict.deepEqual(n, 1)
                    assertOld(fp)
                }
                finally {
                    axios.interceptors.response.eject(id)
                    axios.defaults.adapter = old
                }
            }
        })

        it('without opt.signal the signal of axios.defaults applies; with opt.signal it does not', async function() {
            await eachAdapter(async (adapter) => {
                let ac = new AbortController()
                axios.defaults.signal = ac.signal
                try {
                    for (let opt of [undefined, {}, { signal: undefined }, { signal: null }]) {
                        assert.strict.deepEqual(await dl(server.urls.mp4, path.join(fdOf('signalDef'), 'abc.bin'), opt), 'ok', adapter)
                    }

                    //下載期間中止
                    let fp = mkOld(`signalDefMid-${adapter}`)
                    let gate = server.armGate()
                    let pm = settle(WDwloadFile(server.urls.gate, fp))
                    try {
                        await atGate(gate, pm)
                        ac.abort()
                        let r = await within(pm, { ok: null })
                        assert.strict.deepEqual(r.ok, false, `${adapter}: the download should be cancelled`)
                        assert.strict.deepEqual(await within(gate.closed.then(() => true), false), true, `${adapter}: the connection should be closed`)
                    }
                    finally {
                        gate.release()
                    }
                    assertOld(fp)
                    assert.strict.deepEqual(names(fp), ['abc.bin'])

                    //已中止: 不發出請求
                    server.requests.length = 0
                    let r2 = await settle(WDwloadFile(server.urls.bytes(1), fp))
                    assert.strict.deepEqual([r2.ok, axios.isCancel(r2.err) || r2.err?.code === 'ERR_CANCELED', server.requests.length], [false, true, 0], adapter)
                    assertOld(fp)

                    //給opt.signal者以其為準
                    let ac2 = new AbortController()
                    assert.strict.deepEqual(await dl(server.urls.bytes(1), path.join(fdOf('signalOwn'), 'abc.bin'), { signal: ac2.signal }), 'ok', adapter)
                }
                finally {
                    delete axios.defaults.signal
                }
            })
        })

        it('a value that is not an AbortSignal is rejected before any request; undefined and null are not given', async function() {
            let bads = [new AbortController(), {}, { aborted: false, addEventListener() {} }, 'x', 5, true, false, 0, '', [], () => {}]
            for (let v of bads) {
                let fd = fdOf('signalBad')
                let r = await settle(WDwloadFile(server.urls.bytes(1), path.join(fd, 'abc.bin'), { signal: v }))
                assert.strict.deepEqual(r, { ok: false, err: 'invalid opt.signal: must be an AbortSignal' }, util.inspect(v))
                assert.strict.deepEqual(fs.existsSync(fd), false)
            }
            let opt = Object.defineProperty({}, 'signal', {
                enumerable: true,
                get: () => {
                    throw new Error('getter throws')
                },
            })
            let r = await settle(WDwloadFile(server.urls.bytes(1), path.join(fdOf('signalBad'), 'abc.bin'), opt))
            assert.strict.deepEqual(r, { ok: false, err: 'invalid opt.signal: must be an AbortSignal' })
            assert.strict.deepEqual(server.requests.length, 0)
            for (let v of [undefined, null]) {
                assert.strict.deepEqual(await dl(server.urls.bytes(1), path.join(fdOf('signalNone'), 'abc.bin'), { signal: v }), 'ok')
            }
        })

    })


    describe('opt is read through getOptReader (DF1)', function() {

        //capture, 暫時包裝axios.get, 記錄WDwloadFile交給axios之設定(其餘照舊)
        async function capture(opt) {
            let seen = []
            let get = axios.get
            axios.get = function(u, cfg) {
                seen.push(cfg)
                return get.call(axios, u, cfg)
            }
            let url = server.urls.bytes(1)
            let fp = path.join(fdOf('opt'), 'abc.bin')
            try {
                await dl(url, fp, opt)
            }
            finally {
                axios.get = get
            }
            assert.strict.deepEqual(seen.length, 1)
            return seen[0]
        }

        it('defaults: timeout 5 minutes, 5 redirects, empty headers, stream, 2xx only', async function() {
            let cfg = await capture()
            assert.strict.deepEqual(cfg.timeout, 300000)
            assert.strict.deepEqual(cfg.maxRedirects, 5)
            assert.strict.deepEqual(cfg.headers, {})
            assert.strict.deepEqual(cfg.responseType, 'stream')
            assert.strict.deepEqual([199, 200, 299, 300, 399, 400].map(cfg.validateStatus), [false, true, true, false, false, false])
        })

        it('signal is handed to axios only when it is given', async function() {
            for (let opt of [undefined, {}, { signal: undefined }, { signal: null }]) {
                assert.strict.deepEqual('signal' in (await capture(opt)), false)
            }
            let ac = new AbortController()
            assert.ok((await capture({ signal: ac.signal })).signal === ac.signal)
        })

        it('valid values are used (numeric strings are converted)', async function() {
            let cfg = await capture({ timeout: 1234, maxRedirects: 2, headers: { 'X-Test': 'abc' } })
            assert.strict.deepEqual([cfg.timeout, cfg.maxRedirects, cfg.headers], [1234, 2, { 'X-Test': 'abc' }])

            let cfg2 = await capture({ timeout: '2000', maxRedirects: '3' })
            assert.strict.deepEqual([cfg2.timeout, cfg2.maxRedirects], [2000, 3])

            //0為有效值: 0不逾時、0不跟隨轉址; 上限2147483647
            let cfg3 = await capture({ timeout: 0, maxRedirects: 0 })
            assert.strict.deepEqual([cfg3.timeout, cfg3.maxRedirects], [0, 0])
            let cfg4 = await capture({ timeout: 2147483647 })
            assert.strict.deepEqual(cfg4.timeout, 2147483647)
        })

        it('headers accepts an AxiosHeaders instance (not only a plain object)', async function() {
            let headers = new axios.AxiosHeaders({ 'X-Test': 'abc' })
            let cfg = await capture({ headers })
            assert.ok(cfg.headers === headers, 'the AxiosHeaders instance should be passed through')

            //e2e: 兩種形式之標頭皆送達伺服端
            let url = server.urls.bytes(1)
            let fp = path.join(fdOf('headers'), 'abc.bin')
            server.requests.length = 0
            await dl(url, fp, { headers })
            await dl(url, fp, { headers: { 'X-Plain': 'p1' } })
            assert.strict.deepEqual(server.requests.map(v => [v.headers['x-test'], v.headers['x-plain']]), [['abc', undefined], [undefined, 'p1']])
        })

        it('headers accepts an AxiosHeaders instance made by another axios copy (recognized by its brand, as axios does)', async function() {

            //其他axios副本(版本不同或重複安裝)之AxiosHeaders: 非本axios之實例, 標籤為'AxiosHeaders'
            class OtherAxiosHeaders {
                get [Symbol.toStringTag]() {
                    return 'AxiosHeaders'
                }
            }
            let headers = new OtherAxiosHeaders()
            let cfg = await capture({ headers })
            assert.ok(cfg.headers === headers, 'the instance should be passed through')
        })

        it('invalid values are treated as not given (defaults), without throwing', async function() {
            let badTimeout = ['abc', '', -1, 2147483648, Infinity, NaN, true, [], {}, null, '1e400']
            for (let v of badTimeout) {
                let cfg = await capture({ timeout: v })
                assert.strict.deepEqual(cfg.timeout, 300000, `timeout=${String(v)}`)
            }
            let badRedirects = [1.5, -1, 'x', '', true, [], {}, null, Infinity, NaN]
            for (let v of badRedirects) {
                let cfg = await capture({ maxRedirects: v })
                assert.strict.deepEqual(cfg.maxRedirects, 5, `maxRedirects=${String(v)}`)
            }
            class OtherTag {
                get [Symbol.toStringTag]() {
                    return 'Other'
                }
            }
            let badHeaders = [['array', []], ['string', 'x'], ['number', 5], ['boolean', true], ['Date', new Date()], ['Map', new Map()], ['class instance', new (class H {})()], ['class instance with another tag', new OtherTag()]]
            for (let [title, v] of badHeaders) {
                let cfg = await capture({ headers: v })
                assert.strict.deepEqual(cfg.headers, {}, `headers=${title}`)
            }

            //funProg非函數: 視為未給(下載照常完成, 不拋錯)
            for (let v of ['x', 5, {}, true]) {
                let cfg = await capture({ funProg: v })
                assert.strict.deepEqual(cfg.timeout, 300000)
            }
        })

        it('opt that is not a plain object (or unreadable) is treated as not given', async function() {
            let revoked = Proxy.revocable({}, {})
            revoked.revoke()
            let hostile = {
                get timeout() {
                    throw new Error('getter throws')
                },
                maxRedirects: 2,
            }
            let inherited = Object.create({ timeout: 1234, maxRedirects: 2 })
            class Opt {
                constructor() {
                    this.timeout = 1234
                }
            }
            let kinds = [
                ['null', null],
                ['undefined', undefined],
                ['array', []],
                ['number', 5],
                ['string', 'x'],
                ['function', () => {}],
                ['class instance', new Opt()],
                ['inherited keys', inherited],
                ['revoked proxy', revoked.proxy],
                ['Map', new Map()],
            ]
            for (let [title, opt] of kinds) {
                let cfg = await capture(opt)
                assert.strict.deepEqual([cfg.timeout, cfg.maxRedirects], [300000, 5], `opt=${title}`)
            }

            //一般物件之某鍵讀取拋錯: 只該鍵取預設, 其餘鍵照常
            let cfg = await capture(hostile)
            assert.strict.deepEqual([cfg.timeout, cfg.maxRedirects], [300000, 2])

            //原型為null之物件亦為一般物件, 照常讀取其自有鍵
            let cfg2 = await capture(Object.assign(Object.create(null), { maxRedirects: 3 }))
            assert.strict.deepEqual(cfg2.maxRedirects, 3)
        })

        it('each key of opt is read once, before the request, and debug and funLog are read after all the others', async function() {
            for (let debug of [true, undefined]) {
                let reads = []
                let vs = {
                    funLog: () => {},
                    debug,
                    signal: new AbortController().signal,
                    headers: {},
                    maxRedirects: 5,
                    timeout: 1000,
                    funProg: () => {
                        throw new Error('progress failed')
                    },
                }
                let opt = {}
                for (let [k, v] of Object.entries(vs)) {
                    Object.defineProperty(opt, k, {
                        enumerable: true,
                        get: () => {
                            reads.push(k)
                            return v
                        },
                    })
                }
                let pm = dl(server.urls.bytes(1), path.join(fdOf('optOrder'), 'abc.bin'), opt)
                let atCall = [...reads]
                await pm
                assert.strict.deepEqual(reads, ['funProg', 'timeout', 'maxRedirects', 'headers', 'signal', 'debug', 'funLog'], `debug=${debug}`)
                assert.strict.deepEqual(atCall, reads, 'all are read when the function is called')
            }
        })

        it('opt.debug warns about an unexpected value and an unknown key (once per process), without leaking the value', async function() {
            getOptReader.resetWarned()
            let msgs = []
            let opt = { debug: true, funLog: (msg) => msgs.push(msg), timeout: 'secret-value-123', maxRedirects: -1, headers: 5, funProg: 'x', typo: 1 }
            await capture(opt)
            assert.strict.deepEqual(msgs.sort(), [
                '[w-dwload-file WDwloadFile] invalid opt.funProg: must be a function, using default null',
                '[w-dwload-file WDwloadFile] invalid opt.headers: must be a plain object or AxiosHeaders, using default {}',
                '[w-dwload-file WDwloadFile] invalid opt.maxRedirects: must be a non-negative integer, using default 5',
                '[w-dwload-file WDwloadFile] invalid opt.timeout: must be a number from 0 to 2147483647, using default 300000',
                '[w-dwload-file WDwloadFile] invalid opt.typo: unknown option, ignored',
            ])
            assert.ok(!msgs.join('\n').includes('secret-value-123'), 'the value must not be echoed')

            //debug未給: 不輸出警告
            getOptReader.resetWarned()
            let msgs2 = []
            await capture({ funLog: (msg) => msgs2.push(msg), timeout: 'x' })
            assert.strict.deepEqual(msgs2, [])
        })

    })

})
