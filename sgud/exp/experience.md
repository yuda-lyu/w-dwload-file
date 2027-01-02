# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 請求階段之中止與 axios 之全域設定(2026-12-31;規則 R5)

- **「失敗一律釋放回應」與「錯誤本文仍可讀」互斥**:請求階段失敗所帶之回應,未中止時要交給呼叫端讀取,只有已中止(錯誤不交出)才可釋放.以一律釋放之寫法實跑,錯誤本文之既有案即轉紅;改動釋放之處前先查該回應是否仍要交給呼叫端.
- **給 axios 之選項,`null` 與「不帶此鍵」不同**:`null` 會蓋掉 `axios.defaults` 之同名設定.新增轉交給 axios 之選項時,未給者一律不帶鍵,並以「`'signal' in config` 為否」與「全域預設實際生效」兩種案把關.
- **非 2xx 而中止之時點用回應攔截器造**:axios 於拒絕後即移除自己之中止監聽,其後到本函數收到拒絕之間才中止者,只有本函數能釋放.於攔截器內呼叫 `abort()` 可穩定落在此時點;從外部計時中止會落在別的階段而驗不到.
- **fetch adapter 之「已取消」不等於「連線已關閉」**:axios 1.22 把回應本體包成另一層串流,`cancel()` 只結束該層,內層正等待下一塊時要等到伺服端再送資料才關閉;是否遇到取決於取消當下之時序(單獨探測時數毫秒內關閉,於攔截器後取消則否).測試以「讀取得 `done`」驗已取消,再由伺服端送一塊資料後驗連線關閉,不以等待時間賭.

## 進度回調之隔離、儲存位置之定位、憑證來源(2026-12-29;規則 R4)

- **外審之發現要先實跑再分類**:16 條中 1 條不成立(壓縮回應於失敗後不釋放連線:18 種組合皆於 1 毫秒內關閉,axios 以 `stream.pipeline` 串接解壓,銷毀解壓串流即銷毀上游);但沿同一條查下去,找到鄰近而成立之情形(未壓縮、設有 `maxContentLength`、暫存檔建不出).另 1 條之重現程式沒有走到所稱之路徑,改以替身重現才成立.
- **回調拋出 `null`、`undefined`、`''`、`0`、`false` 時,串流層給的是誤導之錯誤**:改前實測皆為 `ECONNRESET`,而伺服端並未斷線.失敗與否由 `evEmit` 之 `funError` 有沒有被呼叫判定,不看拋出之值.
- **`path.resolve` 於 POSIX 會收合 `link/../x`**,與系統解開連結後之位置不同;只接上工作目錄才與改前相同.在 Linux 容器內以連結實跑核對,不以推論代替.
- **POSIX 行為在 Windows 上以替身測**:暫換 `process.platform`、`path` 之函數與 `fs` 之同步函數,使下載止於建立暫存檔,斷言所建資料夾與開檔路徑;另以容器(掛載唯讀之套件夾、不連網)實跑 11 種路徑寫法核對一次.替身證明走哪條路,容器證明結果.
- **見紅之執行會真的寫檔**:以改前版跑「工作目錄已不存在」一案時,檔案寫進了專案根目錄.相對路徑之案一律指向測試暫存夾之相對路徑,跑完看 `git status`.
- **`getDiagSecrets` 之 `values` 收原值**(數字、包裝字串由它判定),先自行 `typeof v === 'string'` 過濾反而漏列;只有要切字串衍生者(`Authorization` 之方案後、`Cookie` 之各組)才先以 `cstr` 轉字串.
- **一組來源共用一個 `try` 會連帶略過**:其中一項讀取拋錯,其後各項全部不列.改為逐項各自攔截(`readAll`).
- **對拍工具先植入差異**:三種植入(進度口徑、遮蔽來源、訊息)中有一種第一次驗不出來,因為該來源另有一處涵蓋;換一個獨立之來源後才證明工具有鑑別力.
- **機械變異檢查找到人工逐項改回看不出之缺口**:節流之間隔與完成後取消等候中之回報,原本改掉也全綠(既有案只看次數上限與失敗後);以假時鐘(`node:test` 之 `mock.timers`,只換 `setTimeout` 與 `Date`)配合「暫存檔已寫入之位元組數」作同步點,才能不等真實時間而定住 1000 毫秒.輪詢須改用 `setImmediate` 與 `performance.now()`,否則一起被凍住.
- **同一個值有兩個來源時,拿掉其一不會變紅**:網址查詢值之原字面在呼叫端網址已由另一來源涵蓋,只有轉址目標才獨靠它;補案要選只有該來源涵蓋之情形.

