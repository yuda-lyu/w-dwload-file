# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## R1 測試不連外網:樣本由本機 HTTP 服務供應(2026-11-25;全域技能 role-coder-for-test §5.3)

- **為何**:`WDwloadFile.test.mjs` 原於執行時自 jsDelivr 真實下載 `w-demores` 之 `res/video/aigen.mp4` 並斷言大小 140769;網路不穩、CDN 異常或斷網時轉紅,與被測程式無關(盤點歸為 C 類:小檔真外網).
- **規則**:
  1. **樣本存本庫夾具**:`test/fixtures/aigen.mp4`(140769 位元組,sha256 `3af7e7948cc66db55a9e42723e68d7854ba5ba37fb2c97a139f967efce69b70b`),取自 `w-demores`(本機原始庫之 `res/video/aigen.mp4`),與 jsDelivr 上之檔**逐位元相同**(2026-11-25 實際下載比對:大小與 sha256 皆同).`w-demores` 未列為本套件之相依(只需此一個 138 KB 之檔,不為此加 devDependency);夾具隨 npm 包(依 dspec 測試隨包原則,遠小於 10 MB 門檻).二進位檔含 NUL,git 不做換行轉換,雜湊另由 `api-sampleServer` 釘住.
  2. **由本機服務供應**:`test/tools/sampleServer.mjs` 之 `startSampleServer()`(只綁 `127.0.0.1`、`listen(0)` 由作業系統配發埠、不寫死低埠;`GET`/`HEAD /video/aigen.mp4` 回 200 與 `Content-Length`,GET 以每塊 16 KB 分塊送出〔使 `funProg` 有多個取樣點〕;未知路徑 404、非 GET/HEAD 405,一律記入 `requests`,使新增之外部依賴在測試中現形);`close()` 關閉並等連線結束(含保持連線者).
  3. **對外請求一律失敗**:真跑 `WDwloadFile` 之測試於 `before` 呼叫 `isolateExternal()`,令 axios 之 Node http 轉接器(經 `proxy-from-env`)之 http 與 https 對外請求一律經不通之代理 `127.0.0.1:9`、只有 `127.0.0.1`/`localhost` 直連(大小寫變數與 `npm_config_*` 皆設,`NO_PROXY` 亦強制設定,不受使用者環境之代理設定影響),`after` 還原原值(含原無值者仍無值);與網路是否暢通無關.**限制**:只截斷會讀代理環境變數之請求(axios);不宣稱程序整體零對外請求;前提為本機 9 埠無人監聽、且使用者環境未設 `NODE_USE_ENV_PROXY=1`(設了則 `api-sampleServer` 之 `isolateExternal` 案轉紅,見 `sgud/exp/experience.md`).
  4. **測試產物**落 `test/_tmp/WDwloadFile/`(夾不預先建立,一併驗證 `WDwloadFile` 會建立不存在之上層資料夾),由該測試檔之 `after` 刪除.
  5. **測試與工具不得出現 CDN 網域或非本機網址**(`unit-testNetworkGuard` 掃描;允許 `127.0.0.1`、`localhost`、RFC 5737 之 `192.0.2.x`〔文件用位址,只作「對外請求」之探測目標〕);**真跑 `WDwloadFile(` 之測試檔須接上本機服務與隔離**(逐檔遞迴掃描 `test/`〔略過夾具、暫存〕,須匯入並呼叫 `startSampleServer`、`isolateExternal`、網址取自本機服務、`server.close()`、`restore()`,新檔缺接線即紅;屬文字掃描,不證明執行順序).
  6. **逐案處置**:本套件測試案原只有 1 案(`WDwloadFile` 之 `download`):改本機服務(斷言隨之核對:大小 140769、sha256 同樣本、回傳 `'ok'`、本機服務只收到 1 次 `GET /video/aigen.mp4`);另增 `download funProg`(對應 JSDoc 範例輸出:末次回報為 `(100, 140769, 140769)`;100% 前至少 1 次回報,進度值＝已下載量/總量×99、已下載量遞增、次數不超過「耗時整秒數＋2」〔throttle 每秒一次〕).進度、續傳、逾時、錯誤碼等案本庫原無(產品無續傳、逾時之測試;本輪只改測試端,不新增產品行為之測試範圍).**本套件無保留外網之案**,故 README〈測試之網路需求〉載明「不需外網」.
  7. 僅 Windows 執行(`isWindows()` 閘門)為既有行為,本輪不改.
  8. README 與 `src/WDwloadFile.mjs` 之 JSDoc 範例仍以 jsDelivr 網址為例,屬使用說明、不屬測試,不改(產品與輸出不變).
