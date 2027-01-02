import fs from 'fs'
import http from 'http'
import path from 'path'
import { pipeline } from 'stream/promises'
import { Transform, PassThrough, pipeline as pipelineCb } from 'stream'
import throttle from 'lodash-es/throttle.js'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isAbortSignal from 'wsemi/src/isAbortSignal.mjs'
import cstr from 'wsemi/src/cstr.mjs'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import sanitizeFileName from 'wsemi/src/sanitizeFileName.mjs'
import genTmpFilePath from 'wsemi/src/genTmpFilePath.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import fsChkFileTarget from 'wsemi/src/fsChkFileTarget.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsRenameFileSafe from 'wsemi/src/fsRenameFileSafe.mjs'
import axios from 'axios'


//TAG, 警告與診斷訊息之前綴
let TAG = 'w-dwload-file WDwloadFile'


//KEYS, opt之各鍵(除debug與funLog), 依此順序讀取
let KEYS = ['funProg', 'timeout', 'maxRedirects', 'headers', 'signal']


//MSG_SAVE, 存檔失敗之固定說明字串
let MSG_SAVE = 'failed to save the file to fp'


//TIMEOUT_DEF, 逾時預設5分鐘
let TIMEOUT_DEF = 5 * 60 * 1000


//MAX_REDIRECTS_DEF, 最多轉址次數預設
let MAX_REDIRECTS_DEF = 5


//RE_CRED_HEADER, 名稱含下列字樣之標頭其值視為憑證
let RE_CRED_HEADER = /cookie|auth|token|secret|passw|pwd|credential|session|signature|api[_-]?key|[_-]key$/i


//isHeaders, opt.headers之檢測: 一般物件、axios之AxiosHeaders實例(類別實例, 不可用isPlainObj)、或其他axios副本(版本不同或重複安裝)之AxiosHeaders實例(以標籤'AxiosHeaders'辨識, 與axios自身之辨識一致)
function isHeaders(v) {
    return isPlainObj(v) || v instanceof axios.AxiosHeaders || Object.prototype.toString.call(v) === '[object AxiosHeaders]'
}


//isReadonly, 既有檔是否帶唯讀屬性而不能以改名取代(僅Windows, 其他平台依資料夾之權限); 不存在或取不到者為否
function isReadonly(fp) {
    if (process.platform !== 'win32') {
        return false
    }
    try {
        return (fs.lstatSync(fp).mode & 0o222) === 0
    }
    catch (err) {
        return false
    }
}


//tmpPathOf, 與fp同資料夾之暫存檔路徑(同卷, 改名才能取代既有檔), 名稱每次不同: genTmpFilePath以目標檔名為前綴(過長者截短)所組之檔名, 接回fp之資料夾部分(字面保留)
//前綴先淨化: 目標檔名於POSIX可含反斜線, 於各平台可含DEL, genTmpFilePath皆不收(整個前綴會被略去)
function tmpPathOf(fp) {
    let base = path.basename(fp)
    let name = path.basename(genTmpFilePath('tmp', { prefix: `${sanitizeFileName(base.replace(/\\/g, '_'))}.` }))
    return `${fp.slice(0, fp.length - base.length)}${name}`
}


//readAll, 逐一取值, 取值拋錯者略過
function readAll(gets) {
    let r = []
    for (let get of gets) {
        try {
            r.push(get())
        }
        catch (err) {}
    }
    return r
}


