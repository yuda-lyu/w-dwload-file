//子行程: 於甲夾呼叫WDwloadFile後立即切換工作目錄至乙夾(工作目錄為行程層級之狀態); 網址由測試給(本機服務), 對外請求一律經不通之代理
//用法: node lateChdirChild.mjs <網址> <甲夾> <乙夾> <fp>; 結果以JSON印於標準輸出
import WDwloadFile from '../../src/WDwloadFile.mjs'
import { isolateExternal } from './sampleServer.mjs'


let [url, fdA, fdB, fp] = process.argv.slice(2)


isolateExternal()
process.chdir(fdA)
let pm = WDwloadFile(url, fp)
process.chdir(fdB) //呼叫後立即切換, 其間沒有任何等待
let r = await pm.then((v) => ({ ok: v }), (err) => ({ err: String(err?.message ?? err) }))
process.stdout.write(JSON.stringify(r))