## 測試樣本改本機供應(2026-11-25;規則 R1)

- **以代理環境變數模擬斷網,axios 亦遵守**:axios 之 Node http 轉接器經 `proxy-from-env`(本庫裝 2.1.0)讀 `<proto>_proxy`/`all_proxy`/`no_proxy`(小寫優先於大寫;實測:http 與 https 之對外請求落到代理 `127.0.0.1:9` 皆 `ECONNREFUSED`,錯誤物件之 `cause.address`/`cause.port` 可驗證「確實被導向不通代理」而非逾時);Node 內建 `fetch`(undici)預設不讀,不受影響.`proxy-from-env` 2.1.0 不讀 `npm_config_*`(1.x 會讀),`isolateExternal` 仍一併蓋掉以跨版本保險;`NO_PROXY` 須強制設定(使用者環境之代理若無此項,本機位址亦會繞經代理而失敗).使用者環境設 `NODE_USE_ENV_PROXY=1` 時 axios 改由 Node 原生處理(程序啟動時快照),隔離不生效,`api-sampleServer` 之 `isolateExternal` 案會轉紅(未實測,依 `node_modules/axios/lib/adapters/http.js` 推論).
- **對外請求探測目標用 RFC 5737 之 `192.0.2.1`**(文件用位址,不可路由,不會真送出封包到某個真實主機);隔離若失效,該請求會逾時(測試設 10 秒),不會連到真實服務.
- **關閉服務**:變異「測試不呼叫 `server.close()`」會使 mocha 行程不結束(實測被逾時終止),故守門測試逐檔掃描 `server.close()`;`close()` 內併用 `closeAllConnections()` 以關閉保持連線者(沿用 w-dwload-dlp 之作法,未另行驗證其必要性).
- **樣本之取得**:樣本與 jsDelivr 上之檔逐位元相同(2026-11-25 下載比對,140769 位元組),本機另有 `w-demores` 原始庫,本套件不加相依只存夾具(138 KB).
- **進度回報之取樣點**:本機服務以每塊 16 KB 分塊送出(`SAMPLE.pieceSize`,每塊間讓出事件迴圈),`funProg` 才有多個取樣點;一次整包送出時用戶端可能只收到 1 塊,「throttle 被拿掉」之變異即測不出.測試以「100% 前之回報次數 ≤ 耗時整秒數＋2」把關 throttle(JSDoc 範例之輸出為 1 次處理中進度加最後之 100%).

## 連結、路徑檢測、暫存檔名與錯誤遮蔽(2026-12-16;規則 R3)

