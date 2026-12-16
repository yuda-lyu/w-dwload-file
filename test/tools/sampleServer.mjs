import fs from 'fs'
import http from 'http'
import zlib from 'zlib'
import path from 'path'
import { fileURLToPath } from 'url'


//測試樣本之本機供應(規則帳本R1): 測試不再於執行時自jsDelivr下載樣本, 改由本檔之HTTP服務(只綁127.0.0.1, 埠由作業系統配發)供應
//樣本即w-demores之res/video/aigen.mp4(存於test/fixtures/aigen.mp4, 與jsDelivr上之檔逐位元相同, 2026-11-25以sha256核對)
//未知路徑一律404並記入requests, 使新增之外部依賴在測試中現形
//另供應下載缺陷(規則帳本R2)之重現路徑(皆只綁本機): 無Content-Length之分塊回應、gzip回應、轉址、固定狀態碼、傳輸中斷線、傳輸中暫停(閘門)、指定長度之位元組
let dirTest = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
let fpSample = path.join(dirTest, 'fixtures', 'aigen.mp4')

//樣本之大小與雜湊(w-demores原檔; 二進位檔, 不受換行轉換影響)
let SAMPLE = {
    path: '/video/aigen.mp4',
    size: 140769,
    sha256: '3af7e7948cc66db55a9e42723e68d7854ba5ba37fb2c97a139f967efce69b70b',
    pieceSize: 16 * 1024, //GET時每塊送出之位元組數
}

//GZIP樣本: 1 MiB之固定樣式(位元組值為索引除以256之餘數), 以gzip壓縮後傳送(壓縮後約4 KB, 解壓後遠大於Content-Length)
let GZIP = {
    path: '/gzip/pattern.bin',
    size: 1024 * 1024,
    sha256: 'fbbab289f7f94b25736c58be46a994c441fd02552cc6022352e3d86d2fab7c83',
}

//CUT: 傳輸中斷線之路徑, 送出前CUT.pieces塊(每塊SAMPLE.pieceSize位元組)後關閉連線; withLength為true者宣告完整之Content-Length, false者為分塊傳輸
let CUT = {
    pieces: 3,
    pieceGapMs: 20, //每塊送出後之間隔毫秒數
    pathLength: '/cut/aigen.mp4',
    pathChunked: '/cut-chunked/aigen.mp4',
}

//GATE: 傳輸中暫停之路徑, 送出前GATE.pieces塊後等待閘門放行(宣告完整之Content-Length)
let GATE = {
    pieces: 3,
    path: '/gate/aigen.mp4',
}

//其他路徑之前綴: /nolen/aigen.mp4(分塊、無Content-Length)、/redirect/aigen.mp4(302轉至樣本)、/hop/<n>(轉址n次後為樣本)、/status/<碼>(固定狀態碼與本文)、/bytes/<n>(n個位元組'a'並宣告Content-Length)、/cookie/<碼>(固定狀態碼, 帶Set-Cookie)
let PATHS = {
    nolen: '/nolen/aigen.mp4',
    redirect: '/redirect/aigen.mp4',
    hop: '/hop/',
    status: '/status/',
    bytes: '/bytes/',
    cookie: '/cookie/',
}

//SERVER_COOKIE, /cookie/<碼>回應之Set-Cookie值(伺服端發出之憑證)
let SERVER_COOKIE = 'SRV-COOKIE-4d5e6f7a'


/**
 * startSampleServer, 啟動本機樣本服務
 *
 * @returns {Promise} resolve為{ origin, host(實際綁定位址), urls: { mp4, nolen, gzip, redirect, cut, cutChunked, gate, hop(n), status(code), bytes(n) }, requests, armGate, close }; requests為[{ method, url, status, headers }]之同一陣列(就地增加, headers為收到之請求標頭); armGate()回傳{ reached(Promise: 已送出前段且等待放行), release(), closed(Promise: 該gate回應已結束或對端已中斷連線) }, 供下一個gate請求使用(未備妥時gate請求不等待); close()為Promise, 放行全部閘門、關閉並等連線結束(含保持連線者)
 */