//credsOfHeaders, 標頭中之秘密來源{ values, cookies }, 供getDiagSecrets: 帶憑證名稱之標頭之各值(原值, 種類由getDiagSecrets判定, 數字與包裝字串亦收)與Authorization類之方案後字串列入values, cookie類之標頭另列入cookies由其拆出各組之值; 讀取失敗之標頭略過, 其餘照列
//Set-Cookie整串給(其後之屬性不列); Cookie沒有屬性, 逐組給, 否則名稱同屬性之組(如path=/...)被當成屬性而不列
//cookies以解碼後之長度計, 過短者不列: 字面未滿4字元或含百分比編碼之值另列入values(以字面計)
function credsOfHeaders(headers) {
    let values = []
    let cookies = []
    for (let name of Object.keys(headers || {})) {
        if (!RE_CRED_HEADER.test(name)) {
            continue
        }
        for (let v of readAll([() => [headers[name]].flat()]).flat()) {
            values.push(v)
            let s = cstr(v)
            if (/authorization/i.test(name)) {
                values.push(s.replace(/^\s*\S+\s+/, ''))
            }
            if (/cookie/i.test(name)) {
                let isSet = /^set-cookie$/i.test(name)
                let pairs = s.split(';').map((p) => p.trim())
                cookies.push(...(isSet ? [s] : pairs))
                values.push(...(isSet ? pairs.slice(0, 1) : pairs)
                    .map((p) => p.slice(p.indexOf('=') + 1).trim().replace(/^"|"$/g, ''))
                    .filter((x) => x.length < 4 || x.includes('%')))
            }
        }
    }
    return { values, cookies }
}


//trimLead, 去掉開頭之控制字元與空白(URL解析器亦不讀)
function trimLead(url) {
    //eslint-disable-next-line no-control-regex
    return url.replace(/^[\u0000- ]+/, '')
}


//preParse, 比照URL解析器讀取前之正規化: 移除tab與換行, 去掉開頭之控制字元與空白
function preParse(url) {
    return trimLead(url.replace(/[\t\n\r]/g, ''))
}


//RE_SCHEME, 網址帶方案: 已知方案, 或任意方案接「//」
let RE_SCHEME = /^(?:(?:https?|file|data|blob):|[a-z][a-z0-9+.-]*:[/\\]{2})/i


