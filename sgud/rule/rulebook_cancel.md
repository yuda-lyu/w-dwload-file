# 規則帳本:取消下載、打包取 axios 之 Node 版

本檔為`rulebook.md`之分冊,總說明與〈分冊索引〉見該檔.

## R5 以 opt.signal 取消下載;打包取 axios 之 Node 版(2026-12-29;來源:回饋 #22 與主控裁定)

- **為何**:①進度回調之拋錯不再影響下載(R4),使用端須另有中止之方式;②打包檔原內嵌 axios 之瀏覽器版,轉址次數、進度總量、錯誤碼、代理皆與 `src` 不同.
- **規則**:
  1. **`opt.signal` 只收 `AbortSignal`**(wsemi `isAbortSignal`);未給(`undefined`、`null`)為不可取消;給了而無效或讀取拋錯者 reject `invalid opt.signal: must be an AbortSignal`(視為未給即無法取消而使用端不知,故拒收;同 w-conver-core 之 `INVALID_SIGNAL`).`opt` 本身不是一般物件者仍視為未給(R2).
  2. **reject 值一律為 `signal.reason` 之原值**(同 `fetch` 與 w-conver-core),不遮蔽、不包裝;各階段相同.
  3. **界線為取代 `fp` 之前**:入口已中止者於建立資料夾與請求之前即拒;回應前由 axios 之 `signal` 中止;傳輸中由 `pipeline` 之 `signal` 中止(不依賴 adapter 於回應後是否仍理會 signal);`pipeline` 完成之後不再理會 signal,故於送出節流中之回報(R4 規則 1)後、取代 `fp` 之前以 `throwIfAborted` 再判一次.中止後走與失敗相同之清理(取消節流、釋放連線、刪暫存檔).請求階段失敗而已中止者,錯誤不交出,故其所帶之回應(非 2xx)先經 `releaseBody` 釋放再拒絕;未中止者之回應本體隨錯誤交給呼叫端讀取,不釋放(R3 規則 6).取代 `fp` 之後(含最後一次回報內)中止者照常 resolve.
  4. **不在 signal 上留監聽**:成功、失敗、取消後皆為 0(監聽由 axios 與 `pipeline` 自行移除,本套件不自加).
  5. **未給 `opt.signal` 者不帶 `signal` 鍵給 axios**(給 `null` 會蓋掉 `axios.defaults.signal`);由 axios 之全域預設取消者,reject 值為 axios 之取消錯誤(`ERR_CANCELED`,經 `maskErr`),能否中止由所用之 adapter 決定(README 已載).發布檔自帶一份 axios,使用端之 `axios.defaults` 不作用.
  6. **`toolg/gDistRollup.mjs` 一律 `runin: 'nodejs'`**,`external` 列全部所用之 Node 內建模組.
- **盤點指令**:`Grep "signal" src`(略去 JSDoc 與註解:讀取 1、入口檢查 1、`axios.get` 1、`pipeline` 1、取代 `fp` 之前 1、兩個 `catch` 各 1);`Grep "runin" toolg`(1).
- **把關測試**(`test/api-WDwloadFile.test.mjs`):`opt.signal cancels the download` 之 11 案(規則 3 之取代前再判:`the report held back by the throttle …`;規則 3 之非 2xx 釋放:`a 404 whose connection stays open …`;規則 5:`without opt.signal the signal of axios.defaults applies …`),另 `opt is read through getOptReader` 之 `signal is handed to axios only when it is given`(規則 5).
- **已知限制**:axios 採 fetch adapter 時,回應本體另包一層串流(axios 1.22 之 `trackStream`),正等待下一塊資料時取消者,至伺服端再送資料或結束回應才關閉連線;本套件取不到內層之串流,不繞過.Node adapter(`src` 與 `dist` 之預設)立即關閉.
- **打包之驗證作法**(改 `toolg/gDistRollup.mjs`、升 axios 或 w-package-tools 時):以 `gDistRollup.mjs` 之複本(只改 `fdTar` 至 `./tmp/`,另把 axios 列入 `external` 與 `globals`)建置,以 `module.registerHooks` 把測試所匯入之 `src/WDwloadFile.mjs` 換成該打包檔、並使其 `axios` 解析至 `node_modules/axios/index.js`(與測試同一份),主測試檔須全綠;另以原設定之打包檔跑,紅案須只有改動安裝版 axios 設定者.