- **`fsIsFolder`/`fsCreateFolder` 預設不跟連結**:判定與建立上層資料夾須皆帶 `{ followLink: true }`,只改一邊仍會拒收 junction 之上層;指向檔案或失效之連結仍拒,須各有測試案(junction 不需系統權限,檔案符號連結需開發人員模式).2026-12-07 段所記「`fsIsFolder` 對 junction 回 false,資料夾連結不會在請求前被擋」自 R3 起不成立(改以跟連結判定,請求前拒收).
- **`maskDiagErr` 遮 axios 錯誤時一定回副本,副本之 `response.data` 不是串流**:`responseType: 'stream'` 之非 2xx 錯誤本文會讀不到,須自行接 `PassThrough`(`pipelineCb(原串流, body)`)掛回;另「無需遮罩時回原物件」之身分不變只適用非 axios 錯誤,測試須分開斷言.
- **`getDiagSecrets` 把無帳密網址之主機:埠當憑證**:宣告前把主機代換為虛擬主機(該名稱不出現於錯誤值);只有帳號無密碼之網址則反過來要以 `values` 宣告帳號與其 Basic 編碼(`http://<權杖>@host` 之權杖).網址帳密另會以 Node 之 `_options.auth` 出現在錯誤物件深處,不宣告即外洩.預設鍵名不含 `cookie`/`set-cookie`,標頭值須自行宣告.
- **扣住回應之測試必須與下載結果競速**:`await gate.reached` 不競速時,受測碼在請求前就失敗(變異或修前版)會懸到測試逾時,一次機械變異檢查每個變異要數分鐘;改以 `atGate()`、`whilePending()`(下載先落定即斷言失敗)後,百餘個變異約 16 分鐘跑完.
- **測 `src` 全綠不代表發布產物(`main`)可用**:建置產物內嵌 axios 之瀏覽器版,回應本體是 Web `ReadableStream`,下載中途失敗時 `res.data.destroy()` 自己拋 `TypeError` 並殘留暫存檔;同一原因使遮罩副本之回應本體變成字串.驗法:以暫存夾重建(不動 `dist/` 與 `toolg/`),把主測試檔鏡像一份、`src/WDwloadFile.mjs` 換成轉出該產物之薄殼再跑;產物之 axios 是另一實例,改寫 `axios.defaults`／`interceptors`／`axios.get` 之案必紅,屬測法限制.要在 `src` 端重現 Web 串流,把 `axios.defaults.adapter` 暫設 `'fetch'`.
- **機械變異檢查被中途停掉**:原始碼停在被變異之版本,須以 `mutcheck.mjs --restore <輸出夾>`(引數是輸出夾)還原並核對雜湊;殘留之測試鎖由下一次 `quiet-run` 自動回收,不手動刪鎖目錄.
- **解析不成之網址最容易漏遮**:只驗正常網址與相對網址時全綠,實際上協定相對(`//<權杖>@host`)、主機或埠寫錯且帳密含空白、`https:` 漏寫斜線者,帳密原樣出現在錯誤值.多段「解析失敗就退一步」的寫法每段各有漏網;改為一律代換主機段後解析一次(只取帳密段與查詢字串)即全數涵蓋,程式也更短.作法:以替身取代 `axios.get`(拋出帶原網址之錯誤,不連網),以「方案×主機×路徑×帳密位置×權杖字元」之組合整段跑 `src`,一次列出漏遮形態(本次 8910 種).
- **測試用假憑證字串不要含 `SECRET`、`PWD` 等字樣就以為足夠**:預設遮蔽樣式可能因字樣而替受測碼遮掉,使缺陷不紅;漏遮形態另以中性字串探測.
- **放寬檢查之變異會讓「無效值」案真的寫檔**:無效 `fp` 之案若以 repo 根為工作目錄,變異版把空白檔名當合法值即在根目錄寫出樣本.無效值案一律 `process.chdir` 到夾具資料夾,並斷言夾具未寫出任何檔.
- **網路守門會掃測試原始碼中之網址字面**(含註解):故意寫壞的主機(如 `http://[`)會被判為外部網址;改用本機名加錯誤埠號,或以 `${…}` 帳密段起首.

- **URL 解析器會剔除 tab 與換行,錯誤物件卻存原字面**(df1216b):`getDiagSecrets` 由解析後之網址取帳密,`config.url` 是呼叫端之原字串,帳密段含此二字元者原樣留在錯誤值.凡「解析後取秘密」者另以原字面宣告一次;測試用帶 tab 之密碼.
- **mocha 案例名含 `.` 與路徑無妨,但「否定」類斷言要比對整句**:遮罩結果以整句相等(`'rejected ***'`)斷言,只斷「不含權杖」者抓不到「遮掉一部分」之變異(例如切掉首字元後仍遮到其餘).

## 下載缺陷之修正(2026-12-07;規則 R2)

