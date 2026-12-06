# w-dwload-file 狀態

## 功能

| 項目 | 現況 |
|---|---|
| `WDwloadFile(url, fp, opt)`(`src/WDwloadFile.mjs`) | 已做(規則 R2):以 axios stream 下載;**請求前先驗 `fp`**(非空白字串、無 NUL、不以分隔字元結尾、非既存資料夾,失敗以固定字串 reject);上層資料夾不存在則建立(失敗 reject `failed to create the folder of fp`);**暫存檔再取代**(同資料夾 `<fp>.<pid>-<時間>-<隨機>.tmp`,完整下載後 `fsRenameFileSafe` 取代 `fp`,失敗不動既有檔、不留暫存檔);**僅接受 2xx**;進度 `opt.funProg(prog, nn, na)`:總量以有效之 `content-length`(`isenum(…, { gt: 0 })`,且資料流為原始回應)為準,無效或壓縮回應則總量未知,處理中 `(0, nn, 0)`、完成 `(100, nn, nn)`(總量已知時 `nn / 總量 × 99`,完成 `(100, 總量, 總量)`,與修前相同);節流每秒一次,失敗後取消已排程之尾端呼叫;`opt` 以 `getOptReader` 讀取(`funProg`、`timeout` 預設 5 分鐘、`maxRedirects` 預設 5、`headers` 一般物件或 `AxiosHeaders`;給了而無效者取預設);url 非字串 reject(`url is not a file`,維持原訊息);resolve `'ok'`;使用者可見變化記於 README〈Breaking changes〉 |

## 測試(規則 R1:測試不連外網;R2:下載缺陷之重現與修正)

| 檔 | 內容 |
|---|---|
| `test/WDwloadFile.test.mjs`(僅 Windows 執行,既有閘門) | R1:`download`(樣本由本機服務供應、axios 對外請求一律經不通代理;斷言大小 140769、回傳 `'ok'`、sha256 同樣本、本機服務只收到 1 次 `GET /video/aigen.mp4`)、`download funProg`(末次回報 `(100, 140769, 140769)`;100% 前至少 1 次回報、進度值＝已下載量/總量×99、已下載量遞增、次數不超過耗時整秒數＋2) |
| `test/api-WDwloadFile.test.mjs`(44 案,其中 1 案於無權限建立符號連結之環境 pending) | R2:無長度、壓縮與無效 `content-length` 之進度(5)、傳輸失敗不動既有檔且無暫存檔殘留與取代行為(14:連線中斷 3、傳輸中暫停、成功取代、硬連結保留舊內容、符號連結 `fp`〔pending 者〕、資料夾連結 `fp`、最後一次 `funProg` 拋錯、傳輸中 `funProg` 拋錯、逾時、`fp` 傳輸中變資料夾、暫存檔無法建立、暫存檔無法建立時連線由用戶端關閉)、`fp` 請求前先驗與資料夾建立(13)、轉址與狀態碼(4)、失敗後無進度回報(1,含 1.2 秒否定觀察窗)、`opt` 讀取(7,攔截 `axios.get` 之設定核對,含其他 axios 副本之 `AxiosHeaders`) |
| `test/api-sampleServer.test.mjs`(10 案) | R1:夾具逐位元同原檔(大小、sha256 釘住)、本機服務只綁 127.0.0.1／GET／HEAD／404／405／請求紀錄／關閉釋放埠／不寫死埠、`isolateExternal`(axios 之 http 與 https 對外請求被不通代理拒絕且本機直連、還原含原無值者);R2:缺陷重現路徑(`nolen`、`gzip`、`redirect`、`hop`、`status`、`bytes`)、中斷線路徑(`cut`)、閘門(`gate`、`armGate`〔`reached`、`release`、`closed`〕、`close()` 釋放) |
| `test/unit-testNetworkGuard.test.mjs`(5 案) | R1:靜態掃描——掃描範圍不為空(含 `api-WDwloadFile.test.mjs`)、測試與工具無 CDN 網域、無非本機網址、真跑 `WDwloadFile(` 之測試檔(`WDwloadFile.test.mjs`、`api-WDwloadFile.test.mjs`)皆接上本機服務與隔離、夾具存在、README〈測試之網路需求〉 |
| `test/tools/sampleServer.mjs`、`test/tools/errText.mjs`、`test/fixtures/aigen.mp4` | R1、R2:共用夾具(本機樣本服務與缺陷重現路徑、`isolateExternal`、樣本之大小與雜湊常數)、`errText`(預期成功之下載於非預期 reject 時,只丟摘要文字,避免 `AxiosError` 之循環結構使 mocha JSON 報告消失)與樣本(138 KB,與 jsDelivr 上之檔逐位元相同) |

