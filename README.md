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
| WDwloadFile | url, fp, [opt], [opt.funProg], [opt.timeout], [opt.maxRedirects], [opt.headers], [opt.signal], [opt.debug], [opt.funLog] | 下載檔案 |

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

使用須知:

- **進度之總量**:只有 Node 之 http adapter、內容未經傳輸中解壓且 `content-length` 有效(純十進位數字、大於 0 之安全整數)者,傳輸中才有總量;其餘(缺標頭、壓縮回應、axios 採 fetch 等其他 adapter)傳輸中之 `prog` 與 `na` 皆為 0.完成時固定回報 `(100, nn, nn)`.
- **`funProg` 不影響下載**:其拋錯或回傳之 Promise 被拒時,下載與其後之回報照常,故不能以拋錯中止下載(取消用 `opt.signal`);每次下載只輸出第 1 次之失敗(`opt.funLog`,未給則 `console.warn`).
- **取消下載**:給 `opt.signal`(`AbortSignal`),於取代 `fp` 之前中止即取消:釋放連線、清除暫存檔、不再回報進度、`fp` 原有之檔案不變,reject 值為該 signal 之 `reason`.呼叫時已中止者不發出請求、不建立資料夾;`fp` 已被取代之後才中止者不影響結果.給了而非 `AbortSignal` 者拒收.可於 `funProg` 內呼叫 `abort()`:傳輸中之回報每 1000 毫秒至多 1 次,全部收完而尚有未送出之回報時,於取代 `fp` 之前送出,故下例對 1 秒內傳完之檔案亦有效:

  ```js
  let ac = new AbortController()
  let funProg = (prog, nn) => {
      if (nn > 100 * 1024 * 1024) {
          ac.abort(new Error('file too large'))
      }
  }
  await WDwloadFile(url, fp, { signal: ac.signal, funProg }) //超過100MB者reject上列之Error
  ```
- **應用程式之 axios 全域設定**:以原始碼 `src/WDwloadFile.mjs` 使用且與應用程式共用同一份 axios 者,`axios.defaults`(含 `axios.defaults.signal`)與攔截器對下載生效;本函數自行指定之項目(`timeout`、`maxRedirects`、`headers`、回應型別、可接受之狀態碼,以及有給之 `opt.signal`)以本函數者為準.以 `axios.defaults.signal` 能否中止,由所用之 adapter 決定;要確定可取消者用 `opt.signal`.以發布檔 `dist` 使用者,`dist` 自帶一份 axios,應用程式之 `axios.defaults` 與攔截器皆不作用,要取消下載請用 `opt.signal`.
- **請求前即拒收之 `fp`**:字面不是可寫入之檔案路徑、檔名過長、既存資料夾、失效或循環之連結、特殊檔、上層不是資料夾、取不到狀態,以及 Windows 上帶唯讀屬性之既有檔.資料夾權限、磁碟空間與檔案是否被占用不在請求前檢查;已被他程式開著,或於下載期間才被占用、改為唯讀者,於下載完成後之存檔步驟拒絕(`failed to save the file to fp`),原有檔案不變.
- **相對路徑之 `fp`** 於呼叫當下即依工作目錄定位,其後改變工作目錄不影響存檔位置.

## Breaking changes

