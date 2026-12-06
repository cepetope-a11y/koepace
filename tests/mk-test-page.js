// 画面テスト用：web/index.html をコピーして「全員Pro」のテストスイッチだけ入れた web/.test-index.html を作る
// （本番の index.html は PRO_TEST_UNLOCK=false のまま。本番がfalseであることもここで確かめる）
const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', 'web', 'index.html');
const html = fs.readFileSync(src, 'utf8');
if (!/var PRO_TEST_UNLOCK=false,/.test(html)) { console.log('NG: 本番の index.html で PRO_TEST_UNLOCK が false ではありません'); process.exit(1); }
fs.writeFileSync(path.join(__dirname, '..', 'web', '.test-index.html'), html.replace('var PRO_TEST_UNLOCK=false,', 'var PRO_TEST_UNLOCK=true,'));
console.log('本番は PRO_TEST_UNLOCK=false を確認。テスト用ページを作りました');
