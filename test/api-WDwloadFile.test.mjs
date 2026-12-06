import fs from 'fs'
import path from 'path'
import net from 'net'
import http from 'http'
import crypto from 'crypto'
import assert from 'assert'
import axios from 'axios'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { fileURLToPath } from 'url'
import WDwloadFile from '../src/WDwloadFile.mjs'
import { startSampleServer, isolateExternal, SAMPLE, GZIP, CUT } from './tools/sampleServer.mjs'
import { errText } from './tools/errText.mjs'


//下載缺陷之重現與修正驗證(規則帳本R2: M5、DF1~DF5與「下載其他缺陷」): 全部由本機服務供應, 不連外網
//各案對應之需求句見規則帳本R2〈需求項→測試〉; 修前紅/修後綠之結果記於帳本

//下載檔之落點(test/_tmp/<案名>/<案例>/, 由本檔之after刪除)
let fdTmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'api-WDwloadFile')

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

        it('an invalid content-length (negative, fractional, non-numeric, empty, 0) is an unknown total (na 0); a valid one is the total', async function() {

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
            let got = []
            try {
                for (let v of ['-5', '-0.5', 'abc', '', '0', '4']) {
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

            //無效或0: 總量未知, 處理中為(0, 已下載量, 0)(na不為負數或小數), 完成後(100, 4, 4); 有效之'4': 總量為4, 處理中為(99, 4, 4)
            assert.strict.deepEqual(got, [
                ['-5', [[0, 4, 0], [100, 4, 4]]],
                ['-0.5', [[0, 4, 0], [100, 4, 4]]],
                ['abc', [[0, 4, 0], [100, 4, 4]]],
                ['', [[0, 4, 0], [100, 4, 4]]],
                ['0', [[0, 4, 0], [100, 4, 4]]],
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
                let t0 = Date.now()
                pm = settle(WDwloadFile(url, fp))
                await gate.reached

                //伺服端已送出前段並暫停: 等用戶端已寫出資料(暫存檔有內容, 或修前版之fp被改寫)
                let others = () => names(fp).filter(v => v !== 'abc.bin')
                let size = (f) => fs.statSync(path.join(path.dirname(fp), f)).size
                await waitFor(() => others().some(v => size(v) > 0) || !fs.readFileSync(fp).equals(OLD), 'the client wrote the first pieces')
                let t1 = Date.now()

                //既有檔原樣; 暫存檔與fp同資料夾、名稱為'<檔名>.<行程pid>-<時間base36>-<隨機6碼十六進位>.tmp'(時間為本次下載期間之毫秒時間)
                assertOld(fp, 'fp must not change before the download completes')
                let o = others()
                assert.strict.deepEqual(o.length, 1)
                let m = /^abc\.bin\.(\d+)-([0-9a-z]+)-([0-9a-f]{6})\.tmp$/.exec(o[0])
                assert.ok(m !== null, `temp name=${o[0]}`)
                assert.strict.deepEqual(Number(m[1]), process.pid)
                let ms = parseInt(m[2], 36)
                assert.ok(ms >= t0 && ms <= t1, `time part ${ms} should be within [${t0}, ${t1}]`)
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

        it('fp that is a link to a folder (junction or symbolic link) is not written through: rejects with a fixed message after the transfer, link and folder untouched', async function() {
            let url = server.urls.mp4
            let fd = fdOf('folderLink')
            let real = path.join(fd, 'real')
            fs.mkdirSync(real, { recursive: true })
            let fp = path.join(fd, 'abc.bin')
            let linked = true
            try {
                fs.symlinkSync(real, fp, 'junction')
            }
            catch (err) {
                linked = false
            }
            if (!linked) {
                this.skip()
            }
            let r = await settle(WDwloadFile(url, fp))
            assert.strict.deepEqual(r, { ok: false, err: 'failed to save the file to fp' })
            assert.ok(fs.lstatSync(fp).isSymbolicLink(), 'the link should be kept')
            assert.strict.deepEqual(fs.readdirSync(real), [])
            assert.strict.deepEqual(names(fp), ['abc.bin', 'real'])
        })

        it('a funProg that throws only at the final report rejects with that error, but the complete file is already saved, no temp file left', async function() {
            let url = server.urls.mp4
            let fp = mkOld('funProgFinalThrow')
            let funProg = (prog) => {
                if (prog === 100) {
                    throw new Error('funProg final failed')
                }
            }
            let r = await settle(WDwloadFile(url, fp, { funProg }))
            assert.strict.deepEqual(r.ok, false)
            assert.strict.deepEqual(r.err.message, 'funProg final failed')
            assert.strict.deepEqual(sha256(fs.readFileSync(fp)), SAMPLE.sha256)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
        })

        it('a funProg that throws rejects with that error, existing file intact, no temp file left', async function() {
            let url = server.urls.mp4
            let fp = mkOld('funProgThrow')
            let funProg = () => {
                throw new Error('funProg failed')
            }
            let r = await settle(WDwloadFile(url, fp, { funProg }))
            assert.strict.deepEqual(r.ok, false)
            assert.strict.deepEqual(r.err.message, 'funProg failed')
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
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
                await gate.reached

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

        it('the temporary file cannot be created while the server still holds the response: the connection is released by the client', async function() {
            let url = server.urls.gate
            let fp = mkOld('tmpFailClose')
            let gate = server.armGate()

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
                await gate.reached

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
                gate.release()
            }
            await pm
            assert.strict.deepEqual(r, { ok: false, err: 'failed to create the temporary file' })
            assert.strict.deepEqual(released, true, 'the client should close the connection when it gives up')
            assertOld(fp)
            assert.strict.deepEqual(names(fp), ['abc.bin'])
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
                let r = await settle(WDwloadFile(url, fp))
                assert.strict.deepEqual(r, { ok: false, err: msg })
                assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            })
        }

        it('fp that is an existing folder or ends with a separator: rejects before the request', async function() {
            let url = server.urls.mp4
            let fd = fdOf('fpFolder')
            fs.mkdirSync(fd, { recursive: true })
            for (let fp of [fd, `${fd}/`, `${fd}\\`, path.join(fdOf('fpNotYet'), 'sub') + '/']) {
                let r = await settle(WDwloadFile(url, fp))
                assert.strict.deepEqual(r, { ok: false, err: 'invalid fp: must be a file path' }, `fp=${fp}`)
            }
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.ok(!fs.existsSync(path.join(fdTmp, 'fpNotYet')), 'no folder should be created')
        })

        it('url is checked first (unchanged message)', async function() {
            let r = await settle(WDwloadFile('', ''))
            assert.strict.deepEqual(r, { ok: false, err: 'url is not a file' })
            let r2 = await settle(WDwloadFile(5, 'a.bin'))
            assert.strict.deepEqual(r2, { ok: false, err: 'url is not a file' })
        })

        it('the folder of fp cannot be created: rejects with a fixed message before the request', async function() {
            let url = server.urls.mp4

            //上層路徑中有一段為一般檔案, 無法建立資料夾
            let fd = fdOf('fdFail')
            fs.mkdirSync(fd, { recursive: true })
            let fpBlock = path.join(fd, 'block')
            fs.writeFileSync(fpBlock, 'x')
            let r = await settle(WDwloadFile(url, path.join(fpBlock, 'sub', 'abc.bin')))
            assert.strict.deepEqual(r, { ok: false, err: 'failed to create the folder of fp' })
            assert.strict.deepEqual(server.requests.length, 0, 'no request should be sent')
            assert.strict.deepEqual(fs.readFileSync(fpBlock, 'utf8'), 'x')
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


    describe('no progress report after a failure (§2)', function() {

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