### After 1.0.74
- **Atomic save**: the download is written to a temporary file in the folder of `fp` (its name starts with the file name of `fp` and ends with `.tmp`) and renamed over `fp` only when it is complete. A download that fails or is interrupted (connection cut, timeout, ...) no longer truncates or removes an existing `fp`, and leaves no partial file or temporary file (removing the temporary file is best effort: on Windows a temporary file that another process holds open cannot be deleted and may remain). When the download succeeds an existing `fp` is replaced by a new file (not overwritten in place), so a hard link to the old file keeps the old content and the old file's attributes are not kept. An `fp` that is a link (symbolic link, junction) is not written through: the download is rejected with `failed to save the file to fp` after the transfer, and the link is left untouched. An `fp` held open by another process on Windows is now only detected at the end of the transfer.
- **`fp` is checked before the request**: `fp` must be a non-blank string without NUL characters, must not end with `/` or `\`, and must not be an existing folder. Otherwise the call rejects with a fixed string (`invalid fp: must be a non-empty string`, `invalid fp: must not contain a NUL character`, `invalid fp: must be a non-blank string` or `invalid fp: must be a file path`) before any request is sent or any folder is created. Previously an invalid `fp` was only detected after the request had been sent.
- **Folder of `fp`**: if the missing folder of `fp` cannot be created, the call rejects with `failed to create the folder of fp` before the request (previously the error was ignored and the write failed later). A bare file name (no folder part) needs no folder.
- **Only 2xx responses are saved**: a 3xx response that is not followed (for example `maxRedirects: 0`, or a 3xx without `Location`) now rejects with the axios error (`error.response.status` is the status) instead of saving the redirect body as the file. 4xx and 5xx responses reject as before.
- **Progress with an unknown total**: when the response has no valid `content-length` (missing, `0` or not a number) `funProg` is called with `prog` 0 and `na` 0 while downloading (previously `prog` was `Infinity`), and finally with `(100, nn, nn)` where `nn` is the downloaded size (previously `(100, 0, 0)`). Responses that are transparently decompressed (`Content-Encoding` gzip, deflate, br) have a `content-length` of the compressed size, so their total is unknown as well (previously `prog` could exceed 100 and the final call reported the compressed size). Progress for responses with a valid, uncompressed `content-length` is unchanged.
- **No progress report after a failure**: when the download fails, a throttled `funProg` call that was still scheduled is cancelled; `funProg` is not called after the returned promise has rejected. The final report `funProg(100, nn, nn)` is made after `fp` has been replaced. For a `funProg` that throws, see "After 1.0.94".
- **`opt` is read with `getOptReader`**: `opt` must be a plain object, `undefined` or `null`; anything else (class instances, arrays, `Map`, functions, revoked proxies, ...) is treated as empty, and only own properties are read. A key that is given but not valid is treated as not given and uses its default (with `opt.debug: true` a warning is printed once per key per process): `funProg` must be a function; `timeout` must be a number or a numeric string from 0 to 2147483647 (milliseconds, 0 is no timeout, default 300000) and is converted to a number; `maxRedirects` must be a non-negative integer or an integer string (default 5; 0 does not follow redirects); `headers` must be a plain object or an `AxiosHeaders` instance, including one made by another copy of axios (default `{}`). Previously these values were passed to axios as they were.
- **Rejection values**: failures detected by this package itself (`url`, `fp`, the folder of `fp`, the temporary file, saving the file) reject with a fixed string; the other failures (connection, status code, interrupted transfer, timeout) reject with the original error object as before.

### After 1.0.84
- **Links above `fp`**: a parent folder of `fp` that is a link to a folder (symbolic link or junction) is now used as a folder (previously the call rejected with `failed to create the folder of fp`). A parent that is a dangling link or a link to a file is still rejected with that message before the request.
- **Stricter `fp`**: besides the previous rules, `fp` now has to be a path a file can be written to (judged from the string, the same on every platform). Rejected with `invalid fp: must be a file path` before the request: a last segment `.` or `..`, a UNC server or share root, a `\\.\` device path, a `\\?\` path that is neither a drive nor a UNC path, a remote named pipe, and a last segment that is not a valid Windows file name (control characters or `<>:"|?*`, a trailing dot or space, a reserved device name such as `nul` or `con.txt`). A link to a folder given as `fp` is treated as a folder and rejected before the request (previously `failed to save the file to fp` after the transfer). A link to a file or a dangling link given as `fp` behaves as before.
- **Temporary file name**: the temporary file is in the folder of `fp`, has a new name on every call and ends with `.tmp` (long file names no longer make it fail with `failed to create the temporary file`).
- **`url` message**: an empty or non-string `url` rejects with `invalid url: must be a non-empty string` (previously `url is not a file`).
- **User info needs a scheme**: a `url` that has `user:password@` but no scheme (`user:password@host/file`) rejects with `invalid url: must include a scheme such as "https://" when it contains user info` before any request. Previously it was passed to axios, which failed, or, when the application had set an axios `baseURL`, sent the whole string, password included, as a path to that server. The same rule applies to a relative `url` whose first segment has a `:` followed later by `@`.
- **File name length**: the last segment of `fp` may be at most 255 UTF-16 code units on Windows and 255 UTF-8 bytes elsewhere; a longer one rejects with `invalid fp: must be a file path whose file name is at most 255 UTF-16 code units` (or `... 255 UTF-8 bytes`) before the request (previously the download ran and saving failed). The length of the whole path is not checked.
- **No credentials in rejection values**: in errors coming from outside this package (connection, status code, interrupted transfer, timeout), the following credentials **of that call** are replaced with `***`: the password in the URL userinfo (or the user name when there is no password, as it is then a token), both as sent and as written (the URL parser drops tabs and line breaks inside it); **the value of every query parameter** of `url`, whatever the parameter is called, and likewise of the URL an axios interceptor rewrote, of the path actually sent (Node adapter) and of redirect targets; the values of request headers whose name looks like a credential (`cookie`, `authorization`, `token`, `secret`, `password`, `session`, `api-key`, `...-key`, etc.), including those added by `axios.defaults`; and the response `Set-Cookie`. A query value is replaced only when it has at least 4 characters and is not `true`, `false` or `null`; any other text equal to a replaced value is replaced too, so a common value (`?format=json`) also masks that word elsewhere in the error. A value with nothing to remove and nothing that cannot be checked is rejected unchanged. Otherwise a copy of the same class is rejected that keeps `message`, `code`, `response.status` and `response.headers`; errors that axios raises itself are normally such copies, because their `config` and `request` cannot be checked completely (`axios.isAxiosError` still holds, but `config` and `request` are copies rather than the live objects). The `response.data` of a non-2xx response is still readable: a Node stream whose `destroy()` releases the connection, or, when axios uses its fetch adapter, a web `ReadableStream` whose `cancel()` does (the built `dist` uses the Node adapter, see "After 1.0.94"). If the credentials of `url` cannot be determined, the rejection value is `Error('***')`.
- **What the masking does not cover**: only the credentials of the failed call are known to it. Since 1.0.86 (wsemi 1.9.116) shared connection objects are not walked: the HTTP agent, sockets and the like read `'[Object]'` in a rejection value, so an axios error that refers to them (normal in Node) is rejected as a copy, `error.request` is not the live request, and it no longer carries the URL of another download that was running at the same time. An agent that does not extend `http.Agent` and keeps its requests in a structure of its own is still walked and could carry them.
- **Failures in the built `dist`**: a download that failed after the response started (connection cut, timeout, the temporary file cannot be created) rejected with `TypeError: ... destroy is not a function` and could leave the temporary file behind; it now rejects with its own error or fixed message and removes the temporary file.
- **The built `dist` differs from `src`**: the published bundle inlines the browser build of axios, so in it `maxRedirects` only has an effect when it is `0`, the total reported while transferring is always `0`, a connection error has the code `ERR_NETWORK`, and the axios configuration of the application (`axios.defaults`, interceptors) does not apply to it.

