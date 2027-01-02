# w-dwload-file 狀態

## 功能

| 項目 | 現況 |
|---|---|
| `WDwloadFile(url, fp, opt)`(`src/WDwloadFile.mjs`) | 已做(規則 R2~R5):以 axios stream 下載;`opt.signal` 取消下載;url 非字串或空字串 reject `invalid url: must be a non-empty string`,帶帳密段而無方案者(`user:pass@host`)於請求前 reject `invalid url: must include a scheme such as "https://" when it contains user info`;**相對路徑之 `fp` 於呼叫當下定為絕對路徑**,其後工作目錄改變不影響存檔位置;**請求前先驗 `fp`(wsemi `chkPath`、`fsChkFileTarget`)**:字面(非空白、無 NUL、非 `.`／`..`／根／分享根／裝置路徑、不以分隔字元結尾、最末段為合法檔名)、檔名不超過 255(Windows 以 UTF-16 碼元、其他平台以 UTF-8 位元組)、目前須為一般檔(含指向一般檔之連結)或不存在而上層為資料夾(既存資料夾、指向資料夾之連結、懸空或循環之連結、特殊檔、上層為檔案或懸空連結、取不到狀態者拒收;訊息 `invalid fp: must be a file or not exist`／`must be under a folder`／`file name too long`);Windows 上帶唯讀屬性之既有檔亦於請求前拒收(`failed to save the file to fp`);**上層資料夾依執行平台取得(`path.dirname`)且跟連結**(junction、資料夾符號連結下照常下載;失效或指向檔案之連結 reject `failed to create the folder of fp`);**暫存檔再取代**(`fp` 同資料夾、`genTmpFilePath` 組名〔以淨化後之目標檔名為前綴〕、每次唯一、`.tmp` 結尾,完整下載後 `fsRenameFileSafe` 取代 `fp`,失敗不動既有檔、不留暫存檔);**僅接受 2xx**;進度 `opt.funProg(prog, nn, na)`:總量以有效之 `content-length`(純十進位數字、大於 0 之安全整數,且資料流為 Node 之原始回應)為準,無效、壓縮回應或其他 adapter 則總量未知,處理中 `(0, nn, 0)`、完成 `(100, nn, nn)`(總量已知時 `nn / 總量 × 99`,完成 `(100, 總量, 總量)`);節流每秒一次,失敗後取消已排程之尾端呼叫;**`funProg` 之拋錯與被拒之 Promise 不影響下載**(wsemi `evEmit`),每次下載只輸出第 1 次(`opt.funLog` 或 `console.warn`);`opt` 以 `getOptReader` 讀取(`funProg`、`timeout` 預設 5 分鐘、`maxRedirects` 預設 5、`headers` 一般物件或 `AxiosHeaders`;給了而無效者取預設);**外來錯誤遮蔽本次呼叫之憑證後 reject**(網址帳密、axios 設定之 `auth`／`baseURL`／`proxy`、`url` 與轉址後網址之全部查詢參數值〔wsemi `getDiagSecrets` 之 `queryValues: 'all'`〕、憑證類標頭與 `Set-Cookie`;無法判定可遮者 reject `Error('***')`;`maskDiagErr`,持有共用 agent／socket 之錯誤值一律為副本且該類呈現為 `'[Object]'`,非 2xx 之 `response.data` 仍可讀:Node 串流,或 axios 走 fetch adapter 時之 Web `ReadableStream`);兩種本體之失敗清理皆可(`releaseBody`);resolve `'ok'`;使用者可見變化記於 README〈Breaking changes〉 |

## 測試(規則 R1:測試不連外網;R2:下載缺陷之重現與修正;R3:連結、路徑與暫存檔名、訊息、遮蔽;R4:進度回調之隔離、儲存位置之定位、憑證來源)