function startSampleServer() {
    let requests = []
    let sample = fs.readFileSync(fpSample)

    //pattern, GZIP樣本之原內容與壓縮後內容
    let pattern = Buffer.allocUnsafe(GZIP.size)
    for (let i = 0; i < pattern.length; i++) {
        pattern[i] = i % 256
    }
    let patternGz = zlib.gzipSync(pattern)

    //gates, 已備妥或等待中之閘門
    let armed = null
    let gates = []
    let armGate = () => {
        let release = null
        let reach = null
        let markClosed = null
        let reached = new Promise((resolve) => {
            reach = resolve
        })
        let released = new Promise((resolve) => {
            release = resolve
        })
        let closed = new Promise((resolve) => {
            markClosed = resolve
        })
        let g = { reached, released, closed, reach, release, markClosed }
        gates.push(g)
        armed = g
        return { reached, release, closed }
    }

    //piece, 取第i塊樣本
    let piece = (i) => sample.subarray(i * SAMPLE.pieceSize, (i + 1) * SAMPLE.pieceSize)
    let nPieces = Math.ceil(sample.length / SAMPLE.pieceSize)

    //writeAsync, 寫入一塊並等寫出完成
    let writeAsync = (res, buf) => new Promise((resolve) => {
        res.write(buf, resolve)
    })

    let server = http.createServer(async(req, res) => {
        let rec = { method: req.method, url: req.url, status: 0, headers: req.headers }
        requests.push(rec)
        let send = (status, headers, body) => {
            rec.status = status
            res.writeHead(status, { 'Cache-Control': 'no-store', ...headers })
            res.end(req.method === 'HEAD' ? undefined : body)
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return send(405, { 'Content-Type': 'text/plain' }, 'method not allowed')
        }
        let pathname = String(req.url).split('?')[0]
        if (pathname === SAMPLE.path) {
            if (req.method === 'HEAD') {
                return send(200, { 'Content-Type': 'video/mp4', 'Content-Length': sample.length })
            }

            //GET: 分塊送出(每塊間讓出事件迴圈), 使用戶端分多次收到資料, 進度回報(funProg)才有多個取樣點可驗
            rec.status = 200
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4', 'Content-Length': sample.length })
            for (let i = 0; i < sample.length; i += SAMPLE.pieceSize) {
                res.write(sample.subarray(i, i + SAMPLE.pieceSize))
                await new Promise((resolve) => setImmediate(resolve))
            }
            return res.end()
        }

        //無Content-Length: 內容同樣本, 以分塊傳輸送出
        if (pathname === PATHS.nolen) {
            rec.status = 200
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4' })
            for (let i = 0; i < nPieces; i++) {
                res.write(piece(i))
                await new Promise((resolve) => setImmediate(resolve))
            }
            return res.end()
        }

        //gzip: Content-Encoding為gzip, Content-Length為壓縮後大小
        if (pathname === GZIP.path) {
            return send(200, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Content-Length': patternGz.length }, patternGz)
        }

        //轉址: 302轉至樣本(帶本文)
        if (pathname === PATHS.redirect) {
            return send(302, { 'Content-Type': 'text/plain', 'Location': SAMPLE.path }, 'moved')
        }

        //轉址n次(n為1至50)後為樣本: /hop/1轉至樣本, /hop/n轉至/hop/(n-1)
        if (pathname.startsWith(PATHS.hop)) {
            let n = Number(pathname.slice(PATHS.hop.length))
            if (Number.isInteger(n) && n >= 1 && n <= 50) {
                return send(302, { 'Content-Type': 'text/plain', 'Location': n === 1 ? SAMPLE.path : `${PATHS.hop}${n - 1}` }, 'moved')
            }
        }

        //固定狀態碼(無Location), 本文為'status <碼>'
        if (pathname.startsWith(PATHS.status)) {
            let code = Number(pathname.slice(PATHS.status.length))
            if (Number.isInteger(code) && code >= 200 && code <= 599) {
                return send(code, { 'Content-Type': 'text/plain' }, `status ${code}`)
            }
        }

        //固定狀態碼, 帶Set-Cookie(伺服端發出之憑證), 本文為'cookie <碼>'
        if (pathname.startsWith(PATHS.cookie)) {
            let code = Number(pathname.slice(PATHS.cookie.length))
            if (Number.isInteger(code) && code >= 200 && code <= 599) {
                return send(code, { 'Content-Type': 'text/plain', 'Set-Cookie': `sid=${SERVER_COOKIE}; Path=/files; HttpOnly` }, `cookie ${code}`)
            }
        }

        //n個位元組'a', 宣告Content-Length
        if (pathname.startsWith(PATHS.bytes)) {
            let n = Number(pathname.slice(PATHS.bytes.length))
            if (Number.isInteger(n) && n >= 0 && n <= 1024 * 1024) {
                return send(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': n }, Buffer.alloc(n, 0x61))
            }
        }

        //傳輸中斷線: 送出前CUT.pieces塊後關閉連線(宣告完整之Content-Length者, 對端收到之位元組不足; 分塊傳輸者, 缺結尾區塊)
        if (pathname === CUT.pathLength || pathname === CUT.pathChunked) {
            rec.status = 200
            let headers = { 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4' }
            if (pathname === CUT.pathLength) {
                headers['Content-Length'] = sample.length
            }
            res.writeHead(200, headers)
            for (let i = 0; i < CUT.pieces; i++) {
                await writeAsync(res, piece(i))
                await new Promise((resolve) => setTimeout(resolve, CUT.pieceGapMs)) //各塊分開送達, 使用戶端分多次收到(進度回報之節流才有尾端呼叫可排程)
            }
            res.socket.destroy()
            return
        }

        //傳輸中暫停: 送出前GATE.pieces塊後等待閘門放行, 再送出其餘
        if (pathname === GATE.path) {
            rec.status = 200
            let g = armed
            armed = null
            if (g !== null) {
                res.once('close', g.markClosed) //回應結束或對端中斷連線時, closed落定
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4', 'Content-Length': sample.length })
            for (let i = 0; i < GATE.pieces; i++) {
                await writeAsync(res, piece(i))
            }
            if (g !== null) {
                g.reach()
                await g.released
            }
            for (let i = GATE.pieces; i < nPieces; i++) {
                res.write(piece(i))
                await new Promise((resolve) => setImmediate(resolve))
            }
            return res.end()
        }

        return send(404, { 'Content-Type': 'text/plain' }, 'not found')
    })

    //closeServer, 放行全部閘門(使等待中之請求結束), 關閉服務並等連線結束(含保持連線者)
    let closeServer = () => {
        for (let g of gates) {
            g.release()
        }
        return new Promise((resolve) => {
            server.close(() => {
                resolve()
            })
            server.closeAllConnections()
        })
    }

    return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
            let addr = server.address()
            let origin = `http://127.0.0.1:${addr.port}`
            resolve({
                origin,
                host: addr.address, //實際綁定之位址(須為127.0.0.1)
                urls: {
                    mp4: `${origin}${SAMPLE.path}`,
                    nolen: `${origin}${PATHS.nolen}`,
                    gzip: `${origin}${GZIP.path}`,
                    redirect: `${origin}${PATHS.redirect}`,
                    cut: `${origin}${CUT.pathLength}`,
                    cutChunked: `${origin}${CUT.pathChunked}`,
                    gate: `${origin}${GATE.path}`,
                    hop: (n) => `${origin}${PATHS.hop}${n}`,
                    status: (code) => `${origin}${PATHS.status}${code}`,
                    bytes: (n) => `${origin}${PATHS.bytes}${n}`,
                    cookie: (code) => `${origin}${PATHS.cookie}${code}`,
                },
                requests,
                armGate,
                close: closeServer,
            })
        })
    })
}


