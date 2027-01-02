# 規則帳本:進度回調之隔離、儲存位置之定位、憑證來源全集

本檔為`rulebook.md`之分冊,總說明與〈分冊索引〉見該檔.

## R4 進度回調不影響下載、儲存位置於呼叫當下定出、上層資料夾依執行平台、憑證來源全集(2026-12-29;來源:外部審查之四件報告與主控裁定)

- **為何**:①進度回調為使用端之函數,其拋錯或回傳被拒之 Promise 不應決定下載之成敗,也不應成為未捕捉例外;②下載為非同步,期間工作目錄可能改變,存檔位置須於呼叫當下固定;③`\` 於 POSIX 為檔名之一般字元,上層資料夾與暫存檔前綴須依執行平台取得;④可於請求前判定必然失敗者,不應下載完才拒;⑤遮蔽清單須涵蓋本次請求實際採用之帳密,不論由何處設定.
- **規則**(實作於`src/WDwloadFile.mjs`;使用者可見變化記於 README〈Breaking changes〉之 After 1.0.94):
  1. **`funProg` 一律經 wsemi `evEmit(ev, 'prog', args, { funError })` 呼叫**,本套件不自寫攔截:同步拋出任何值(含 `null`、`undefined`、`''`、`0`、`false`)與回傳之 Promise 被拒皆接住,其後之回報照常,成功者一律 resolve `'ok'`.呼叫處只有 `emitProg` 1 處,傳輸中(經 `throttle`,含由計時器觸發之尾端)與最後一次共用.引數固定為 `(prog, nn, na)`,不帶 `this`.傳輸中之回報節流為每 1000 毫秒 1 次(首次立即,其後以最新之計數);`(100, nn, nn)` 為最後一次.尚在等候之節流回報:全部位元組寫完者於取代 `fp` 之前送出(`flush`;使用端以該次計數決定取消者仍來得及),失敗者取消.
  2. **失敗之輸出**:每次下載只輸出第 1 次,固定訊息 `[w-dwload-file WDwloadFile] opt.funProg threw or rejected: …`,安全摘要 `{ fn, reason: 'failed', key: 'funProg' }`,原錯誤以 `getDiag` 遮蔽本次請求之憑證後為第 3 引數;出口為 `opt.funLog`,未給則 `console.warn`;不受 `opt.debug` 限制(屬執行期之失敗,不是 `opt` 之非預期輸入).`funLog` 自身之失敗亦不影響下載.
  3. **進度之總量**只收 `content-length` 符合 `/^[0-9]+$/` 且 `Number.isSafeInteger`、大於 0 者;且資料流須為 Node 之原始回應.其餘(含 fetch 等其他 adapter)為總量未知,傳輸中為 `(0, nn, 0)`.fetch adapter 無從確認內容是否已由執行環境解壓,故不採其 `content-length`.
  4. **`fp` 於入口同步定為絕對路徑**(wsemi `fsGetAbsPath`,本套件不自寫),其後之檢查、上層資料夾、暫存檔、改名一律用 `fpAbs`,不得再用 `fp`.Windows 用 `path.resolve`;其他平台只接上工作目錄、不收合 `..`(系統先解開連結才處理 `..`,收合會改變落點),工作目錄取自系統而不經 Node 之快取.取不到工作目錄(已被刪除)者 `fsGetAbsPath` 回原字串,不是絕對路徑即 reject `invalid fp: must be under a folder`.
  5. **`fp` 之檢查次序**:字面(`chkPath`,對呼叫端給之原字面)→ 絕對路徑 → `fsChkFileTarget(fpAbs)` → 唯讀(`isReadonly`)→ 讀 `opt` → 建立上層資料夾 → 請求.Windows 上帶唯讀屬性之既有檔(改名取代必然失敗)於請求前 reject `failed to save the file to fp`;其他平台不檢查(改名取代不受檔案本身之權限限制).資料夾權限、磁碟空間、檔案是否被占用不在請求前檢查:下載期間仍會改變,且無不留痕跡之判定法;由最後一步以同一訊息拒絕,原有檔不變.
  6. **上層資料夾用 `path.dirname(fpAbs)`**,不自寫分隔字元判定(Windows 之正斜線 UNC 亦由其處理).
  7. **暫存檔名之前綴先經 `sanitizeFileName`**(POSIX 檔名之 `\` 先換為 `_`):`genTmpFilePath` 對不收之前綴會整個略去.
  8. **`opt` 以 `getOptReader(TAG, opt, { keys: KEYS, known: KEYS })` 讀取**:業務鍵依序各讀一次,`debug`、`funLog` 在最後,全部於建立資料夾與請求之前讀畢(跨套件規格〈輸入參數之檢測機制〉V11).
  9. **憑證來源全集**(`secretsOf`,唯一擁有者;外來錯誤與 `funProg` 失敗之輸出共用):
     - 請求設定取自 `err.config`、`res.config`、`axios.defaults` 三處,各取 `url`、`baseURL`、`auth`、`proxy`、`proxy.auth`、`headers`(另含 `headers.common`、`headers.get`);
     - 網址另取呼叫端之 `url`、實際送出之 `request.path` 與 `request.url`(fetch adapter)、轉址途中之 `_currentUrl`、未跟隨之 `location`;
     - 標頭另取呼叫端之 `headers`、回應之標頭;
     - 每個 `?` 之後(查詢段與片段內)各為一段查詢字串,其值全部列入.
     - 值之種類(數字、包裝字串等)與長度門檻由 `getDiagSecrets` 判定,本套件不自寫;任一來源讀取拋錯者只略過該項(`readAll`),其餘照列;網址或設定之帳密推不出來時整體失敗即關,回 `Error('***')`.
     - cookie 類標頭(`credsOfHeaders`):標頭原值列入 `values`,各組之值由 `cookies` 來源鍵拆出.`Set-Cookie` 整串給,其後之屬性不列;`Cookie` 沒有屬性,去前後空白後逐組給,否則第 2 組起名稱同屬性者(如 `path=/…`)會被當成屬性而漏列.`cookies` 以解碼後之長度計,故字面未滿 4 字元或含百分比編碼之值另列入 `values`(以字面計).
     - cookie 之值為 `true`、`false`、`null` 者不遮(與 `getDiagSecrets` 一致,同查詢值):這三個值不是憑證,遮了會使錯誤訊息內每一個 `true`、`null` 都變成 `***` 而看不出原因.
     - 環境變數之代理帳密、轉址網址之帳密不進入錯誤值(實測),不列.
  10. **放棄回應時一併結束請求**(`releaseBody`:`res.data` 之 `destroy()` 或 `cancel()`,另 `res.request.destroy()`):axios 設有 `maxContentLength` 時,回應本體外另包一層串流,只銷毀該層不會結束尚未開始讀取之連線.兩步以 `readAll` 各自隔離:任一步拋錯者,另一步、刪除暫存檔與交出原錯誤皆照常.
- **站點全集與盤點指令**(2026-12-29 實跑,略去 JSDoc 與註解列;`src` 只有 1 檔):

| 指令 | 站點 | 判準 |
|---|---|---|
| `Grep "funProg\(" src` | 1:`ev.on('prog', …)` 內 | 直接呼叫 `funProg` 只准此處 |
| `Grep "emitProg\(\|emitProgThrottle" src` | 建立 1、呼叫 1、`flush` 1(取代 `fp` 之前)、`cancel` 2(失敗、完成)、最後一次 1 | 全部已套 |
| `Grep "fpAbs" src` | 宣告 1、是否為絕對路徑之檢查 1、使用 5(`fsChkFileTarget`、`isReadonly`、`path.dirname`、`tmpPathOf`、`fsRenameFileSafe`) | 主函數內 `fp` 只准用於 `chkPath` 與 `fsGetAbsPath` |
| `Grep "fsGetAbsPath" src` | 匯入 1、呼叫 1 | 於字面檢查之後、任何等待之前 |
| `Grep "process\.cwd" src`、`Grep "getPathParent" src` | 皆 0 | 工作目錄只由 `fsGetAbsPath` 取 |
| `Grep "Promise\.reject\(\|throw " src` | 固定詞彙 8(`url` 2、`fp` 4、建夾 1、檔案步驟 1)、外來錯誤 2(`axios.get`、`pipeline`) | 外來錯誤皆經 `maskErr` |
| `Grep "secretsOf\(" src` | 定義 1、使用 2(`maskErr`、`funProg` 失敗之輸出) | 不得另列秘密來源 |
| `Grep "releaseBody\(" src` | 定義 1、使用 3(請求階段失敗而已中止、下載失敗、推不出帳密) | |
| `Grep "content-length\|isenum\|cdbl" src` | `content-length` 1 處;`isenum`、`cdbl` 應 0 | |
| `Grep "createWriteStream\|writeFile\|renameSync" src` | 1:暫存檔 | |

- **把關測試**(`test/api-WDwloadFile.test.mjs`):`funProg never affects the download`(規則 1、2)、`progress is throttled` 之 `reports come at once, then one per 1000 ms …`(規則 1,以假時鐘定住間隔)、`fp is fixed when the function is called …`(規則 4~7;POSIX 與 UNC 以替身;`the working folder is changed right after the call, in a child process …` 4 案以子行程於呼叫後立即切換工作目錄)、`progress with unknown total` 之 `only a content-length of decimal digits …` 與 `with the fetch adapter the total is unknown …`(規則 3)、`each key of opt is read once …`(規則 8)、`rejection values carry no credentials` 之 `credentials the request takes from the axios configuration …`、`credentials that an interceptor adds to the request …`、`user info that an interceptor puts in the url …`、`query values of redirect targets are masked …`、`credential headers given as a number …`、`user info of a url without a scheme …`、`values after every "?" …`、`when the credentials of the axios configuration cannot be derived …`、`cookie values that are true, false or null stay readable …`、`the Set-Cookie of a response …`(規則 9)、`the temporary file cannot be created while the server still holds the response …`(規則 10,有無 `maxContentLength` 各 1 案).
- **已知限制**:①回傳非原生 Promise 之物件(只有 `then` 者)其拒絕不接住(wsemi `evEmit` 只認原生 Promise,不呼叫一般物件之 `then`);②`funProg` 拋錯不能中止下載(取消用 `opt.signal`,R5);③工作目錄之路徑含純空白名稱之資料夾時,POSIX 之相對 `fp` 仍可能被 `fsChkFileTarget` 以字面拒收;④字串型 `proxy.auth` 不含 `:` 者只列其原字面;⑤POSIX 行為之測試為替身,實際檔案系統上之核對見 `sgud/exp/experience.md`;⑥POSIX 上工作目錄為 `/` 而檔名以 `\` 起首(`\b.txt`)者,接出之 `/\b.txt` 由 `fsChkFileTarget` 拒收(`invalid fp: must be a file path`);寫成 `./\b.txt`,或工作目錄不為 `/` 者照常(2027-01-03 裁定接受:沒有實際用途).