| 檔 | 內容 |
|---|---|
| `test/WDwloadFile.test.mjs`(僅 Windows 執行,既有閘門) | R1:`download`(樣本由本機服務供應、axios 對外請求一律經不通代理;斷言大小 140769、回傳 `'ok'`、sha256 同樣本、本機服務只收到 1 次 `GET /video/aigen.mp4`)、`download funProg`(末次回報 `(100, 140769, 140769)`;100% 前至少 1 次回報、進度值＝已下載量/總量×99、已下載量遞增、次數不超過耗時整秒數＋2) |
| `test/api-WDwloadFile.test.mjs`(127 案,其中 1 案於無權限建立符號連結之環境 pending) | R2~R5:無長度、壓縮與無效 `content-length` 之進度(5)、傳輸失敗不動既有檔且無暫存檔殘留與取代行為(13,含釋放回應時拋錯者仍交出原錯誤並清理)、`funProg` 不影響下載(7:拋出各種值與被拒之 Promise、最後一次、節流尾端、輸出一次且遮蔽、`funLog` 自身失敗、引數)、`fp` 於呼叫當下定位與依平台取上層資料夾(9:傳輸中改變工作目錄、呼叫後立即改變工作目錄〔子行程,4 種寫法〕、工作目錄已不存在、POSIX 與正斜線 UNC〔替身〕、唯讀檔)、`fp` 請求前先驗與資料夾建立(20)、上層為連結(3,junction)、暫存檔同資料夾／唯一／`.tmp`(3)、拒絕值不含憑證(41:請求標頭、網址帳密與全部查詢參數值之各種寫法與各來源、axios 設定、轉址各站、攔截器改寫、`Set-Cookie`、cookie 之值為 `true`／`false`／`null` 者不遮而其他值照遮、推不出時回 `Error('***')`、身分不變、錯誤本文仍可讀;其中數案以 fetch adapter 執行)、轉址與狀態碼(4)、節流間隔與完成後不再回報(1,假時鐘)、失敗後無進度回報(1,含 1.2 秒否定觀察窗)、以 `opt.signal` 取消(11:取代 `fp` 之前之最後一次回報內與其後之空檔、呼叫前、回應前、傳輸中〔http 與 fetch adapter 各一〕、於 `funProg` 內、adapter 不理會 signal、多個下載共用、404 而連線保持開啟、錯誤不帶可讀之回應、未給時 `axios.defaults.signal` 生效、無效值)、`opt` 讀取(9,含讀取次序與 `signal` 鍵) |
| `test/api-sampleServer.test.mjs`(10 案) | R1:夾具逐位元同原檔(大小、sha256 釘住)、本機服務只綁 127.0.0.1／GET／HEAD／404／405／請求紀錄／關閉釋放埠／不寫死埠、`isolateExternal`(axios 之 http 與 https 對外請求被不通代理拒絕且本機直連、還原含原無值者);R2:缺陷重現路徑(`nolen`、`gzip`、`redirect`、`hop`、`status`、`bytes`)、中斷線路徑(`cut`)、閘門(`gate`、`armGate`〔`reached`、`release`、`closed`〕、`close()` 釋放);R3:`/cookie/<狀態碼>`(帶 `Set-Cookie`) |
| `test/unit-testNetworkGuard.test.mjs`(5 案) | R1:靜態掃描——掃描範圍不為空(含 `api-WDwloadFile.test.mjs`)、測試與工具無 CDN 網域、無非本機網址、真跑 `WDwloadFile(` 之測試檔(`WDwloadFile.test.mjs`、`api-WDwloadFile.test.mjs`)皆接上本機服務與隔離、夾具存在、README〈測試之網路需求〉 |
| `test/tools/lateChdirChild.mjs` | R4:子行程,於甲夾呼叫後立即切換工作目錄至乙夾 |
| `test/tools/sampleServer.mjs`、`test/tools/errText.mjs`、`test/fixtures/aigen.mp4` | R1、R2:共用夾具(本機樣本服務與缺陷重現路徑、`isolateExternal`、樣本之大小與雜湊常數)、`errText`(預期成功之下載於非預期 reject 時,只丟摘要文字,避免 `AxiosError` 之循環結構使 mocha JSON 報告消失)與樣本(138 KB,與 jsDelivr 上之檔逐位元相同) |