### After 1.0.86
- **`fp` is judged by wsemi `fsChkFileTarget`**: the checks on the string are unchanged, the checks on what is on disk are stricter and some messages changed:
  - an existing folder, or a link to a folder, now rejects with `invalid fp: must be a file or not exist` (previously `invalid fp: must be a file path`);
  - also rejected with that message before the request: a dangling or looping link, on Windows a junction that points to a file, a FIFO, socket or device file, and a path whose state cannot be read (a file locked by the system, a path longer than the system allows, ...). Previously the request was made and the failure came later;
  - a parent of `fp` that is a file, a dangling link or a link to a file now rejects with `invalid fp: must be under a folder` (previously `failed to create the folder of fp`, which now only reports a folder that could not be created for another reason);
  - a file name over the limit rejects with `invalid fp: file name too long` (previously `invalid fp: must be a file path whose file name is at most 255 UTF-16 code units` or `... UTF-8 bytes`); the limit is unchanged.
- **Query values in rejection values follow wsemi `getDiagSecrets` with `queryValues: 'all'`**: every value is still masked, and in addition the parts of a value separated by `;` are masked on their own, and text after a `?` inside the fragment is treated as a query. For a URL other than the `url` you passed (rewritten by an interceptor, the path actually sent, a redirect target) the `user:password` pair (also Base64) is masked too when the query has both, and a query that contains `@` also masks the pieces around it, which may include a host name (for `url` this was already so).

