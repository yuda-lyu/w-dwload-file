import fs from 'fs'
import http from 'http'
import path from 'path'
import { pipeline } from 'stream/promises'
import { Transform, PassThrough, pipeline as pipelineCb } from 'stream'
import throttle from 'lodash-es/throttle.js'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isenum from 'wsemi/src/isenum.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getPathParent from 'wsemi/src/getPathParent.mjs'
import genTmpFilePath from 'wsemi/src/genTmpFilePath.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsRenameFileSafe from 'wsemi/src/fsRenameFileSafe.mjs'
import axios from 'axios'


//TIMEOUT_DEF, 逾時預設5分鐘
let TIMEOUT_DEF = 5 * 60 * 1000


//MAX_REDIRECTS_DEF, 最多轉址次數預設
let MAX_REDIRECTS_DEF = 5


//NAME_MAX, fp最末段(檔名)之長度上限: Windows以UTF-16碼元計, 其他平台以UTF-8位元組計
let NAME_MAX = 255


//RE_CRED_HEADER, 名稱含下列字樣之標頭其值視為憑證
let RE_CRED_HEADER = /cookie|auth|token|secret|passw|pwd|credential|session|signature|api[_-]?key|[_-]key$/i


//isHeaders, opt.headers之檢測: 一般物件、axios之AxiosHeaders實例(類別實例, 不可用isPlainObj)、或其他axios副本(版本不同或重複安裝)之AxiosHeaders實例(以標籤'AxiosHeaders'辨識, 與axios自身之辨識一致)
function isHeaders(v) {
    return isPlainObj(v) || v instanceof axios.AxiosHeaders || Object.prototype.toString.call(v) === '[object AxiosHeaders]'
}


//chkFp, 檢查儲存檔案路徑, 回傳說明字串, 有效為''(不回顯輸入值)
function chkFp(fp) {

    //非空字串、非純空白、不含NUL, 且為可寫入之檔案路徑(不以分隔字元結尾、不為'.'、'..'、根、裝置命名空間, 最末段為合法檔名; 只依字面判定)
    let msg = chkPath(fp, 'fp', { nonBlank: true, file: true })
    if (msg !== '') {
        return msg
    }

    //檔名超過平台上限者下載完成後才無法存檔, 故先拒(整段路徑之長度不檢查)
    let name = path.basename(fp)
    let win = process.platform === 'win32'
    if ((win ? name.length : Buffer.byteLength(name)) > NAME_MAX) {
        return `invalid fp: must be a file path whose file name is at most ${NAME_MAX} ${win ? 'UTF-16 code units' : 'UTF-8 bytes'}`
    }

    //不得為既存資料夾(指向資料夾之連結亦是), 否則下載完成後才無法存檔
    if (fsIsFolder(fp, { followLink: true })) {
        return 'invalid fp: must be a file path'
    }

    return ''
}


//tmpPathOf, 與fp同資料夾之暫存檔路徑(同卷, 改名才能取代既有檔), 名稱每次不同: genTmpFilePath以目標檔名為前綴(過長者截短)所組之檔名, 接回fp之資料夾部分(字面保留, 不經path.resolve正規化)
function tmpPathOf(fp) {
    let base = path.basename(fp)
    let name = path.basename(genTmpFilePath('tmp', { prefix: `${base}.` }))
    return `${fp.slice(0, fp.length - base.length)}${name}`
}


//credsOfHeaders, 標頭中之憑證值: 帶憑證名稱之標頭之各值, 另含Authorization類之方案後字串與Cookie之各值(Set-Cookie只取第1組); 讀取失敗之部分略過
function credsOfHeaders(headers) {
    let r = []
    try {
        for (let [name, v] of Object.entries(headers || {})) {
            if (!RE_CRED_HEADER.test(name)) {
                continue
            }
            for (let s of Array.isArray(v) ? v : [v]) {
                if (!isestr(s)) {
                    continue
                }
                r.push(s)
                if (/authorization/i.test(name)) {
                    r.push(s.replace(/^\s*\S+\s+/, ''))
                }
                if (/cookie/i.test(name)) {
                    let pairs = s.split(';')
                    if (/^set-cookie$/i.test(name)) {
                        pairs = pairs.slice(0, 1)
                    }
                    for (let p of pairs) {
                        r.push(p.slice(p.indexOf('=') + 1).trim().replace(/^"|"$/g, ''))
                    }
                }
            }
        }
    }
    catch (err) {}
    return r
}


//preParse, 比照URL解析器讀取前之正規化: 移除tab與換行, 去掉開頭之控制字元與空白
function preParse(url) {
    //eslint-disable-next-line no-control-regex
    return url.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, '')
}