網路需求:`npm test` **不需外網**(README〈測試之網路需求〉).規則與站點全集見 `sgud/rule/`(索引 `rulebook.md`)R2~R4.

## 已知缺口與待辦

- 遮蔽之限制(見規則帳本 R3〈已知限制〉):長度小於 4 之值不遮;查詢值與 cookie 之值為 `true`／`false`／`null` 者不遮;常見之查詢值會連同訊息中同字一併取代;`Cookie` 中長度 4 以上之其他各值一律視為憑證;帶密碼之網址單獨帳號名不遮;名稱不帶憑證字樣之自訂標頭僅靠預設樣式;不繼承 `http.Agent` 之自訂 agent 仍攤開(wsemi 之已知限制);`queryValues: 'all'` 之多遮(`;` 分段、片段內查詢、`url` 以外來源之 `@` 片段與 `user`／`password` 並列).
- 整段路徑之長度不另檢查(超過系統上限而取不到狀態者由 `fsChkFileTarget` 拒收).
- `url` 只驗非空字串(`isestr`)與「帶帳密段須有方案」,不驗其他網址格式(格式錯誤者由 axios 回報,錯誤經遮蔽).
- 4xx、5xx、未跟隨之 3xx 之 reject 帶未消費之回應資料流(axios 行為,修前即然),不主動銷毀(呼叫端可能要讀錯誤本文);只有 `opt.signal` 已中止者因錯誤不交出而釋放.axios 採 fetch adapter 時,該釋放可能至伺服端再送資料或結束回應才關閉連線(規則 R5〈已知限制〉).
- `funProg` 回傳非原生 Promise 之物件(只有 `then` 者),其拒絕不接住(wsemi `evEmit` 只認原生 Promise).
- `fp` 被他程序以不共用刪除之方式開著(Windows)時,於傳輸結束才失敗(資料夾權限、磁碟空間亦不在請求前檢查);無純 Node 之測試法,以「`fp` 傳輸中變資料夾」案間接覆蓋同一失敗分支.
- 失敗時暫存檔之刪除為盡力而為(被他程序占用而刪不掉時可能殘留).
- 符號連結 `fp` 之測試於無權限建立符號連結之環境(本機 Windows,`EPERM`)為 pending;同一拒收路徑(`fsRenameFileSafe`)另以「`fp` 傳輸中變資料夾」案覆蓋(指向資料夾之 junction `fp` 自 R3 起於請求前即拒收).
- 不驗證完成後檔案大小與 `content-length`(Node 之 HTTP 解析已於傳輸中斷時拒收).
- 發布產物(`dist/`)內嵌 axios 之 Node 版(`toolg/gDistRollup.mjs` 之 `runin: 'nodejs'`,規則 R5),行為同 `src`;僅因自帶一份 axios,使用端 axios 之 `defaults`／interceptors 不作用.
- `toolg/gDistRollup.mjs` 之 `external` 列 axios 之 Node 版與其相依所用之全部 Node 內建模組;新增匯入內建模組者須補列(未列者建置時有警告).

## 最近一次驗證

