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
| `api-WDwloadFile.test.mjs` | 無需外網 | 下載缺陷之重現與修正驗證(傳輸中斷與逾時、壓縮回應、轉址與狀態碼、無 `Content-Length`、無效 `fp`、`opt`、連結目錄、暫存檔、拒絕值不含憑證),由 `test/tools/sampleServer.mjs` 之本機服務供應(含分塊無長度、gzip、轉址、傳輸中斷線、傳輸中暫停、帶 `Set-Cookie` 等路徑),連線錯誤、逾時與連線釋放之案另以只綁 `127.0.0.1` 之自建服務重現,axios 之對外請求同樣一律經不通之代理 |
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

### After 1.0.84
- **Links above `fp`**: a parent folder of `fp` that is a link to a folder (symbolic link or junction) is now used as a folder (previously the call rejected with `failed to create the folder of fp`). A parent that is a dangling link or a link to a file is still rejected with that message before the request.
- **Stricter `fp`**: besides the previous rules, `fp` now has to be a path a file can be written to (judged from the string, the same on every platform). Rejected with `invalid fp: must be a file path` before the request: a last segment `.` or `..`, a UNC server or share root, a `\\.\` device path, a `\\?\` path that is neither a drive nor a UNC path, a remote named pipe, and a last segment that is not a valid Windows file name (control characters or `<>:"|?*`, a trailing dot or space, a reserved device name such as `nul` or `con.txt`). A link to a folder given as `fp` is treated as a folder and rejected before the request (previously `failed to save the file to fp` after the transfer). A link to a file or a dangling link given as `fp` behaves as before.
- **Temporary file name**: the temporary file is in the folder of `fp`, has a new name on every call and ends with `.tmp` (long file names no longer make it fail with `failed to create the temporary file`).
- **`url` message**: an empty or non-string `url` rejects with `invalid url: must be a non-empty string` (previously `url is not a file`).
- **User info needs a scheme**: a `url` that has `user:password@` but no scheme (`user:password@host/file`) rejects with `invalid url: must include a scheme such as "https://" when it contains user info` before any request. Previously it was passed to axios, which failed, or, when the application had set an axios `baseURL`, sent the whole string, password included, as a path to that server. The same rule applies to a relative `url` whose first segment has a `:` followed later by `@`.
- **File name length**: the last segment of `fp` may be at most 255 UTF-16 code units on Windows and 255 UTF-8 bytes elsewhere; a longer one rejects with `invalid fp: must be a file path whose file name is at most 255 UTF-16 code units` (or `... 255 UTF-8 bytes`) before the request (previously the download ran and saving failed). The length of the whole path is not checked.
- **No credentials in rejection values**: in errors coming from outside this package (connection, status code, interrupted transfer, timeout, `funProg`), the following credentials **of that call** are replaced with `***`: the password in the URL userinfo (or the user name when there is no password, as it is then a token), both as sent and as written (the URL parser drops tabs and line breaks inside it); **the value of every query parameter** of `url`, whatever the parameter is called, and likewise of the URL an axios interceptor rewrote, of the path actually sent (Node adapter) and of redirect targets; the values of request headers whose name looks like a credential (`cookie`, `authorization`, `token`, `secret`, `password`, `session`, `api-key`, `...-key`, etc.), including those added by `axios.defaults`; and the response `Set-Cookie`. A query value is replaced only when it has at least 4 characters and is not `true`, `false` or `null`; any other text equal to a replaced value is replaced too, so a common value (`?format=json`) also masks that word elsewhere in the error. A value with nothing to remove and nothing that cannot be checked is rejected unchanged. Otherwise a copy of the same class is rejected that keeps `message`, `code`, `response.status` and `response.headers`; errors that axios raises itself are normally such copies, because their `config` and `request` cannot be checked completely (`axios.isAxiosError` still holds, but `config` and `request` are copies rather than the live objects). The `response.data` of a non-2xx response is still readable: a Node stream whose `destroy()` releases the connection, or, when axios uses its fetch adapter (the built `dist` currently does), a web `ReadableStream` whose `cancel()` does. If the credentials of `url` cannot be determined, the rejection value is `Error('***')`.
- **What the masking does not cover**: only the credentials of the failed call are known to it. Since 1.0.86 (wsemi 1.9.116) shared connection objects are not walked: the HTTP agent, sockets and the like read `'[Object]'` in a rejection value, so an axios error that refers to them (normal in Node) is rejected as a copy, `error.request` is not the live request, and it no longer carries the URL of another download that was running at the same time. An agent that does not extend `http.Agent` and keeps its requests in a structure of its own is still walked and could carry them.
- **Failures in the built `dist`**: a download that failed after the response started (connection cut, timeout, a `funProg` that throws while downloading, the temporary file cannot be created) rejected with `TypeError: ... destroy is not a function` and could leave the temporary file behind; it now rejects with its own error or fixed message and removes the temporary file.
- **The built `dist` differs from `src`**: the published bundle inlines the browser build of axios, so in it `maxRedirects` only has an effect when it is `0`, the total reported while transferring is always `0`, a connection error has the code `ERR_NETWORK`, and the axios configuration of the application (`axios.defaults`, interceptors) does not apply to it.

### After 1.0.86
- **`fp` is judged by wsemi `fsChkFileTarget`**: the checks on the string are unchanged, the checks on what is on disk are stricter and some messages changed:
  - an existing folder, or a link to a folder, now rejects with `invalid fp: must be a file or not exist` (previously `invalid fp: must be a file path`);
  - also rejected with that message before the request: a dangling or looping link, on Windows a junction that points to a file, a FIFO, socket or device file, and a path whose state cannot be read (a file locked by the system, a path longer than the system allows, ...). Previously the request was made and the failure came later;
  - a parent of `fp` that is a file, a dangling link or a link to a file now rejects with `invalid fp: must be under a folder` (previously `failed to create the folder of fp`, which now only reports a folder that could not be created for another reason);
  - a file name over the limit rejects with `invalid fp: file name too long` (previously `invalid fp: must be a file path whose file name is at most 255 UTF-16 code units` or `... UTF-8 bytes`); the limit is unchanged.
- **Query values in rejection values follow wsemi `getDiagSecrets` with `queryValues: 'all'`**: every value is still masked, and in addition the parts of a value separated by `;` are masked on their own, and text after a `?` inside the fragment is treated as a query. For a URL other than the `url` you passed (rewritten by an interceptor, the path actually sent, a redirect target) the `user:password` pair (also Base64) is masked too when the query has both, and a query that contains `@` also masks the pieces around it, which may include a host name (for `url` this was already so).

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwload-file/global.html).