### After 1.0.94
- **`funProg` no longer affects the download**: whatever `funProg` throws, and a promise it returns that is rejected, is caught. The download goes on, `funProg` keeps being called, and a download that succeeds resolves with `'ok'` and the complete file. The first failure of each download is reported once, with or without `opt.debug`, through `opt.funLog(msg, { fn, reason, key }, err)` or `console.warn` when no `funLog` is given (`err` is the original error without the credentials of the call). Previously an exception thrown while downloading stopped the download and rejected the call, one thrown by the final report rejected the call although the file was saved, one thrown by a delayed (throttled) report was an uncaught exception, and a rejected promise was an unhandled rejection. **If you threw from `funProg` to stop a download, that no longer works**: use `opt.signal` (next item). If you relied on the rejection to notice a bug in `funProg`, handle the error inside `funProg` or pass `opt.funLog`.
- **New option `opt.signal`** (an `AbortSignal`) cancels a download. Aborting it before `fp` has been replaced rejects the call with `signal.reason`, closes the connection, removes the temporary file, stops the progress reports and leaves an existing `fp` untouched; a signal that is already aborted rejects before any request is sent or any folder is created. Aborting after `fp` has been replaced has no effect. Anything given that is not an `AbortSignal` rejects with `invalid opt.signal: must be an AbortSignal`.
- **The built `dist` now behaves like `src`**: it contains the Node build of axios instead of its browser build, so `maxRedirects` works for every value, the total is reported while transferring, connection errors carry the code of the system (`ECONNREFUSED`, `ECONNRESET`, ...) instead of `ERR_NETWORK`, and the proxy environment variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`) are followed. One difference remains: it has its own copy of axios, so `axios.defaults` and interceptors of the application do not apply to it. The file is larger (about 405 KB instead of 174 KB).
- **Total of the progress**: `content-length` counts as the total only when it is written in decimal digits and is a safe integer greater than 0; anything else (`3.5`, `1e3`, `+5`, ...) means the total is unknown, and `funProg` receives `prog` 0 and `na` 0 until the final `(100, nn, nn)`. Previously some of these were used as the total and `prog` could exceed 100. Unchanged, but not documented before: only responses received through the Node http adapter of axios and not decompressed on the way have a total; with any other adapter (such as fetch) it is 0 while transferring.
- **A relative `fp` is resolved when the function is called**: calling `process.chdir()` during the download no longer changes where the file is saved. If you relied on that, pass an absolute path. When the working folder no longer exists, a relative `fp` rejects with `invalid fp: must be under a folder` before the request.
- **Read-only file on Windows**: an existing `fp` that has the read-only attribute now rejects with `failed to save the file to fp` before the request (previously the same message came after the whole transfer). Clear the attribute first if the file is to be replaced. Other platforms are not affected.
- **What is checked before the request, and what is not**: checked are the string and the file name length, an existing folder, a dangling or looping link, a special file, a parent that is not a folder, a state that cannot be read, and the read-only attribute on Windows. Not checked are folder permissions, free space and whether another program holds the file open: a target that is held open, or that is locked or made read-only while the download is running, is rejected in the last step with `failed to save the file to fp` and keeps its content.
- **Folder of `fp` follows the platform**: on Linux and macOS a `\` is an ordinary character of a file name, so `a\b.txt` is saved as the file `a\b.txt` in the current folder (previously `a` was taken for its folder: it was created, or the call was rejected when a file of that name existed). On Windows both separators work as before, and a UNC path may also be written with forward slashes.
- **Credentials in rejection values**: the password used by the call (or the user name when there is no password, as it is then a token) does not appear in a rejection value, whether it was set in `url`, in `opt.headers`, in `axios.defaults` or in the proxy settings of axios; neither does the value of any query parameter after any `?` of the URL, the fragment included. The minimum length and the other rules described above still apply.
- **Reading of `opt`**: every key is read once, `debug` and `funLog` last. This is only visible when `opt` has getters.

### After 1.0.95
- **`axios.defaults.signal` applies when `opt.signal` is not given** (when `src` is used with the axios of the application): `signal` is handed to axios only when `opt.signal` is given. Aborting the signal of `axios.defaults` cancels the download, and the call rejects with the cancellation error of axios (`code` is `ERR_CANCELED`); a signal given as `opt.signal` takes its place. To keep a download from being cancelled by the signal of `axios.defaults`, pass an `opt.signal` of its own. The built `dist` is not affected: it has its own copy of axios, so `axios.defaults` of the application does not apply to it.
- **Aborting `opt.signal` while a non-2xx response is being rejected releases that response**: the call rejects with `signal.reason` and the connection is closed (with the fetch adapter of axios it may stay open until the server sends more data or ends the response). When the call has not been aborted, a non-2xx response is handed over with a readable `response.data` as before.

### After 1.0.96
- **A progress report that the throttle is still holding back is now sent before `fp` is replaced**: when all bytes have arrived and the last pieces have not been reported yet, `funProg` is called once more with the complete count (`prog` is at most 99, or 0 when the total is unknown), then `fp` is replaced, then the final `(100, nn, nn)` follows. Previously that report was dropped, so a size limit checked in `funProg` could be missed by a download that finished within a second. If you count the calls of `funProg`, expect one more.
- **Aborting `opt.signal` after the last byte has been written but before `fp` is replaced** now cancels the download as documented (previously the file was replaced and the call resolved).
- **A response object whose `destroy()` throws** (a custom axios adapter) no longer hides the error of the download nor leaves the temporary file behind.

### After 1.0.97
- **Cookie values that are `true`, `false` or `null` are no longer masked** in rejection values and in what `funLog` receives, like query values (previously every `true` in the error became `***`). This applies to the request header `Cookie` and to the response `Set-Cookie`; all other cookie values of at least 4 characters are masked as before. A whole `name=value` pair of the `Cookie` header that appears in an error is now replaced by one `***` (previously the name stayed readable, as in `sid=***`).
- **Relative `fp` when the working folder was renamed or removed while the process was running** (Linux and macOS): it is now resolved against the folder the process is actually in. After a rename the file is saved in the renamed folder; after a removal the call rejects with `invalid fp: must be under a folder` before the request (previously the folder could be created again under its old path and the file saved there).
- **A relative `fp` that starts with `\` while the working folder is `/`** (Linux and macOS) rejects with `invalid fp: must be a file path` before the request (previously it was saved as a file whose name starts with `\`). Write `./\name` or use another working folder.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwload-file/global.html).