網路需求:`npm test` **不需外網**(README〈測試之網路需求〉).規則與站點全集見 `sgud/rule/rulebook.md` R2.

## 已知缺口與待辦

- `url` 之訊息 `url is not a file` 非 V19 格式(`invalid url: must be …`)且只驗 `isestr`,改動屬公開行為,未改.
- 4xx、5xx、未跟隨之 3xx 之 reject 帶未消費之回應資料流(axios 行為,修前即然),不主動銷毀(呼叫端可能要讀錯誤本文).
- `funProg` 於節流之尾端計時器內拋錯為未捕捉例外(修前即然,讀碼未實測).
- `fp` 被他程序以不共用刪除之方式開著(Windows)時,修後於傳輸結束才失敗(修前於開檔即失敗);無純 Node 之測試法,以「`fp` 傳輸中變資料夾」案間接覆蓋同一失敗分支.
- 最後一次 `funProg(100, …)` 之拋錯發生於 `fp` 已取代之後(reject 而檔案已完整存入;修前同),已寫入 JSDoc 與 README 並以測試釘住.
- 失敗時暫存檔之刪除為盡力而為(被他程序占用而刪不掉時可能殘留).
- 符號連結 `fp` 之測試於無權限建立符號連結之環境(本機 Windows,`EPERM`)為 pending;junction 案(執行)覆蓋同一拒收路徑.
- 不驗證完成後檔案大小與 `content-length`(Node 之 HTTP 解析已於傳輸中斷時拒收).
- 發布端:`toolg/gDistRollup.mjs` 之 `external`/`globals` 只列 `fs` 與 `stream`,而 `src` 另匯入 `http`(本輪新增)與 `stream/promises`(修前即有、同樣未列入);發布時由維護者核對 `dist/` 內 `http` 之處理(本輪不改 `toolg/`、不建置),見 `sgud/feedback/feedback.md`.

## 最近一次驗證

- 2026-12-07(R2,下載缺陷修正輪;改 `src/WDwloadFile.mjs` 與測試):全套 `npm test`(`mocha --parallel`,經測試鎖)**60 passing、0 failing、1 pending**(`WDwloadFile.test.mjs` 2、`api-WDwloadFile.test.mjs` 43 + 1 pending〔符號連結,本機無權限〕、`api-sampleServer.test.mjs` 10、`unit-testNetworkGuard.test.mjs` 5);最終樹連跑全套 6 次、`api-WDwloadFile.test.mjs` 單檔 10 次全綠;修前版(鏡像根)新測試 44 案中 33 紅、10 綠、1 pending,尾端呼叫案修前連跑 10 次皆紅;發布包解開之另一配置(`npm pack` 之 tgz 解開、自建 `node_modules`(複本、無目錄連結)、掛解析守門並以負、正對照確認、工作目錄為解開目錄)60 passing、1 pending;eslint `--ext .mjs src test` 0 問題;機械變異檢查最終樹 `killed 83/83 survived 0`(首輪 `73/91`,存活者處置見規則帳本 R2);外部審查 1 位完成(`go-deepseek`,8 條),經讀碼核對後處理,見規則帳本 R2.
- 2026-11-25(R1,測試樣本改本機供應輪;只改測試端、`src/` 0 行改動):全套 14 passing、0 failing;連跑 5 次全綠;環境代理指向不通之 `127.0.0.1:9` 時全綠;發布包解開之另一配置 14 passing;新測試之變異 26 項全被抓.