//hasUserinfoNoScheme, 帶帳密段卻沒有方案(如user:pass@host): 請求必然失敗, 或於使用端設有axios之baseURL時整段被當成相對路徑連同密碼送至該伺服器
function hasUserinfoNoScheme(url) {
    let s = preParse(url)
    let i = s.search(/[:/\\?#]/) //第一個分隔字元為「:」且其後有「@」(單一回溯之正則於大量冒號之輸入為平方時間)
    return s[i] === ':' && s.indexOf('@', i + 1) >= 0 && !RE_SCHEME.test(s)
}


//queryUrlsOf, 網址字串之查詢字串掛到虛擬主機, 供getDiagSecrets以queryValues: 'all'取其每個查詢值; 非非空字串或無查詢字串者回空陣列
//每個「?」之後皆為一段查詢字串(片段內者亦同, 各至下一個「?」或「#」止), 併成一串; 另列第1個「?」起之原字面(查詢值內含「?」者之整值)
//只取查詢字串而不給整串: urls之整串、主機與路徑皆視為秘密, 給整串會遮掉錯誤值內之網址與主機名
function queryUrlsOf(s) {
    if (!isestr(s) || !s.includes('?')) {
        return []
    }
    let parts = s.split('#').flatMap((p) => p.split('?').slice(1))
    return [s.slice(s.indexOf('?')), `?${parts.join('&')}`].map((q) => `http://wdf.invalid/${q}`)
}


//RE_AUTHORITY, 網址開頭之方案與斜線、帳密段(第1組)、主機段(含埠), 各部分皆可缺
//斜線之間容許tab與換行, 供直接對原字面取帳密段(正規化後之字串本無此二者)
let RE_AUTHORITY = /^(?:[^/\\?#:@]*:)?[/\\\t\n\r]*((?:[^/\\?#]*@)?)[^/\\?#]*/


//urlSecretsOf, 網址之帳密段之秘密來源{ urls, values }(查詢參數值由getDiagSecrets之queryValues: 'all'取)
//主機段代換為虛擬主機後解析: 主機或埠寫法錯誤、相對與協定相對、漏寫斜線或方案之網址亦取得到(帳密段之後恆為合法主機); 虛擬主機不出現於錯誤值, getDiagSecrets把無帳密網址之主機當憑證亦無妨
//只有帳號而無密碼之帳密段即權杖, 另以values列入(解碼形由getDiagSecrets衍生)與其Basic標頭形式; 單獨帳號getDiagSecrets不列入對外錯誤值之遮罩清單
//帳密段之原字面另以values列入: 解析器剔除其內之tab與換行, 錯誤值之config.url等仍是原字面
function urlSecretsOf(url) {
    let u = new URL(preParse(url).replace(RE_AUTHORITY, 'http://$1wdf.invalid'))
    let info = RE_AUTHORITY.exec(trimLead(url))[1].slice(0, -1)
    let values = [info, info.slice(info.indexOf(':') + 1)]
    if (u.username !== '' && u.password === '') {
        values.push(u.username)
        try {
            values.push(Buffer.from(`${decodeURIComponent(u.username)}:`).toString('base64'))
        }
        catch (err) {} //百分比編碼寫法錯誤者無Basic形式(請求亦組不出)
    }
    return { urls: [u.href], values }
}


//authUrlsOf, 認證設定(axios之auth, proxy與proxy.auth: 帶username、password之物件或「帳號:密碼」字串)轉為帶帳密段之虛擬網址, 供urlSecretsOf取得各形式; 無帳密者回空陣列
function authUrlsOf(v) {
    let [user, pass] = [v?.username, v?.password]
    if (isestr(v)) {
        let i = `${v}:`.indexOf(':')
        user = v.slice(0, i)
        pass = v.slice(i + 1)
    }
    if (!user && !pass) {
        return []
    }
    return [`http://${encodeURIComponent(user || '')}:${encodeURIComponent(pass || '')}@wdf.invalid`]
}


//keepBody, maskDiagErr之副本把回應本體(串流)轉成一般物件; 放回可讀之串流
//Node串流(http adapter)不放回原物件(其req持有含憑證之請求標頭), 以接自原串流之PassThrough取代, 讀取與destroy()仍作用於原連線; Web ReadableStream(fetch adapter)放回原物件
function keepBody(err, masked) {
    try {
        let data = err?.response?.data
        if (masked !== err) {
            if (isfun(data?.pipe)) {
                let body = new PassThrough()
                pipelineCb(data, body, () => {})
                masked.response.data = body
            }
            else if (isfun(data?.getReader)) {
                masked.response.data = data
            }
        }
    }
    catch (errBody) {}
    return masked
}


//releaseBody, 放棄回應以釋放連線: Node串流(http adapter)以destroy(), Web ReadableStream(fetch adapter)以cancel(); 已被讀取端鎖定之串流由讀取端取消, 此處之拒絕略過
//Node另結束請求: axios設有maxContentLength時回應本體外另包一層串流, 尚未開始讀取者只銷毀該層不會結束連線
//兩步各自隔離: 任一步拋錯(自訂adapter所給者)不影響另一步, 亦不影響呼叫處其後之清理與原錯誤
function releaseBody(res) {
    readAll([
        () => {
            let data = res?.data
            if (isfun(data?.destroy)) {
                data.destroy()
            }
            else if (isfun(data?.cancel)) {
                data.cancel().catch(() => {})
            }
        },
        () => {
            if (isfun(res?.request?.destroy)) {
                res.request.destroy()
            }
        },
    ])
}


//secretsOf, 本次請求之秘密清單(getDiagSecrets之結果): 網址之帳密與全部查詢參數值、axios設定之帳密、帶憑證之請求標頭與回應之Set-Cookie
//err為外來之錯誤值, res為已收到之回應, 無者給null; 網址或設定之帳密取不到時拋錯(無法判定可遮者)
function secretsOf(url, headers, err, res) {

    //cfgs, 請求設定: 錯誤值或回應所帶者(已併入axios.defaults, 攔截器可改寫), 另恆含axios.defaults(攔截器拋錯等不帶設定之錯誤值, 其訊息亦可能含其內之憑證)
    let cfgs = readAll([() => err?.config, () => res?.config, () => axios.defaults])
    let ofCfgs = (...gets) => cfgs.flatMap((c) => readAll(gets.map((get) => () => get(c))))

    //帳密: 呼叫端之網址, 設定之網址、baseURL與認證(auth、proxy、proxy.auth)
    let urls = []
    let values = []
    let us = [...new Set([url, ...ofCfgs((c) => c.url, (c) => c.baseURL).filter(isestr)])]
    for (let u of [...us, ...ofCfgs((c) => c.auth, (c) => c.proxy, (c) => c.proxy.auth).flatMap(authUrlsOf)]) {
        let ss = urlSecretsOf(u)
        urls.push(...ss.urls)
        values.push(...ss.values)
    }

    //查詢參數值: 上列之網址, 實際送出之路徑或網址(含axios.defaults.params), 轉址途中之網址、超過轉址次數時未跟隨之下一跳、未跟隨之轉址
    let rq = () => err?.request ?? res?.request
    for (let u of [...us, ...readAll([
        () => rq().path,
        () => rq().url, //fetch adapter
        () => rq()._currentUrl,
        () => rq()._currentRequest.res.headers.location,
        () => err.response.headers.location,
    ])]) {
        urls.push(...queryUrlsOf(u))
    }

    //標頭: 呼叫端給的、請求實際送出的(含axios.defaults)、回應的
    let hs = [
        headers,
        ...ofCfgs((c) => c.headers, (c) => c.headers.common, (c) => c.headers.get),
        ...readAll([() => err.response.headers, () => res.headers]),
    ]
    let cookies = []
    for (let ss of readAll(hs.map((h) => () => credsOfHeaders(h)))) {
        values.push(...ss.values)
        cookies.push(...ss.cookies)
    }

    return getDiagSecrets({ urls, values, cookies }, { queryValues: 'all' })
}


//maskErr, 外來之錯誤值交出前移除本次請求之憑證(secretsOf)
//無可遮且不含不可檢查之內容者原物件原樣, 否則為同類別之副本; 持有agent、socket等共用連線資源者(Node之http錯誤皆是)亦為副本, 其下呈現為'[Object]'(maskDiagErr)
function maskErr(err, url, headers, res) {
    let ss = null
    try {
        ss = secretsOf(url, headers, err, res)
    }
    catch (errSecrets) {

        //無法判定可遮者, 不交出原錯誤(比照maskDiagErr回固定之Error), 回應本體一併放棄
        readAll([() => releaseBody(err.response)])
        return new Error('***')
    }
    return keepBody(err, maskDiagErr(err, ss))
}


/**
 * 下載檔案
 *
 * 先寫入與fp同資料夾之暫存檔(檔名以目標檔名為前綴、每次不同、副檔名為tmp)，完整下載後才改名取代fp，故下載中斷、逾時或失敗時，fp原有之檔案不受影響且不殘留暫存檔(清除暫存檔為盡力而為，被他程序占用而刪不掉時可能殘留)；成功時fp若已存在則被取代為新檔(非就地覆寫，指向舊檔之硬連結仍保有舊內容)。fp為相對路徑者於呼叫當下即以工作目錄定出位置，其後改變工作目錄不影響存檔位置。
 * 連結：fp之上層資料夾(任一層)為指向資料夾之連結(符號連結、junction)時照常下載，為失效之連結或指向檔案之連結時reject；fp本身為指向資料夾之連結、失效或循環之連結(Windows含指向檔案之junction)時於請求前拒收，為指向檔案之符號連結時不經之寫入、下載完成後拒收。
 * 只接受2xx回應：3xx(如maxRedirects為0而未跟隨之轉址)與4xx、5xx皆reject(AxiosError，不寫檔)。
 * 失敗之reject值：本函數自行檢查之失敗(url、fp、建立資料夾、暫存檔、存檔)為固定說明字串(不含輸入值)；其餘(連線、狀態碼、傳輸中斷、逾時等)為外來之錯誤值，交出前移除本次請求之憑證(網址與axios設定之帳密(auth、baseURL、proxy)、url與轉址後網址及實際送出路徑之全部查詢參數值(每個?之後者，含片段內)、名稱帶憑證字樣之請求標頭值與回應之Set-Cookie；查詢參數值依wsemi之getDiagSecrets(queryValues: 'all')衍生(含以;分段之各段、user與password兩參數之並列形式等)，長度4以上者才取代，查詢參數值與cookie之值為true、false、null者除外，錯誤值中同字之其他文字亦一併取代；cookie之一組(名稱=值)整組出現者連同名稱取代)：無可遮且無不可檢查之內容者為原值(同一物件)，否則為同類別之副本(保留message、code、response.status與response.headers)，非2xx回應之response.data仍為可讀之串流；持有HTTP agent、socket等共用連線資源之錯誤值(Node之axios錯誤通常如此)一律為副本且該類資源呈現為'[Object]'，不帶同時進行中之其他下載之資料；無法判定可遮者時reject固定之Error('***')。
 * url、fp無效時(含帶帳密段而無方案之url、檔名超過長度上限之fp)於發出請求之前即reject。fp之目前狀態於請求前檢查者為：本身為既存資料夾、失效或循環之連結、特殊檔，上層不是資料夾，取不到狀態，以及Windows上帶唯讀屬性之既有檔(訊息為'failed to save the file to fp')；不檢查資料夾之權限、磁碟空間與檔案是否被占用，已被他程式開著，或於下載期間才被占用、改為唯讀者，於下載完成後之存檔步驟才以同一訊息reject。opt為一般物件才讀取，各鍵給了而不合法者視為未給、改用預設(opt.debug為true時另輸出警告)。
 *
 * 取消(opt.signal)：給了AbortSignal者，於取代fp之前中止即取消下載：釋放連線、清除暫存檔、不再回報進度、fp原有之檔案不變，reject值為該signal之reason(原值，abort()未給者為AbortError)；呼叫時已中止者不發出請求、不建立資料夾。fp已被取代之後(含最後一次回報內)才中止者不影響結果。
 *
 * 進度回報(opt.funProg)：只有Node之http adapter、內容未經傳輸中解壓且content-length有效(純十進位數字、大於0之安全整數)者有總量，prog為已下載量/總量x99(最高99%)，na為總量；其餘(缺標頭、標頭無效、回應經解壓、axios採fetch等其他adapter)總量未知，prog恆為0、na為0；傳輸中之回報每1000毫秒至多1次，全部收完時若有尚未送出者，於取代fp之前送出；完成後固定回報(100, 已下載量, 已下載量)，此最後一次回報發生於fp已被取代之後；失敗時不再回報(含已排程之節流呼叫)。
 * funProg不影響下載：其拋出任何值或回傳之Promise被拒時，下載與其後之回報照常，成功時仍resolve 'ok'，故不能以拋錯中止下載(要中止用opt.signal)；每次下載只輸出第1次之失敗(固定訊息，附移除本次請求憑證後之原錯誤)，不需opt.debug，輸出至opt.funLog，未給則用console.warn。
 *
 * @param {String} url 輸入檔案網址字串，須為非空字串；帶帳密段(使用者:密碼@)者須帶方案(如https://)
 * @param {String} fp 輸入儲存檔案路徑字串，須為非空白之檔案路徑(不以分隔字元結尾，不為'.'、'..'、磁碟根、分享根或裝置路徑，最末段不含控制字元與<>:"|?*、尾端非點或空白、非Windows保留裝置名如nul、con.txt，各平台皆同；最末段長度於Windows不超過255個UTF-16碼元、其他平台不超過255個UTF-8位元組；不另檢查整段路徑之長度)；目前須為一般檔(含指向一般檔之符號連結)或不存在而上層為資料夾(既存資料夾、指向資料夾之連結、懸空或循環之連結、FIFO等特殊檔、上層為檔案或懸空連結、取不到狀態者拒收，判定同wsemi之fsChkFileTarget)；上層資料夾不存在則建立
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {Function} [opt.funProg=null] 輸入回傳進度函數，傳入參數為prog代表進度百分比、nn代表當前已下載位元組數、na代表全部位元組數(總量未知時為0)，預設null
 * @param {Number} [opt.timeout=300000] 輸入逾時毫秒數，須為0至2147483647之數字(0為不逾時)，無效則用預設，預設300000(5分鐘)
 * @param {Number} [opt.maxRedirects=5] 輸入最多跟隨轉址次數，須為非負整數(0為不跟隨，回應為3xx時reject)，無效則用預設，預設5
 * @param {Object} [opt.headers={}] 輸入請求標頭，須為一般物件或AxiosHeaders(含其他axios副本建立者)，無效則用預設，預設{}
 * @param {AbortSignal} [opt.signal=null] 輸入取消下載用之AbortSignal，給了而非AbortSignal者reject 'invalid opt.signal: must be an AbortSignal'，未給(null、undefined)者不傳signal給axios，故以src使用時axios.defaults.signal照常生效(由其取消者reject axios之取消錯誤)，預設null
 * @param {Boolean} [opt.debug=false] 輸入是否輸出opt非預期輸入之警告，須恰為true才生效，預設false
 * @param {Function} [opt.funLog=null] 輸入警告輸出函數，格式為(msg, { fn, reason, key })，funProg失敗之訊息另帶第3引數為移除憑證後之原錯誤，未給則用console.warn，預設null
 * @returns {Promise} 回傳Promise，resolve回傳'ok'，reject回傳錯誤訊息字串或錯誤物件
 * @example
 *
 * import fs from 'fs'
 * import WDwloadFile from './src/WDwloadFile.mjs'
 *
 * async function test() {
 *
 *     //url
 *     let url = `https://cdn.jsdelivr.net/npm/w-demores/res/video/aigen.mp4`
 *
 *     //fp
 *     let fp = './abc.mp4'
 *
 *     //funProg
 *     let funProg = (prog, nn, na) => {
 *         console.log('prog', `${prog.toFixed(2)}%`, nn, na)
 *     }
 *
 *     //WDwloadFile
 *     await WDwloadFile(url, fp, {
 *         funProg,
 *     })
 *
 *     //len
 *     let len = fs.statSync(fp).size
 *     console.log('len', len)
 *
 *     console.log('done:', fp)
 * }
 * test()
 *     .catch((err) => {
 *         console.log('catch', err)
 *     })
 * // prog 0.97% 1378 140769
 * // prog 100.00% 140769 140769
 * // len 140769
 * // done: ./abc.mp4
 *
 */
async function WDwloadFile(url, fp, opt = {}) {

    //check
    if (!isestr(url)) {
        return Promise.reject('invalid url: must be a non-empty string')
    }
    if (hasUserinfoNoScheme(url)) {
        return Promise.reject('invalid url: must include a scheme such as "https://" when it contains user info')
    }

    //check fp, 先於任何副作用(建立資料夾、發出請求): 字面(非空白、可寫入之檔案路徑)
    let msgFp = chkPath(fp, 'fp', { nonBlank: true, file: true, winName: true })
    if (msgFp !== '') {
        return Promise.reject(msgFp)
    }

    //fpAbs, 於呼叫當下定出絕對路徑, 其後之檢查、上層資料夾、暫存檔與改名皆用之(下載期間工作目錄改變不影響存檔位置)
    //工作目錄已不存在時fsGetAbsPath回原字串, 仍為相對路徑者於此拒收, 不發出請求
    let fpAbs = fsGetAbsPath(fp)
    if (!path.isAbsolute(fpAbs)) {
        return Promise.reject('invalid fp: must be under a folder')
    }

    //檔名長度、目前狀態(須為一般檔或不存在, 且上層為資料夾; 懸空或循環之連結、特殊檔、判不出者拒收)、唯讀(Windows)
    msgFp = fsChkFileTarget(fpAbs)
    if (msgFp !== '') {
        return Promise.reject(msgFp)
    }
    if (isReadonly(fpAbs)) {
        return Promise.reject(MSG_SAVE)
    }

    //opt, 只讀自有屬性且每鍵只取一次(於此全部讀畢, debug與funLog在最後), 給了而不合法者視為未給改用預設
    let rd = getOptReader(TAG, opt, { keys: KEYS, known: KEYS })
    let funProg = rd('funProg', null, isfun, 'a function', 'null')
    let timeout = rd.num('timeout', TIMEOUT_DEF, { use: 'timer' }, 'a number from 0 to 2147483647')
    let maxRedirects = rd.int('maxRedirects', MAX_REDIRECTS_DEF, { min: 0 }, 'a non-negative integer')
    let headers = rd('headers', {}, isHeaders, 'a plain object or AxiosHeaders', '{}')
    let signal = null
    if (rd.opt === 'object') {
        try {
            signal = rd.strict('signal', null, isAbortSignal, 'an AbortSignal') //無效者視為未給即無法取消, 故拒收
        }
        catch (err) {
            return Promise.reject(err.message)
        }
    }
    let funLog = rd.read('funLog')
    if (signal?.aborted) {
        return Promise.reject(signal.reason)
    }

    //bFunProg
    let bFunProg = isfun(funProg)

    //fd, 上層資料夾(依執行平台之分隔字元); 指向資料夾之連結(符號連結、junction)視為資料夾
    let fd = path.dirname(fpAbs)
    if (!fsIsFolder(fd, { followLink: true })) {
        try {
            chkFsResult(fsCreateFolder(fd, { followLink: true }), 'failed to create the folder of fp')
        }
        catch (err) {
            return Promise.reject(err.message)
        }
    }

    //以stream方式下載, 只接受2xx(3xx為未跟隨之轉址, 不是檔案)
    let res = null
    try {
        res = await axios.get(url, {
            responseType: 'stream',
            timeout,
            maxRedirects,
            headers,
            ...(signal ? { signal } : {}), //未給者不帶此鍵: 給null會蓋掉axios.defaults.signal
            validateStatus: s => s >= 200 && s < 300,
        })
    }
    catch (err) {

        //已中止者以signal之reason落定, 錯誤不交出, 故其所帶之回應(非2xx)須於此釋放; 未中止者之回應本體隨錯誤交給呼叫端讀取, 不釋放
        if (signal?.aborted) {
            readAll([() => releaseBody(err.response)])
            return Promise.reject(signal.reason)
        }
        throw maskErr(err, url, headers, null)
    }

    //nnTotal, 總量未知為0; 只收純十進位數字之安全整數; 回應經傳輸中解壓(資料流不是原始回應)時content-length為壓縮後大小, 與計數之位元組不同口徑, 視為未知
    let nnTotal = 0
    if (res.data instanceof http.IncomingMessage) {
        let cl = res.headers['content-length']
        if (/^[0-9]+$/.test(cl) && Number.isSafeInteger(Number(cl))) {
            nnTotal = Number(cl)
        }
    }

    //emitProg, 回報進度: funProg同步拋出(含null、undefined)或回傳之Promise被拒皆由evEmit攔下, 不影響下載; 每次下載只輸出第1次之失敗(原錯誤遮蔽憑證)
    let diag = getDiag({ funLog, logDetail: true }, { secrets: () => secretsOf(url, headers, null, res), safeKeys: ['fn', 'reason', 'key'] })
    let told = false
    let funError = (err) => {
        if (!told) {
            told = true
            diag(`[${TAG}] opt.funProg threw or rejected: the download is not affected, and only the first failure is reported`, { fn: TAG, reason: 'failed', key: 'funProg' }, () => err, 'warn')
        }
    }
    let ev = evem()
    if (bFunProg) {
        ev.on('prog', (...args) => funProg(...args))
    }
    let emitProg = (...args) => evEmit(ev, 'prog', args, { funError })

    //throttle限制每秒觸發一次
    let emitProgThrottle = throttle(emitProg, 1000, { leading: true, trailing: true })

    // 計數並回報進度
    let nn = 0
    let progressTap = new Transform({
        transform(chunk, _enc, cb) {
            nn += chunk.length
            if (bFunProg) {
                let prog = nnTotal > 0 ? nn / nnTotal * 99 : 0 //最高99%, 最後100%由最後完成階段觸發; 總量未知則為0
                emitProgThrottle(prog, nn, nnTotal)
            }
            cb(null, chunk)
        }
    })

    //fpTmp, 暫存檔, 完整下載後才改名取代fp
    let fpTmp = tmpPathOf(fpAbs)
    let created = false

    //msgFail, 本函數自行之檔案步驟(建立暫存檔、存檔)失敗時之固定說明字串; 空字串代表失敗來自下載或寫入(原錯誤物件)
    let msgFail = ''

    //寫暫存檔並改名
    try {

        //暫存檔以排他方式建立(開檔成功即為本次建立, 失敗時只清除本次建立者)
        msgFail = 'failed to create the temporary file'
        let fdTmp = fs.openSync(fpTmp, 'wx')
        created = true
        let ws = fs.createWriteStream(null, { fd: fdTmp })
        msgFail = ''

        //pipeline, 失敗時會等全部串流(含寫入流)關閉才reject, 故進入catch時暫存檔之檔案描述子已釋放(可刪)
        await pipeline(
            res.data, //axios的stream
            progressTap, //計數tap
            ws, //寫入暫存檔
            signal ? { signal } : {} //中止時銷毀各串流(不依賴axios之adapter於回應後是否仍理會signal)
        )

        //取代fp之前先送出節流中尚未送出之回報, 使用端由該回報之計數決定取消者(如限制大小)仍來得及; 其後再判是否已中止: pipeline完成後不再理會signal
        emitProgThrottle.flush()
        signal?.throwIfAborted()

        //改名取代fp(既有檔在此刻才被取代; 失敗時原檔不動)
        msgFail = MSG_SAVE
        chkFsResult(fsRenameFileSafe(fpTmp, fpAbs, { overwrite: true }), msgFail)
    }
    catch (err) {

        //失敗: 取消已排程之節流呼叫(不得於失敗後再回報進度), 釋放連線, 清除本次建立之暫存檔
        emitProgThrottle.cancel()
        releaseBody(res)
        if (created) {
            try {
                fs.unlinkSync(fpTmp)
            }
            catch (errUnlink) {} //暫存檔已不存在亦視為已清除
        }

        //已中止者以signal之reason落定; 本函數自行之檔案步驟失敗以固定說明字串reject, 其餘為外來錯誤(遮蔽憑證後交出)
        if (signal?.aborted) {
            return Promise.reject(signal.reason)
        }
        if (msgFail !== '') {
            return Promise.reject(msgFail)
        }
        throw maskErr(err, url, headers, res)
    }

    //最後一次回報
    emitProgThrottle.cancel() //清掉throttle已觸發排程
    emitProg(100, nn, nn)

    return 'ok'
}


export default WDwloadFile
