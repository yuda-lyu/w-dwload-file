import rollupFiles from 'w-package-tools/src/rollupFiles.mjs'
import getFiles from 'w-package-tools/src/getFiles.mjs'


let fdSrc = './src'
let fdTar = './dist'


//ms, 以外部模組引用之Node內建模組(含axios之Node版與其相依所用者)
let ms = [
    'assert',
    'buffer',
    'crypto',
    'events',
    'fs',
    'http',
    'http2',
    'https',
    'net',
    'os',
    'path',
    'querystring',
    'stream',
    'stream/promises',
    'string_decoder',
    'tls',
    'tty',
    'url',
    'util',
    'zlib',
]


rollupFiles({
    fns: 'WDwloadFile.mjs',
    fdSrc,
    fdTar,
    // nameDistType: 'kebabCase',
    hookNameDist: () => {
        return 'w-dwload-file'
    },
    runin: 'nodejs', //本套件只於Node執行: 未給者依賴取其瀏覽器版(axios即改走fetch, 代理、轉址次數與進度總量皆與src不同)
    globals: Object.fromEntries(ms.map((m) => [m, m])),
    external: ms,
})

