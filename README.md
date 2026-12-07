# w-dwload-file
A download tool for file.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-dwload-file.svg?style=flat)](https://npmjs.org/package/w-dwload-file) 
[![license](https://img.shields.io/npm/l/w-dwload-file.svg?style=flat)](https://npmjs.org/package/w-dwload-file) 
[![npm download](https://img.shields.io/npm/dt/w-dwload-file.svg)](https://npmjs.org/package/w-dwload-file) 
[![npm download](https://img.shields.io/npm/dm/w-dwload-file.svg)](https://npmjs.org/package/w-dwload-file) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-dwload-file.svg)](https://www.jsdelivr.com/package/npm/w-dwload-file)

## 定位

以HTTP下載檔案並回報進度之工具

## 何時用 / 不適用

- 適用:把單一網址之檔案下載到本機;中斷、逾時或失敗時不破壞原有檔案(先寫暫存檔,完整下載後才改名取代)
- 適用:需要下載進度回呼
- 適用:需要自訂請求標頭、逾時或轉址次數
- 不適用:影音串流(m3u8、YouTube 等),請用 w-dwload-dlp
- 不適用:FTP、SFTP,請用 w-ftp
- 不適用:斷點續傳或分段平行下載

## API 一覽
<!-- wpt:api:start -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WDwloadFile | url, fp, [opt], [opt.funProg], [opt.timeout], [opt.maxRedirects], [opt.headers], [opt.debug], [opt.funLog] | 下載檔案 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-dwload-file
```

#### Example:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-dwload-file/blob/master/g.mjs)]
```alias
import fs from 'fs'
import WDwloadFile from './src/WDwloadFile.mjs'

async function test() {

    //url
    let url = `https://cdn.jsdelivr.net/npm/w-demores/res/video/aigen.mp4`

    //fp
    let fp = './abc.mp4'

    //funProg
    let funProg = (prog, nn, na) => {
        console.log('prog', `${prog.toFixed(2)}%`, nn, na)
    }

    //WDwloadFile
    await WDwloadFile(url, fp, {
        funProg,
    })

    //len
    let len = fs.statSync(fp).size
    console.log('len', len)

    console.log('done:', fp)
}
test()
    .catch((err) => {
        console.log('catch', err)
    })
// prog 0.97% 1378 140769
// prog 100.00% 140769 140769
// len 140769
// done: ./abc.mp4
```

## 測試之網路需求

`npm test`(`mocha --parallel`)**不需外網**,斷網環境下亦全綠:

| 測試 | 需要 | 說明 |
|---|---|---|
| `WDwloadFile.test.mjs`(`download`、`download funProg`,僅 Windows 執行) | 無需外網 | 樣本(`w-demores` 之 `res/video/aigen.mp4`,140769 位元組,sha256 `3af7e794…b70b`,與 jsDelivr 上之檔逐位元相同,2026-11-25 核對)存於 `test/fixtures/aigen.mp4`,由本機 HTTP 服務(`test/tools/sampleServer.mjs`,只綁 `127.0.0.1`,埠由作業系統配發)供應,不連 CDN;測試期間 axios 之對外請求一律經不通之代理(只有 `127.0.0.1`、`localhost` 直連),與網路是否暢通無關(任何對外請求即連線失敗).限制:該代理只截斷會讀代理環境變數之請求(axios),不宣稱程序整體零對外請求;第二列之守門測試只證明測試與工具之原始碼內無外部網址 |
| `api-WDwloadFile.test.mjs` | 無需外網 | 下載缺陷之重現與修正驗證(傳輸中斷與逾時、壓縮回應、轉址與狀態碼、無 `Content-Length`、無效 `fp`、`opt`),全部由 `test/tools/sampleServer.mjs` 之本機服務供應(含分塊無長度、gzip、轉址、傳輸中斷線、傳輸中暫停等路徑),axios 之對外請求同樣一律經不通之代理 |
| `api-sampleServer.test.mjs`、`unit-testNetworkGuard.test.mjs` | 無需外網 | 本機樣本服務與代理隔離之自身測試;靜態掃描測試與工具不含 CDN 網域或非本機網址、真跑 `WDwloadFile` 之測試檔皆接上本機服務與隔離 |

本說明上方之範例與 `src/WDwloadFile.mjs` 之 JSDoc 範例仍以 jsDelivr 之網址為例,屬使用說明,不屬測試.

## 用法


下列範例以本機伺服器示範(實際使用時把 `url` 換成要下載之網址;改寫自 `g.mjs`):

```js
import fs from 'fs'
import http from 'http'
import WDwloadFile from 'w-dwload-file'

async function test() {

    //本機示範伺服器
    let buf = Buffer.alloc(200000, 'a')
    let server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-length': buf.length })
        res.end(buf)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    let url = `http://127.0.0.1:${server.address().port}/demo.bin`

    //WDwloadFile, 上層資料夾不存在會自動建立
    let fp = './demo/demo.bin'
    await WDwloadFile(url, fp, {
        funProg: (prog, nn, na) => console.log('prog', `${prog.toFixed(2)}%`, nn, na),
        timeout: 60000,
    })
    console.log('len', fs.statSync(fp).size)

    server.close()
}
test()
    .catch((err) => {
        console.log('catch', err)
    })
```

## Breaking changes

### After 1.0.74
- **Atomic save**: the download is written to a temporary file in the folder of `fp` (`<fp>.<pid>-<time>-<random>.tmp`) and renamed over `fp` only when it is complete. A download that fails or is interrupted (connection cut, timeout, a `funProg` that throws while downloading, ...) no longer truncates or removes an existing `fp`, and leaves no partial file or temporary file (removing the temporary file is best effort: on Windows a temporary file that another process holds open cannot be deleted and may remain). When the download succeeds an existing `fp` is replaced by a new file (not overwritten in place), so a hard link to the old file keeps the old content and the old file's attributes are not kept. An `fp` that is a link (symbolic link, junction) is not written through: the download is rejected with `failed to save the file to fp` after the transfer, and the link is left untouched. An `fp` held open by another process on Windows is now only detected at the end of the transfer.
- **`fp` is checked before the request**: `fp` must be a non-blank string without NUL characters, must not end with `/` or `\`, and must not be an existing folder. Otherwise the call rejects with a fixed string (`invalid fp: must be a non-empty string`, `invalid fp: must not contain a NUL character`, `invalid fp: must be a non-blank string` or `invalid fp: must be a file path`) before any request is sent or any folder is created. Previously an invalid `fp` was only detected after the request had been sent.
- **Folder of `fp`**: if the missing folder of `fp` cannot be created, the call rejects with `failed to create the folder of fp` before the request (previously the error was ignored and the write failed later). A bare file name (no folder part) needs no folder.
- **Only 2xx responses are saved**: a 3xx response that is not followed (for example `maxRedirects: 0`, or a 3xx without `Location`) now rejects with the axios error (`error.response.status` is the status) instead of saving the redirect body as the file. 4xx and 5xx responses reject as before.
- **Progress with an unknown total**: when the response has no valid `content-length` (missing, `0` or not a number) `funProg` is called with `prog` 0 and `na` 0 while downloading (previously `prog` was `Infinity`), and finally with `(100, nn, nn)` where `nn` is the downloaded size (previously `(100, 0, 0)`). Responses that are transparently decompressed (`Content-Encoding` gzip, deflate, br) have a `content-length` of the compressed size, so their total is unknown as well (previously `prog` could exceed 100 and the final call reported the compressed size). Progress for responses with a valid, uncompressed `content-length` is unchanged.
- **No progress report after a failure**: when the download fails, a throttled `funProg` call that was still scheduled is cancelled; `funProg` is not called after the returned promise has rejected. The final report `funProg(100, nn, nn)` is made after `fp` has been replaced: if it throws, the returned promise rejects with that error, but the complete file is already saved to `fp`.
- **`opt` is read with `getOptReader`**: `opt` must be a plain object, `undefined` or `null`; anything else (class instances, arrays, `Map`, functions, revoked proxies, ...) is treated as empty, and only own properties are read. A key that is given but not valid is treated as not given and uses its default (with `opt.debug: true` a warning is printed once per key per process): `funProg` must be a function; `timeout` must be a number or a numeric string from 0 to 2147483647 (milliseconds, 0 is no timeout, default 300000) and is converted to a number; `maxRedirects` must be a non-negative integer or an integer string (default 5; 0 does not follow redirects); `headers` must be a plain object or an `AxiosHeaders` instance, including one made by another copy of axios (default `{}`). Previously these values were passed to axios as they were.
- **Rejection values**: failures detected by this package itself (`url`, `fp`, the folder of `fp`, the temporary file, saving the file) reject with a fixed string; the other failures (connection, status code, interrupted transfer, timeout, an exception thrown by `funProg`) reject with the original error object as before.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwload-file/global.html).