- **壓縮回應之 `content-length` 不是計數之位元組數**:axios 於透通解壓時把 `res.data` 換成 zlib 串流並**刪除 `content-encoding`**,故不能以該標頭判斷是否壓縮;實測以 `res.data instanceof http.IncomingMessage` 判斷資料流是否為原始回應(修前 1 MiB 樣式資料壓成約 4 KB 之 gzip,進度算到 367.97%).
- **axios 之 `timeout` 會中止傳輸中之串流本文**(不只等回應標頭):測試「傳輸中逾時」驗證其 reject 後既有檔不動、暫存檔已清;不必另寫 e2e 逾時案.
- **`getPathParent('abc.mp4')`(純檔名)回空字串**:對它呼叫 `fsCreateFolder('')` 再以 `chkFsResult` 檢查會誤拋,須先判 `isestr(fd)`;有測試案(純檔名,於測試資料夾內 `process.chdir` 後還原)守住.
- **`fsRenameFileSafe` 之目標為連結或資料夾時拒收**:故 `fp` 為連結者於傳輸結束才以固定字串失敗(README〈Breaking changes〉已寫);`fp` 於傳輸中被換成資料夾亦同(有測試案).
- **暫存檔於 `unlinkSync` 前寫入流須已關閉,但不必自己等**:Windows 上未關閉之檔刪不掉;`stream/promises` 之 `pipeline` 於失敗時等全部串流(含寫入流)關閉才 reject(Node v24.22.1 實測三例,reject 時 `ws.closed` 為 true),故失敗處理內之「等寫入流 close」(`whenClosed`)是不可達之死碼——機械變異檢查之存活者揭露,已移除.暫存檔以 `openSync(…, 'wx')` 排他建立並以 `createWriteStream(null, { fd })` 接上,`created` 旗標才確定「是本次建立」,失敗只清本次建立者;`createWriteStream(null, { fd })` 於合法 fd 不同步拋錯(實測 1000 次).
- **失敗時須 `res.data.destroy()` 釋放連線**:伺服端仍在等放行時,以 `armGate().closed`(回應之 `close` 事件)觀察用戶端是否已斷線;拿掉 `destroy()` 之變異只有這個觀察點抓得到.
- **mocha 之 JSON reporter 遇 `AxiosError` 會靜默不輸出報告**:測試失敗時若錯誤物件(或其 `actual`/`expected`)含 axios 之請求與回應(循環結構),JSON reporter 序列化失敗而不寫報告、離開碼 0——依 JSON 報告判殺之工具(如機械變異檢查)會把「測試已紅」誤判為存活.預期成功之下載一律經 `dl()`/`errText`(`test/tools/errText.mjs`)把非預期 reject 轉成只含摘要文字之錯誤.
- **`assert.deepEqual` 比對大緩衝區失敗時極慢甚至耗盡記憶體**(140 KB 之內容對 43 位元組,數秒至 `Array buffer allocation failed`):比對檔案內容改用 `Buffer#equals` 或雜湊(`assertOld()`、`sha256`).
- **連結類 `fp` 之行為(Windows)**:`fsIsFolder` 對 junction 回 false(以 `lstat` 判斷),故資料夾連結不會在請求前被擋,而於傳輸結束由 `fsRenameFileSafe` 拒收(`failed to save the file to fp`),連結不動;檔案符號連結在未開啟開發人員模式之 Windows 上 `symlinkSync` 回 `EPERM`(測試以 try/catch 後 `this.skip()`),junction 與硬連結不需權限.硬連結可驗「取代而非就地覆寫」(舊硬連結保留舊內容).
- **axios 之 `AxiosHeaders` 辨識**:axios 1.21.1 之 `core/Axios.js` 以 `instanceof` 或標籤 `AxiosHeaders` 加容器方法辨識其他副本之實例(`mergeConfig` 之 `headersToObject` 僅 `instanceof`),`isHeaders` 以標籤 `[object AxiosHeaders]` 接受其他副本之實例,避免靜默改用 `{}` 而遺失標頭.
- **外部審查之使用**:審查者於快照夾讀檔時會順著 `node_modules` 讀 axios 原始碼,脈絡逼近 160K 前須注意;其意見以讀碼逐條核對,例如「`whenClosed` 之 `ws.closed` 於 Node 18 以前不存在」已被「該函數不可達而移除」覆蓋.
- **測試之確定性**:傳輸中之狀態(既有檔仍完整、暫存檔存在)以閘門路由(`/gate/…` 送完數塊後等 `armGate().release()`)取得,不靠睡眠;「失敗後無進度回報」是否定斷言,以 1.2 秒觀察窗(大於節流 1000 ms)取得,修前版連跑 10 次皆紅;`fp` 無效值測試斷言 `server.requests.length === 0`.
- **修前紅須在鏡像根跑**:修前版對 `''`、`'   '`、`-1` 等 `fp` 不會拒收而會真的寫檔(於工作目錄留下以空白或全形空白命名之檔);故修前紅於 `./tmp/` 下之鏡像根(只複製檔案、不建目錄連結,`node_modules` 向上解析)以鏡像根為工作目錄跑,不在本庫根目錄跑.
- **合成之拒收輸入**:已撤銷之 `Proxy` 讀取即拋錯,`Object.prototype.toString.call(它)` 亦拋錯,測試標籤改用明寫之標題字串,不由值推導.
- **工具與換行**:`src/WDwloadFile.mjs`、`README.md` 於工作樹為 CRLF(索引為 LF,`autocrlf=true`、`.editorconfig` 為 crlf),Write 工具寫出 LF——改後以換行正規化腳本統一為 CRLF 再驗(`file` 顯示 CRLF);測試與 sgud 為 LF.mocha 之 JSON reporter 不印 `N passing`,`quiet-run` 會警告找不到摘要行,統計以 JSON 內 `stats` 為準.
- **發布包配置之安裝**:本機 npm 設有新版冷卻期,`npm ci` 對鎖檔版本報 `ETARGET`(加 `--min-release-age=0` 可蓋過,鎖檔版本須與工作樹已安裝者相同),重試時又遇 npm 快取內容檔 `ENOENT`;改為把工作樹之 `node_modules` 複製進解開目錄(複本、無目錄連結,掃描確認 0 個連結)後跑全套.
- **下載完成與取代既有檔之間仍有空檔**(2027-01-01):`pipeline` 完成後不再理會 signal,而節流中之最後一次回報原於取代之後才因完成而捨去,使用端以回報之計數限制大小者,最後一塊逾限時檔案已被取代.取代之前先 `flush` 節流、再以 `throwIfAborted` 判一次;測試以替身使中止恰排在 `pipeline` 完成之後,不靠時間.
- **以共用函數取代自寫之路徑轉換,要連同其後之檢查一起比**(2027-01-03):單看轉換結果,`/./\b.txt` 與 `/\b.txt` 指同一檔;接著交給 `fsChkFileTarget` 時前者可存檔、後者被當成受保護之路徑.Windows 上 64 種寫法之入口結果全同,此差異只在 Linux 容器(唯讀掛載、不連網)才看得到;既有之 POSIX 替身案亦轉紅.
- **替身要跟著換來源**:`fsGetAbsPath` 於 POSIX 以 `fs.realpathSync.native('.')` 取工作目錄,只替換 `process.cwd` 之測試對它無效.
- **`getDiagSecrets` 之 `cookies` 給法不同,漏的東西不同**(2027-01-03):`Cookie` 標頭整串給,第 2 組起名稱同 `Set-Cookie` 屬性者(`path=/…`)不列;逐組給而不先去前後空白,清單會含帶空白之組,遮蔽時連訊息內之空白一併吃掉(`denied *** ok` 變成 `denied*** ok`);其長度以解碼後計,`%2F%2F` 這類字面 6 字元而解碼後 2 字元之值不列.改用前以數千種標頭逐值比對清單與遮後文字,才看得出這三種.