- **盤點指令**:`Grep "jsdelivr\.net|unpkg\.com|cdnjs\.|githubusercontent\.com" test`(應 0 筆);`Grep "WDwloadFile\(" test`(真跑主函數之檔:`WDwloadFile.test.mjs` 1 檔).
- **站點全集**:真下載站點 1 處(`WDwloadFile.test.mjs` 之 `test()`,取得 `server.urls.mp4`,已套);外網站點 0 處.
- **把關測試**:`test/WDwloadFile.test.mjs`(2 案)、`test/api-sampleServer.test.mjs`(夾具逐位元同原檔且雜湊釘住、只綁 127.0.0.1、GET/HEAD/404/405 與請求紀錄、關閉釋放埠、不寫死埠、`isolateExternal` 令 axios 之 http 與 https 對外請求被不通代理拒絕且本機直連、還原原值含「原無值者仍無值」)、`test/unit-testNetworkGuard.test.mjs`(掃描範圍不為空、無 CDN 網域、無非本機網址、逐檔接線、夾具存在與 README 之〈測試之網路需求〉).
- **執行指令**:`node node_modules/mocha/bin/mocha.js --no-parallel test/WDwloadFile.test.mjs test/api-sampleServer.test.mjs test/unit-testNetworkGuard.test.mjs --timeout 180000`(約 1 秒,不連網);斷網情境:另加環境變數 `HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9`(`isolateExternal` 亦自行設定,結果相同).
- **修前紅重現**:把 HEAD 之 `test/WDwloadFile.test.mjs` 與 `src/` 取出於暫存夾,以 `HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost` 跑 mocha ⇒ `connect ECONNREFUSED 127.0.0.1:9`(1 failing);新版同環境綠.

## R2 下載缺陷之修正:儲存路徑先驗、暫存檔再取代、僅 2xx、進度口徑、失敗後不回報、opt 以 `getOptReader` 讀取(2026-12-07;來源:2026-12-05 之 wsemi 下游盤查與審計報告 §2:M5、DF1~DF6)