- 2027-01-03(規則 R4 規則 4、9;晚於 1.0.97;改 `src/WDwloadFile.mjs`、主測試檔、README、規則帳本;wsemi 1.9.138):
  - 絕對路徑改用 wsemi `fsGetAbsPath`,自寫之 `absPathOf` 已移除;cookie 各組之值改由 `getDiagSecrets` 之 `cookies` 拆出,值為 `true`、`false`、`null` 者不再遮.
  - 查詢值之拆段(`queryUrlsOf`)維持自寫,待 wsemi 擴充(回饋 #28).
  - 新增「呼叫後立即切換工作目錄」4 案與 cookie 2 案;全套 `npm test`(經測試鎖)**143 passing、1 pending、0 failing**.
- 2027-01-01(外審發現之修正輪,規則 R4 規則 1、10 與 R5 規則 3;晚於 1.0.96;改 `src/WDwloadFile.mjs`、主測試檔、README、規則帳本;wsemi 1.9.135、axios 1.23.0):
  - 釋放回應之兩步各自隔離:任一步拋錯者,另一步、刪除暫存檔與交出原錯誤皆照常.
  - 取代 `fp` 之前先送出節流中之最後一次回報,再判是否已取消;使用端由該回報決定取消者(如限制大小)仍保留既有檔.
  - 全套 `npm test`(經測試鎖)**137 passing、1 pending、0 failing**;修前程式跑新測試為 3 紅.
- 2026-12-31(fe1940,外審發現之修正輪,規則 R5;`package.json` 為 1.0.95;改 `src/WDwloadFile.mjs`、主測試檔、README、規則帳本):
  - 請求階段失敗而已中止者先釋放所帶之回應;未給 `opt.signal` 者不帶 `signal` 鍵給 axios.
  - 全套 `npm test`(經測試鎖)**135 passing、1 pending、0 failing**.
  - 修前紅:定稿前之新測試對改前程式 3 紅、115 綠、1 pending;逐點改回舊寫法(不釋放、釋放時不攔讀取拋錯、仍帶 `signal: null`)皆轉紅;請求階段之失敗一律釋放之寫法使錯誤本文之既有 2 案轉紅,故不採.
  - 機械變異檢查(改動行) 9 項:首輪被殺 8、逾時 1(以 `--bail` 重跑轉被殺).未重建 `dist/`、未另跑打包產物.

- 2026-12-29(發布前驗收,規則 R5;`package.json` 為 1.0.94 時):新增 `opt.signal` 與其 7 案,逐點改回 7 項(各處之 signal 傳遞、入口檢查、拒絕值、無效值)皆轉紅;打包改取 axios 之 Node 版.打包檔之驗證:以解析鉤子把主測試檔所匯入之 `src/WDwloadFile.mjs` 換成暫存夾新建之打包檔,86 綠 30 紅,30 紅皆因測試改動安裝版 axios 之設定而打包檔自帶一份;使打包檔與測試共用同一份 axios 後 116 passing、0 failing.

- 2026-12-29(df1831,外部審查之修正輪,規則 R4;改 `src/WDwloadFile.mjs`、主測試檔、README、規則帳本〔拆為索引與 4 個分冊〕;`package.json` 為 1.0.94 時):
  - 全套 `npm test`(經測試鎖)**124 passing、1 pending、0 failing**(`WDwloadFile.test.mjs` 2、`api-WDwloadFile.test.mjs` 107 + 1 pending、`api-sampleServer.test.mjs` 10、`unit-testNetworkGuard.test.mjs` 5);主測試檔另連跑 20 次、全套連跑 5 次皆同.
  - 修前紅:定稿之主測試檔對改前程式 29 紅、78 綠、1 pending;逐項改回 22 項皆轉紅.
  - 新舊對拍 118 案:相同 115、刻意變更 3、其他不同 0;遮蔽 1080 個網址 × 33 個字樣漏遮 0.
  - 機械變異檢查(改動行) 316 項:首輪被殺 293、存活 23(等價 15、補案後轉被殺 8)、逾時 0.
  - Linux(node 24)容器實跑 11 種路徑寫法皆正確;未重建 `dist/`、未另跑打包產物.

- 2026-12-17(df1216c,改用 wsemi 1.9.116 之 `fsChkFileTarget` 與 `queryValues: 'all'`;改 `src/WDwloadFile.mjs`、主測試檔、README、規則帳本;尚未發布,發布包最新為 1.0.86):全套 `npm test`(經測試鎖)**103 passing、0 failing、1 pending**(改前基準 98／0／1);全套連跑 5 次、主測試檔單獨 20 次全綠;另一工作目錄之複本 103／0／1;eslint `--ext .mjs src test` 0 問題;機械變異檢查(本輪改動行)`killed 18/19 survived 1`(存活 1 為等價:展開 `undefined` 於 `try` 內被吞);改前程式跑新測試為紅 9 案(遮蔽清單之 `;` 分段、各狀態檢查之訊息與新增拒收);共用 agent 案以 wsemi 1.9.115 跑為紅(他下載之查詢值外洩),改後綠.改前改後之 reject 清單以 13044 個網址寫法、26088 次比對:**缺 0**、多遮 328 項.`fp` 對拍 55 案:放寬 0、新增拒收 4、訊息改變 12.

- 2026-12-16(df1216b,外審後之修正輪;改 `src/WDwloadFile.mjs`、主測試檔、README):全套 `npm test`(經測試鎖)**98 passing、0 failing、1 pending**(`WDwloadFile.test.mjs` 2、`api-WDwloadFile.test.mjs` 81 + 1 pending、`api-sampleServer.test.mjs` 10、`unit-testNetworkGuard.test.mjs` 5;改前基準 85／0／1);全套連跑 5 次、主測試檔單獨 20 次全綠;發布包解開之另一配置 98 passing、1 pending;eslint `--ext .mjs src test` 0 問題;自有套件使用界線掃描必修 0、待判讀 0;機械變異檢查(本輪改動行)`killed 129/134 survived 5`(5 項皆等價,附可重跑之對拍腳本);修前紅:缺陷案以改前程式跑為紅(11 案、另密碼含 tab 1 案),改後為綠.未重建 `dist/`、本輪未另跑打包產物.
- 2026-12-16(R3,連結、路徑與暫存檔名、訊息、遮蔽;相依升級 `wsemi` 1.9.113→1.9.115;改 `src/WDwloadFile.mjs`、測試與 README):全套 `npm test`(經測試鎖)**85 passing、0 failing、1 pending**(`WDwloadFile.test.mjs` 2、`api-WDwloadFile.test.mjs` 68 + 1 pending、`api-sampleServer.test.mjs` 10、`unit-testNetworkGuard.test.mjs` 5;改前基準 60／0／1);全套連跑 5 次、主測試檔單獨 20 次全綠;發布包解開之另一配置 85 passing、1 pending;eslint `--ext .mjs src test` 0 問題;機械變異檢查 `killed 162/174 survived 12`(12 項皆等價,理由與反證見主控交付夾之存活清單);自有套件使用界線掃描必修 0、待判讀 0;以本機假伺服器對本輪重建之打包產物跑 20 個失敗情境,拒絕值不含測試憑證、無暫存檔殘留(現行 `dist/` 未重建).修前紅:缺陷案以改前程式跑為紅,改後為綠.
- 2026-12-07(R2,下載缺陷修正輪;改 `src/WDwloadFile.mjs` 與測試):全套 `npm test`(`mocha --parallel`,經測試鎖)**60 passing、0 failing、1 pending**(`WDwloadFile.test.mjs` 2、`api-WDwloadFile.test.mjs` 43 + 1 pending〔符號連結,本機無權限〕、`api-sampleServer.test.mjs` 10、`unit-testNetworkGuard.test.mjs` 5);最終樹連跑全套 6 次、`api-WDwloadFile.test.mjs` 單檔 10 次全綠;修前版(鏡像根)新測試 44 案中 33 紅、10 綠、1 pending,尾端呼叫案修前連跑 10 次皆紅;發布包解開之另一配置(`npm pack` 之 tgz 解開、自建 `node_modules`(複本、無目錄連結)、掛解析守門並以負、正對照確認、工作目錄為解開目錄)60 passing、1 pending;eslint `--ext .mjs src test` 0 問題;機械變異檢查最終樹 `killed 83/83 survived 0`(首輪 `73/91`,存活者處置見規則帳本 R2);外部審查 1 位完成(`go-deepseek`,8 條),經讀碼核對後處理,見規則帳本 R2.
- 2026-11-25(R1,測試樣本改本機供應輪;只改測試端、`src/` 0 行改動):全套 14 passing、0 failing;連跑 5 次全綠;環境代理指向不通之 `127.0.0.1:9` 時全綠;發布包解開之另一配置 14 passing;新測試之變異 26 項全被抓.