//RE_SCHEME, 網址帶方案: 已知方案, 或任意方案接「//」
let RE_SCHEME = /^(?:(?:https?|file|data|blob):|[a-z][a-z0-9+.-]*:[/\\]{2})/i


//hasUserinfoNoScheme, 帶帳密段卻沒有方案(如user:pass@host): 請求必然失敗, 或於使用端設有axios之baseURL時整段被當成相對路徑連同密碼送至該伺服器
function hasUserinfoNoScheme(url) {
    let s = preParse(url)
    let i = s.search(/[:/\\?#]/) //第一個分隔字元為「:」且其後有「@」(單一回溯之正則於大量冒號之輸入為平方時間)
    return s[i] === ':' && s.indexOf('@', i + 1) >= 0 && !RE_SCHEME.test(s)
}


//queryValuesOf, 網址字串中全部查詢參數之值(無「=」者整段即值), 原字面與解析後字面兩種寫法皆取, '+'另取空白形
//true、false、null不列: 否則錯誤值中同字一併被取代
function queryValuesOf(s) {
    let r = []
    if (!isestr(s)) {
        return r
    }
    let list = [s]
    try {
        list.push(new URL(s, 'http://wdf.invalid').href)
    }
    catch (err) {} //解析不了者只取原字面
    for (let u of list) {
        let q = u.split('#')[0]
        let i = q.indexOf('?')
        if (i < 0) {
            continue
        }
        for (let part of q.slice(i + 1).split('&')) {
            let v = part.slice(part.indexOf('=') + 1)
            if (!/^(?:true|false|null)$/i.test(v)) {
                r.push(v, v.replace(/\+/g, ' '))
            }
        }
    }
    return r
}


//RE_AUTHORITY, 網址開頭之方案與斜線、帳密段(第1組)、主機段(含埠), 各部分皆可缺
//斜線之間容許tab與換行, 供直接對原字面取帳密段(正規化後之字串本無此二者)
let RE_AUTHORITY = /^(?:[^/\\?#:@]*:)?[/\\\t\n\r]*((?:[^/\\?#]*@)?)[^/\\?#]*/


//urlSecretsOf, 網址之帳密段之秘密來源{ urls, values }(查詢參數值另由queryValuesOf取)
//主機段代換為虛擬主機後解析: 主機或埠寫法錯誤、相對與協定相對、漏寫斜線或方案之網址亦取得到(帳密段之後恆為合法主機); 虛擬主機不出現於錯誤值, getDiagSecrets把無帳密網址之主機當憑證亦無妨
//只有帳號而無密碼之帳密段即權杖, 另以values列入(解碼形由getDiagSecrets衍生)與其Basic標頭形式; 單獨帳號getDiagSecrets不列入對外錯誤值之遮罩清單
//帳密段之原字面另以values列入: 解析器剔除其內之tab與換行, 錯誤值之config.url等仍是原字面
function urlSecretsOf(url) {
    let u = new URL(preParse(url).replace(RE_AUTHORITY, 'http://$1wdf.invalid'))
    let info = RE_AUTHORITY.exec(url)[1].slice(0, -1)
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


//releaseBody, 放棄回應本體以釋放連線: Node串流(http adapter)以destroy(), Web ReadableStream(fetch adapter, 建置產物內嵌之axios走此)以cancel(); 已被讀取端鎖定之串流由讀取端取消, 此處之拒絕略過
function releaseBody(data) {
    if (isfun(data?.destroy)) {
        data.destroy()
    }
    else if (isfun(data?.cancel)) {
        data.cancel().catch(() => {})
    }
}


//maskErr, 外來之錯誤值交出前移除憑證(網址之帳密與全部查詢參數值、帶憑證之請求標頭與回應之Set-Cookie): 無可遮者原物件原樣, 有者為同類別之副本
function maskErr(err, url, headers, res) {

    //網址之帳密; 取不到即無法判定可遮者, 不交出原錯誤(比照maskDiagErr回固定之Error), 回應本體一併放棄
    let ss = null
    try {
        ss = urlSecretsOf(url)
    }
    catch (errUrl) {
        try {
            releaseBody(err?.response?.data)
        }
        catch (errRelease) {}
        return new Error('***')
    }

    //各來源之標頭: 呼叫端給的、請求實際送出的(含axios.defaults)、回應的
    let values = [...ss.values]
    for (let get of [() => headers, () => err?.config?.headers, () => err?.response?.headers, () => res?.config?.headers, () => res?.headers]) {
        try {
            values.push(...credsOfHeaders(get()))
        }
        catch (errGet) {}
    }

    //各來源之查詢參數值: 呼叫端之網址、請求設定之網址(攔截器可改寫)、實際送出之路徑(含axios.defaults.params)、轉址途中之網址、超過轉址次數時未跟隨之下一跳、未跟隨之轉址
    let rq = () => err?.request ?? res?.request
    for (let get of [
        () => url,
        () => (err?.config ?? res?.config)?.url,
        () => rq()?.path,
        () => rq()?._currentUrl,
        () => rq()?._currentRequest?.res?.headers?.location,
        () => err?.response?.headers?.location,
    ]) {
        try {
            values.push(...queryValuesOf(get()))
        }
        catch (errGet) {}
    }

    return keepBody(err, maskDiagErr(err, getDiagSecrets({ urls: ss.urls, values })))
}


/**
 * 下載檔案
 *
 * 先寫入與fp同資料夾之暫存檔(檔名以目標檔名為前綴、每次不同、副檔名為tmp)，完整下載後才改名取代fp，故下載中斷、逾時、失敗或傳輸中進度回調拋錯時，fp原有之檔案不受影響且不殘留暫存檔(清除暫存檔為盡力而為，被他程序占用而刪不掉時可能殘留)；成功時fp若已存在則被取代為新檔(非就地覆寫，指向舊檔之硬連結仍保有舊內容)。
 * 連結：fp之上層資料夾(任一層)為指向資料夾之連結(符號連結、junction)時照常下載，為失效之連結或指向檔案之連結時reject；fp本身為指向資料夾之連結時視為資料夾而拒收，為指向檔案之連結或失效之連結時不經之寫入、下載完成後拒收。
 * 只接受2xx回應：3xx(如maxRedirects為0而未跟隨之轉址)與4xx、5xx皆reject(AxiosError，不寫檔)。
 * 失敗之reject值：本函數自行檢查之失敗(url、fp、建立資料夾、暫存檔、存檔)為固定說明字串(不含輸入值)；其餘(連線、狀態碼、傳輸中斷、逾時、funProg拋錯等)為外來之錯誤值，交出前移除本次呼叫之憑證(網址之帳密、url與轉址後網址及實際送出路徑之全部查詢參數值、名稱帶憑證字樣之請求標頭值與回應之Set-Cookie；查詢參數值長度4以上者才取代，true、false、null除外，錯誤值中同字之其他文字亦一併取代)：無可遮且無不可檢查之內容者為原值(同一物件)，否則為同類別之副本(保留message、code、response.status與response.headers；axios自行拋出之錯誤因config、request無法完整檢查，通常為副本)，非2xx回應之response.data仍為可讀之串流；無法判定可遮者時reject固定之Error('***')。
 * url、fp無效時(含帶帳密段而無方案之url、檔名超過長度上限之fp)於發出請求之前即reject；opt為一般物件才讀取，各鍵給了而不合法者視為未給、改用預設(opt.debug為true時另輸出警告)。
 *
 * 進度回報(opt.funProg)：回應帶有效之content-length且內容未經傳輸中解壓時，prog為已下載量/總量x99(最高99%)，na為總量；總量未知(缺標頭、標頭無效或為0、回應經解壓而標頭為壓縮後大小)時prog恆為0、na為0；完成後固定回報(100, 已下載量, 已下載量)，失敗時不再回報(含已排程之節流呼叫)；此最後一次回報發生於fp已被取代之後，其拋錯仍使Promise以該錯誤reject，但檔案已完整存入fp。
 *
 * @param {String} url 輸入檔案網址字串，須為非空字串；帶帳密段(使用者:密碼@)者須帶方案(如https://)
 * @param {String} fp 輸入儲存檔案路徑字串，須為非空白之檔案路徑(不以分隔字元結尾，不為'.'、'..'、磁碟根、分享根或裝置路徑，最末段不含控制字元與<>:"|?*、尾端非點或空白、非Windows保留裝置名如nul、con.txt，各平台皆同；最末段長度於Windows不超過255個UTF-16碼元、其他平台不超過255個UTF-8位元組；整段路徑之長度不檢查)，且非資料夾；上層資料夾不存在則建立
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {Function} [opt.funProg=null] 輸入回傳進度函數，傳入參數為prog代表進度百分比、nn代表當前已下載位元組數、na代表全部位元組數(總量未知時為0)，預設null
 * @param {Number} [opt.timeout=300000] 輸入逾時毫秒數，須為0至2147483647之數字(0為不逾時)，無效則用預設，預設300000(5分鐘)
 * @param {Number} [opt.maxRedirects=5] 輸入最多跟隨轉址次數，須為非負整數(0為不跟隨，回應為3xx時reject)，無效則用預設，預設5
 * @param {Object} [opt.headers={}] 輸入請求標頭，須為一般物件或AxiosHeaders(含其他axios副本建立者)，無效則用預設，預設{}
 * @param {Boolean} [opt.debug=false] 輸入是否輸出opt非預期輸入之警告，須恰為true才生效，預設false
 * @param {Function} [opt.funLog=null] 輸入警告輸出函數，格式為(msg, { fn, reason, key })，未給則用console.warn，預設null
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

    //check fp, 先於任何副作用(建立資料夾、發出請求)
    let msgFp = chkFp(fp)
    if (msgFp !== '') {
        return Promise.reject(msgFp)
    }

    //opt, 只讀自有屬性且每鍵只取一次, 給了而不合法者視為未給改用預設
    let rd = getOptReader('w-dwload-file WDwloadFile', opt, { known: ['funProg', 'timeout', 'maxRedirects', 'headers'] })
    let funProg = rd('funProg', null, isfun, 'a function', 'null')
    let timeout = rd.num('timeout', TIMEOUT_DEF, { use: 'timer' }, 'a number from 0 to 2147483647')
    let maxRedirects = rd.int('maxRedirects', MAX_REDIRECTS_DEF, { min: 0 }, 'a non-negative integer')
    let headers = rd('headers', {}, isHeaders, 'a plain object or AxiosHeaders', '{}')

    //bFunProg
    let bFunProg = isfun(funProg)

    //fd, 上層資料夾(純檔名時getPathParent回空字串, 即工作目錄, 不需建立); 指向資料夾之連結(符號連結、junction)視為資料夾
    let fd = getPathParent(fp)
    if (isestr(fd) && !fsIsFolder(fd, { followLink: true })) {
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
            validateStatus: s => s >= 200 && s < 300,
        })
    }
    catch (err) {
        throw maskErr(err, url, headers, null)
    }

    //nnTotal, 總量未知為0; 回應經傳輸中解壓(資料流不是原始回應)時content-length為壓縮後大小, 與計數之位元組不同口徑, 視為未知
    let nnTotal = 0
    if (res.data instanceof http.IncomingMessage) {
        let cl = res.headers['content-length']
        if (isenum(cl, { gt: 0 })) {
            nnTotal = Number(cl)
        }
    }

    //throttle限制每秒觸發一次
    let funProgThrottle = null
    if (bFunProg) {
        funProgThrottle = throttle((prog, nn, nnTotal) => {
            funProg(prog, nn, nnTotal)
        }, 1000, { leading: true, trailing: true })
    }

    // 計數並回報進度
    let nn = 0
    let progressTap = new Transform({
        transform(chunk, _enc, cb) {
            nn += chunk.length
            if (bFunProg) {
                let prog = nnTotal > 0 ? nn / nnTotal * 99 : 0 //最高99%, 最後100%由最後完成階段觸發; 總量未知則為0
                funProgThrottle(prog, nn, nnTotal)
            }
            cb(null, chunk)
        }
    })

    //fpTmp, 暫存檔, 完整下載後才改名取代fp
    let fpTmp = tmpPathOf(fp)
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
            ws //寫入暫存檔
        )

        //改名取代fp(既有檔在此刻才被取代; 失敗時原檔不動)
        msgFail = 'failed to save the file to fp'
        chkFsResult(fsRenameFileSafe(fpTmp, fp, { overwrite: true }), msgFail)
    }
    catch (err) {

        //失敗: 取消已排程之節流呼叫(不得於失敗後再回報進度), 釋放連線, 清除本次建立之暫存檔
        funProgThrottle?.cancel?.()
        releaseBody(res.data)
        if (created) {
            try {
                fs.unlinkSync(fpTmp)
            }
            catch (errUnlink) {} //暫存檔已不存在亦視為已清除
        }

        //本函數自行之檔案步驟失敗以固定說明字串reject, 其餘為外來錯誤(遮蔽憑證後交出)
        if (msgFail !== '') {
            return Promise.reject(msgFail)
        }
        throw maskErr(err, url, headers, res)
    }

    //funProg
    if (bFunProg) {
        funProgThrottle?.cancel?.() //清掉throttle已觸發排程
        try {
            funProg(100, nn, nn)
        }
        catch (err) {
            throw maskErr(err, url, headers, res)
        }
    }

    return 'ok'
}


export default WDwloadFile