- **為何**:下載函數 `WDwloadFile(url, fp, opt)` 原為「請求前只驗 `url`、串流直接寫 `fp`、進度以 `cdbl(content-length)` 為總量」,連帶出現:`fp` 無效時已發出請求;傳輸中斷時以 `'w'` 開檔已截斷之 `fp`(既有檔被毀、殘留半截檔);缺 `content-length` 時進度為 `Infinity`;壓縮回應之進度可超過 100;`maxRedirects: 0` 時轉址回應被當檔案存下;失敗後已排程之節流呼叫仍回報進度;`opt` 之鍵不驗型直接交 axios.
- **規則**(實作於 `src/WDwloadFile.mjs`;各條之使用者可見變化記於 README〈Breaking changes〉):
  1. **請求前先驗 `fp`**(M5③、DF2):`chkPath(fp, 'fp', { nonBlank: true })`,另不得以 `/`、`\` 結尾、不得為既存資料夾(`chkFp`);失敗以固定字串 reject(不回顯值),先於建立資料夾與發出請求(V17 無殘留).`url` 之檢查與訊息(`url is not a file`)維持原狀,仍先於 `fp`.
  2. **上層資料夾建立結果須檢查**(DF3):`fsCreateFolder` 之結果經 `chkFsResult`,失敗以 `failed to create the folder of fp` reject(先於請求);純檔名(`getPathParent` 回空字串)不建立.
  3. **暫存檔再取代**(M5②、DF5):於 `fp` 同資料夾以 `<fp>.<pid>-<時間>-<隨機>.tmp` 排他建立(`openSync(…, 'wx')`,成功才算本次建立,失敗只清本次建立者),完整下載後以 `fsRenameFileSafe(fpTmp, fp, { overwrite: true })` 取代;任何失敗(傳輸中斷、逾時、傳輸中 `funProg` 拋錯、存檔失敗)皆取消節流之排程呼叫、釋放連線(`res.data.destroy()`)並刪暫存檔(`pipeline` 於失敗時等全部串流含寫入流關閉才 reject〔Node v24.22.1 實測三例,寫入流 reject 時已 `closed`〕,故進入失敗處理時檔案描述子已釋放,無須另等寫入流;刪除為盡力而為,Windows 上被他程序占用而刪不掉時可能殘留),`fp` 原有檔不受影響.**完成後之最後一次 `funProg(100, nn, nn)` 發生於 `fp` 已被取代之後**:其拋錯使 Promise 以該錯誤 reject,但完整檔案已存入 `fp`(與修前同:修前亦於檔案寫完後才呼叫).本套件自行之檔案步驟失敗以固定字串 reject(`failed to create the temporary file`、`failed to save the file to fp`),其餘為原錯誤物件.
  4. **僅接受 2xx**(§2):`validateStatus` 為 `200 <= s < 300`;未跟隨之 3xx(`maxRedirects: 0`、無 `Location`)與 4xx、5xx 皆 reject,不寫檔.
  5. **進度之總量口徑**(M5①、DF4、§2):總量取 `isenum(content-length, { gt: 0 })` 後之 `Number`,且須資料流為原始回應(`res.data instanceof http.IncomingMessage`;axios 透通解壓時資料流為 zlib 串流,其 `content-length` 為壓縮後大小,與計數之位元組不同口徑);無效即總量未知:處理中回報 `(0, nn, 0)`、完成後 `(100, nn, nn)`;總量已知時 `prog = nn / 總量 × 99`、完成 `(100, 總量, 總量)`(與修前相同).
  6. **失敗後不得再回報進度**(§2):失敗路徑先 `cancel()` 節流(含已排程之尾端呼叫).
  7. **opt 以 `getOptReader('w-dwload-file WDwloadFile', opt, { known })` 讀取**(DF1):`funProg`(`isfun`)、`timeout`(`rd.num`,`use: 'timer'`,預設 5 分鐘)、`maxRedirects`(`rd.int`,`min: 0`,預設 5)、`headers`(一般物件、`AxiosHeaders` 實例、或其他 axios 副本之 `AxiosHeaders`〔標籤 `[object AxiosHeaders]`,與 axios 1.21.1 `core/Axios.js` 之辨識一致〕;不可只用 `isPlainObj`,會擋 `AxiosHeaders`);給了而無效者取預設(K3)、`opt.debug` 時警告;opt 非一般物件視為空.
  8. **reject 值型式**:本套件自行檢查之失敗為固定字串;其餘(連線、狀態碼、傳輸中斷、逾時、`funProg` 拋錯)為原錯誤物件(同修前).
- **站點全集**(盤點來源:wsemi 下游盤查報告之 w-dwload-file 部分(DF1~DF6)、審計報告 M5 與 §2 之 w-dwload-file 列;表內行號為修前之 `src/WDwloadFile.mjs`):

| 編號 | 站點(修前) | 處置 | 規則 | 測試(`test/api-WDwloadFile.test.mjs`) |
|---|---|---|---|---|
| M5① / DF4 | `cdbl(res.headers['content-length'])`、`nn / nnTotal * 99`(:91、:106) | 已套:`isenum(…, { gt: 0 })`,無效為未知 | 5 | `progress with unknown total`(5 案:無長度、gzip〔§2 壓縮〕、1 位元組與 0 位元組、無效 `content-length`〔以假 `IncomingMessage` 餵 `-5`、`-0.5`、`abc`、空字串、`0` 與有效 `4`〕、有長度不變) |
| M5② / DF5 | `fs.createWriteStream(fp)` 直接寫(:118) | 已套:暫存檔再取代 | 3 | `an interrupted or failed download does not touch the existing file`(14 案:連線中斷 3、傳輸中暫停、成功取代、硬連結保留舊內容、符號連結 `fp`〔本機無權限建立時 skip〕、資料夾連結 `fp`〔junction〕、最後一次 `funProg` 拋錯、傳輸中 `funProg` 拋錯、逾時、`fp` 傳輸中變資料夾、暫存檔無法建立、暫存檔無法建立時連線由用戶端關閉) |
| M5③ / DF2 | 只驗 `url`(:68) | 已套:`chkFp` 先於請求 | 1 | `fp is checked before any request or folder creation`(13 案:9 種無效值各 1 案、資料夾或尾端分隔字元、url 優先、上層資料夾無法建立、建立缺漏資料夾與純檔名) |
| DF3 | `fsCreateFolder(fd)` 結果忽略(:76-79) | 已套:`chkFsResult` | 2 | 同上(`the folder of fp cannot be created`、`creates the missing folders`) |
| DF1 | `get(opt, …)` 讀 `funProg`、`timeout`、`maxRedirects`、`headers`(:65、:83-86) | 已套:`getOptReader` | 7 | `opt is read through getOptReader`(7 案,含其他 axios 副本之 `AxiosHeaders`) |
| §2 壓縮 | 壓縮回應之 `nn / 壓縮後 content-length` 可超過 100 | 已套:資料流非原始回應即總量未知 | 5 | `compressed (gzip) response` |
| §2 轉址 | `validateStatus` 為 `< 400`,`maxRedirects: 0` 之 302 被存下(:87) | 已套:僅 2xx | 4 | `status and redirects`(4 案) |
| §2 尾呼叫 | 失敗後節流尾端呼叫未取消(:94-99) | 已套:失敗路徑 `cancel()` | 6 | `no progress report after a failure` |
| DF6 | lodash `throttle`(:94-99) | **不改**(D 類:`pmThrottle` 針對非同步函數,保留) | — | 既有 `download funProg`(throttle 次數上限) |

- **已知限制(本輪未改)**:①`url` 之訊息 `url is not a file` 不是 V19 格式(`invalid url: must be …`)且只驗 `isestr`,維持原狀(改動屬公開行為);②4xx、5xx 與 3xx 之 reject 帶未消費之回應資料流(axios 行為,修前即然),不主動銷毀,以免呼叫端無法讀取錯誤本文;③`funProg` 於節流之尾端計時器內拋錯時為未捕捉例外(修前即然,讀碼未實測);④`fp` 被他程序以不共用刪除之方式開著(Windows)時,修前於開檔即失敗,修後於傳輸結束才失敗(`failed to save the file to fp`;Node 之 `open` 帶共用刪除旗標,無純 Node 之測試法,以同一失敗分支之「`fp` 傳輸中變資料夾」案間接覆蓋);⑤不驗證完成後檔案大小與 `content-length`(Node 之 HTTP 解析已於傳輸中斷時拒收,測試 `connection cut …` 驗證);⑥最後一次 `funProg(100, …)` 之拋錯發生於 `fp` 已取代之後(Promise reject 而檔案已完整存入,修前同為檔案寫完後才呼叫;已寫入 JSDoc 與 README,測試 `a funProg that throws only at the final report …` 釘住);⑦失敗時暫存檔之刪除為盡力而為(被他程序占用而刪不掉時可能殘留,已寫入 JSDoc 與 README);⑧符號連結 `fp` 之測試於無權限建立符號連結之環境(如未開啟開發人員模式之 Windows)為 pending(skip),該分支另以 junction 案(執行)覆蓋同一個 `fsRenameFileSafe` 拒收連結目標之路徑;⑨`fs.createWriteStream(null, { fd })` 於 `openSync` 成功後不拋錯(Node v24.22.1 實測 1000 次 0 次),故不另為「建立寫入流同步拋錯」補關檔描述子之防護.
- **盤點指令**:`Grep "createWriteStream|writeFile|renameSync" src`(寫檔站點:只有暫存檔 1 處);`Grep "cdbl|get\(opt|lodash-es/get" src`(應 0 筆);`Grep "validateStatus" src`(1 處,2xx);`Grep "funProgThrottle" src`(`cancel` 之呼叫站點:失敗路徑與完成路徑各 1).
- **把關測試**:`test/api-WDwloadFile.test.mjs`(44 案:無長度與壓縮之進度 5、傳輸失敗與取代 14、`fp` 先驗與資料夾建立 13、轉址與狀態碼 4、失敗後無回報 1、`opt` 7;其中符號連結案於無權限之環境 pending);其使用之本機路徑由 `test/tools/sampleServer.mjs` 供應(`nolen`、`gzip`、`redirect`、`hop(n)`、`status(code)`、`bytes(n)`、`cut`、`cutChunked`、`gate` 與 `armGate()`〔回傳 `reached`、`release`、`closed`〕),自身測試在 `test/api-sampleServer.test.mjs`(新增 3 案:缺陷重現路徑、中斷線路徑、閘門含 `closed`);`test/tools/errText.mjs` 供預期成功之下載於非預期 reject 時改丟只含摘要文字之錯誤(見 `sgud/exp/experience.md`);`test/unit-testNetworkGuard.test.mjs` 之掃描涵蓋新測試檔(須接上本機服務與隔離).
- **執行指令**:`node node_modules/mocha/bin/mocha.js --no-parallel test/api-WDwloadFile.test.mjs test/WDwloadFile.test.mjs test/api-sampleServer.test.mjs test/unit-testNetworkGuard.test.mjs --timeout 30000`(約 5 秒,不連網;含一個 1.2 秒之否定觀察窗).
- **修前紅重現**:把修前之 `src/WDwloadFile.mjs`(HEAD)置於鏡像根(只複製檔案:`src/`、`test/`、`package.json`,不建目錄連結,`node_modules` 靠位於本庫 `./tmp/` 下而向上解析),以鏡像根為工作目錄跑 `api-WDwloadFile.test.mjs`:44 案中 33 案紅(各缺陷皆有紅案)、10 案綠(行為不變之對照案:1 位元組、有長度、成功取代、最後一次 `funProg` 拋錯、`url` 優先、建立缺漏資料夾、轉址跟隨、轉址上限 5、兩案 `AxiosHeaders`)、1 案 pending(符號連結,本機無權限);修後 43 案綠、1 案 pending.含否定觀察窗之「尾端呼叫」案於修前版重複 10 次皆紅(10/10);修後最終樹連跑:`api-WDwloadFile.test.mjs` 單檔 10 次、全套 `mocha --parallel` 6 次皆綠.
- **機械變異檢查**(`mutcheck`,`--test-timeout 10000 --bail`,改動行 `src/WDwloadFile.mjs`):最終樹 `killed 83/83 survived 0`;首輪 91 個變異 `killed 73/91`,18 個存活者之處置:暫存檔名之基數與切片 6 個(改暫存檔名為 `crypto.randomBytes(3).toString('hex')` 並以嚴格正則加時間值落於下載期間之斷言釘住)、`whenClosed` 之 4 個(證明不可達:`pipeline` 於失敗時等全部串流關閉才 reject,已移除該函數)、`res.data.destroy()` 1 個(補案:暫存檔無法建立時連線由用戶端關閉,以 `armGate().closed` 觀察)、`gt: 0`→`gt: -1` 1 個(補案:假 `IncomingMessage` 餵 `-0.5` 等無效 `content-length`)、`validateStatus` 之 6 個(測試之未預期 reject 為 `AxiosError` 時,其循環結構使 mocha 之 JSON reporter 靜默不輸出報告而離開碼 0,變異檢查誤判為存活;已於預期成功之下載改丟只含摘要文字之錯誤〔`dl()`、`errText`〕).
- **審查後再改**:外部審查之 8 條經讀碼核對後,採納:最後一次 `funProg` 拋錯之契約寫入 JSDoc/README 並以測試釘住、暫存檔刪除為盡力而為之說明、硬連結與連結 `fp` 補測、`isHeaders` 接受其他 axios 副本之 `AxiosHeaders`、逾時案以 `Promise.race` 避免極慢環境下懸置;`whenClosed` 於審查前已移除;`createWriteStream` 同步拋錯之防護不採(見已知限制⑨).
