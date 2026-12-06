import fs from 'fs'
import http from 'http'
import { randomBytes } from 'crypto'
import { pipeline } from 'stream/promises'
import { Transform } from 'stream'
import throttle from 'lodash-es/throttle.js'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isenum from 'wsemi/src/isenum.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getPathParent from 'wsemi/src/getPathParent.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsRenameFileSafe from 'wsemi/src/fsRenameFileSafe.mjs'
import axios from 'axios'


//TIMEOUT_DEF, 逾時預設5分鐘
let TIMEOUT_DEF = 5 * 60 * 1000


//MAX_REDIRECTS_DEF, 最多轉址次數預設
let MAX_REDIRECTS_DEF = 5


//isHeaders, opt.headers之檢測: 一般物件、axios之AxiosHeaders實例(類別實例, 不可用isPlainObj)、或其他axios副本(版本不同或重複安裝)之AxiosHeaders實例(以標籤'AxiosHeaders'辨識, 與axios自身之辨識一致)
function isHeaders(v) {
    return isPlainObj(v) || v instanceof axios.AxiosHeaders || Object.prototype.toString.call(v) === '[object AxiosHeaders]'
}


//chkFp, 檢查儲存檔案路徑, 回傳說明字串, 有效為''(不回顯輸入值)
function chkFp(fp) {

    //非空字串、非純空白、不含NUL
    let msg = chkPath(fp, 'fp', { nonBlank: true })
    if (msg !== '') {
        return msg
    }

    //須為檔案路徑: 不得以分隔字元結尾, 且不得為既存資料夾(含'.'、'..'、磁碟機), 否則下載完成後才無法存檔
    if (/[\\/]$/.test(fp) || fsIsFolder(fp)) {
        return 'invalid fp: must be a file path'
    }

    return ''
}


//tmpPathOf, 與fp同資料夾之暫存檔路徑(同卷, 改名才能取代既有檔), 名稱每次唯一: '<fp>.<行程pid>-<時間base36>-<隨機6碼十六進位>.tmp'
function tmpPathOf(fp) {
    return `${fp}.${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}.tmp`
}


/**
 * 下載檔案
 *
 * 先寫入與fp同資料夾之暫存檔，完整下載後才改名取代fp，故下載中斷、逾時、失敗或傳輸中進度回調拋錯時，fp原有之檔案不受影響且不殘留暫存檔(清除暫存檔為盡力而為，被他程序占用而刪不掉時可能殘留)；成功時fp若已存在則被取代為新檔(非就地覆寫，指向舊檔之硬連結仍保有舊內容)，fp為連結(符號連結等)時拒收。
 * 只接受2xx回應：3xx(如maxRedirects為0而未跟隨之轉址)與4xx、5xx皆reject(AxiosError，不寫檔)。
 * 失敗之reject值：本函數自行檢查之失敗(url、fp、建立資料夾、暫存檔、存檔)為固定說明字串(不含輸入值)，其餘(連線、狀態碼、傳輸中斷、逾時、funProg拋錯等)為原錯誤物件。
 * fp無效時於發出請求之前即reject；opt為一般物件才讀取，各鍵給了而不合法者視為未給、改用預設(opt.debug為true時另輸出警告)。
 *
 * 進度回報(opt.funProg)：回應帶有效之content-length且內容未經傳輸中解壓時，prog為已下載量/總量x99(最高99%)，na為總量；總量未知(缺標頭、標頭無效或為0、回應經解壓而標頭為壓縮後大小)時prog恆為0、na為0；完成後固定回報(100, 已下載量, 已下載量)，失敗時不再回報(含已排程之節流呼叫)；此最後一次回報發生於fp已被取代之後，其拋錯仍使Promise以該錯誤reject，但檔案已完整存入fp。
 *
 * @param {String} url 輸入檔案網址字串
 * @param {String} fp 輸入儲存檔案路徑字串，須為非空白字串、非資料夾，上層資料夾不存在則建立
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
        return Promise.reject('url is not a file')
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

    //fd, 上層資料夾(純檔名時getPathParent回空字串, 即工作目錄, 不需建立)
    let fd = getPathParent(fp)
    if (isestr(fd) && !fsIsFolder(fd)) {
        try {
            chkFsResult(fsCreateFolder(fd), 'failed to create the folder of fp')
        }
        catch (err) {
            return Promise.reject(err.message)
        }
    }

    //以stream方式下載, 只接受2xx(3xx為未跟隨之轉址, 不是檔案)
    let res = await axios.get(url, {
        responseType: 'stream',
        timeout,
        maxRedirects,
        headers,
        validateStatus: s => s >= 200 && s < 300,
    })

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
        res.data.destroy()
        if (created) {
            try {
                fs.unlinkSync(fpTmp)
            }
            catch (errUnlink) {} //暫存檔已不存在亦視為已清除
        }

        //本函數自行之檔案步驟失敗以固定說明字串reject, 其餘為原錯誤
        if (msgFail !== '') {
            return Promise.reject(msgFail)
        }
        throw err
    }

    //funProg
    if (bFunProg) {
        funProgThrottle?.cancel?.() //清掉throttle已觸發排程
        funProg(100, nn, nn)
    }

    return 'ok'
}


export default WDwloadFile