//isolateExternal會改寫之環境變數名稱(單一來源; 測試以ISOLATE_KEYS核對還原)
//代理: proxy-from-env 1.x會讀npm_config_*(2.x不讀), 跨版本保險一併蓋掉; 大小寫皆設(Linux分大小寫, proxy-from-env先讀小寫)
let KEYS_PROXY = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'npm_config_proxy', 'npm_config_http_proxy', 'npm_config_https_proxy']
let KEYS_NO_PROXY = ['NO_PROXY', 'no_proxy', 'npm_config_no_proxy']
let ISOLATE_KEYS = [...KEYS_PROXY, ...KEYS_NO_PROXY]


/**
 * isolateExternal, 令本程序內axios(Node之http轉接器經proxy-from-env讀環境變數)之HTTP(S)請求一律經一個不通之代理, 只有127.0.0.1與localhost直連; 用於證明測試只取用本機樣本(任何對外請求即連線失敗, 與網路是否暢通無關)
 * 限制: 只截斷會讀代理環境變數之請求(axios之Node http轉接器); 直接用net、undici之fetch(預設不讀代理環境變數)者不受影響, 故只能據此宣稱「WDwloadFile經axios之請求不對外」, 不得宣稱程序整體零對外請求
 * 前提: 本機127.0.0.1之9埠無人監聽(連線即被拒); 使用者環境若設NODE_USE_ENV_PROXY=1(Node原生處理環境變數代理, 於程序啟動時快照), 此處之隔離不生效, api-sampleServer之isolateExternal案會因對外請求未被導向不通代理而轉紅(不會靜默通過)
 *
 * @returns {Function} 還原函數(恢復環境變數原值)
 */
function isolateExternal() {
    let proxy = 'http://127.0.0.1:9' //9為discard埠, 本機無人監聽, 連線即被拒
    let noProxy = '127.0.0.1,localhost'
    let kvs = ISOLATE_KEYS.map((k) => [k, KEYS_NO_PROXY.includes(k) ? noProxy : proxy])

    //先擷取全部舊值再寫入(Windows之環境變數名稱不分大小寫, 擷取與寫入交錯會把先寫入之代理值當成另一個大小寫之舊值而還原錯誤)
    let old = {}
    for (let [k] of kvs) {
        old[k] = process.env[k]
    }
    for (let [k, v] of kvs) {
        process.env[k] = v
    }
    return () => {
        for (let [k] of kvs) {
            if (old[k] === undefined) {
                delete process.env[k]
            }
            else {
                process.env[k] = old[k]
            }
        }
    }
}


export { startSampleServer, isolateExternal, ISOLATE_KEYS, SAMPLE, GZIP, CUT, GATE, SERVER_COOKIE }
