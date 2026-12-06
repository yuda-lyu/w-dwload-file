//errText, 失敗值之摘要文字(字串原樣; 錯誤物件取code與message; 其餘取型別): 只回傳字串, 不回傳物件本身
//用途: 測試內非預期之reject若直接丟出axios之錯誤物件(內含請求、回應與連線之循環結構), mocha之json報告會無法輸出而整份消失(離開碼0、無報告),
//      使以json報告判定測試成敗之工具(如變異檢查)把「測試已紅」誤判為「無事」; 改丟只含摘要文字之一般錯誤, 失敗在任何reporter下皆可見
function errText(err) {
    if (typeof err === 'string') {
        return err
    }
    if (err instanceof Error) {
        return `${err.name}${err.code ? ` ${err.code}` : ''}: ${err.message}`
    }
    return `(${typeof err})`
}


export { errText }
