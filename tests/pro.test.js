// Pro（有料版）と無料版の線引きの確認（node tests/pro.test.js）
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const URL='file://'+require('path').join(__dirname,'..','web','.test-index.html');
let fails=0, n=0; function ok(c,m){n++; if(!c){fails++; console.log('NG:',m);}}
(async()=>{const b=await chromium.launch();
async function page(init,opt){const p=await b.newPage(Object.assign({viewport:{width:400,height:860},locale:'ja-JP',timezoneId:'Asia/Tokyo'},opt||{}));
  p.errs=[]; p.on('pageerror',e=>p.errs.push(String(e))); await p.addInitScript(init||(()=>{})); await p.goto(URL); await p.waitForTimeout(300); return p;}
const vis=(p,sel)=>p.evaluate(s=>{const e=document.querySelector(s); return !!e&&e.offsetParent!==null&&!e.closest('[hidden]');},sel);
const st=p=>p.evaluate(()=>JSON.parse(localStorage.getItem('paceProtoV1')).S);

// 1. 無料版：保存されていた有料の設定は無料版の範囲に直る
let p=await page(()=>{if(!sessionStorage.x){sessionStorage.x=1; localStorage.setItem('koePro',JSON.stringify({devFree:true})); localStorage.setItem('paceProtoV1',JSON.stringify({S:{dist:'custom',customKm:100,goal:12345,adj:{0:5},interval:5,speed:1,voice:true,profile:'even'}}));}});
let s=await st(p); ok(s.dist==='full'&&s.goal%600===0&&!Object.keys(s.adj).length,'無料版に直る '+JSON.stringify([s.dist,s.goal,s.adj]));
ok(await p.evaluate(()=>document.getElementById('gh').readOnly&&document.getElementById('gs').readOnly),'目標の入力は読み取り専用');
ok(await vis(p,'#goalStep')&&await vis(p,'#lockSec'),'10分の±と鍵が見える');
const g0=s.goal; await p.click('#gUp'); s=await st(p); ok(s.goal===g0+600,'＋10分'); await p.click('#gDown'); await p.click('#gDown'); s=await st(p); ok(s.goal===g0-600,'−10分');
ok(await p.evaluate(()=>!document.querySelector('#segBody input')&&!document.querySelector('#segBody button')),'5kmごとの調整なし');
ok(await vis(p,'#lockSeg')&&!(await vis(p,'#resetAdj')),'配分の鍵');
// 距離「その他」→ Proのシート
await p.click('#distPills .pill:nth-child(4)'); ok(await vis(p,'#proSheet .sheetin'),'その他でProのシート');
ok((await p.textContent('#proHit')).includes('200km'),'押した機能を表示'); ok((await p.textContent('#proPrice'))==='800円','800円');
ok(await vis(p,'#buyBtn')&&await vis(p,'#restoreBtn')&&await vis(p,'#proLater'),'購入・復元・いまはしない');
await p.click('#buyBtn'); ok((await p.textContent('#proMsg')).includes('アプリ版'),'ウェブ版では購入できない案内');
await p.click('#proLater'); ok(!(await vis(p,'#proSheet .sheetin')),'閉じる'); s=await st(p); ok(s.dist==='full','距離は変わらない');
// 目標の入力を押す → シート
await p.click('#gm'); ok(await vis(p,'#proSheet .sheetin')&&(await p.textContent('#proHit')).includes('秒'),'目標の入力でシート'); await p.click('#proClose');
// ハーフの選べるタイムは10分きざみ
await p.click('#distPills .pill:nth-child(2)'); const q=await p.$$eval('#quickPills .pill',a=>a.map(x=>x.textContent)); ok(q.join()==='1:40,2:00,2:20,2:40','ハーフ '+q);
await p.click('#quickPills .pill:nth-child(3)'); s=await st(p); ok(s.goal===8400,'2:20');
await p.click('#distPills .pill:nth-child(3)'); const q2=await p.$$eval('#quickPills .pill',a=>a.map(x=>x.textContent)); ok(q2.join()==='40分,50分,60分,70分','10km '+q2);
await p.click('#distPills .pill:nth-child(1)');
// タイムスケジュール：スタートとゴールの時刻だけ
await p.fill('#startClock','09:00'); await p.dispatchEvent('#startClock','change');
const rows=await p.$$eval('#planBody tr',a=>a.map(r=>r.lastElementChild.textContent));
ok(rows[0]==='9:00:00','スタートの時刻 '+rows[0]); ok(rows.slice(1,-1).every(x=>x==='🔒'),'間は鍵'); ok(/^1[23]:/.test(rows[rows.length-1]),'ゴールの時刻 '+rows[rows.length-1]);
await p.click('#planBody .lockc'); ok((await p.textContent('#proHit')).includes('関門'),'予定時刻の鍵でシート'); await p.click('#proClose');
// 号砲：これから先は鍵、過去はOK
await p.click('#toReady'); await p.waitForTimeout(200);
const fut=await p.evaluate(()=>{const d=new Date(Date.now()+3600e3); return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2);});
await p.fill('#gunClock',fut); await p.dispatchEvent('#gunClock','change'); await p.waitForTimeout(100);
ok((await p.textContent('#gunBtn')).includes('PRO'),'予約は鍵'); await p.click('#gunBtn'); ok(await vis(p,'#proSheet .sheetin')&&(await p.textContent('#proHit')).includes('予約'),'予約でシート');
ok(await p.evaluate(()=>document.getElementById('v-ready').classList.contains('on')),'予約は始まらない'); await p.click('#proClose');
const past=await p.evaluate(()=>{const d=new Date(Date.now()-600e3); return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2);});
await p.fill('#gunClock',past); await p.dispatchEvent('#gunClock','change'); await p.waitForTimeout(100);
ok(!(await p.textContent('#gunBtn')).includes('PRO'),'過去の時刻は無料'); await p.click('#gunBtn'); await p.waitForTimeout(300);
ok(await p.evaluate(()=>document.getElementById('v-run').classList.contains('on')),'押し忘れの復帰で走行画面');
// 走行中：目標変更の予定表は鍵、シートは「レースのあと」
const bb=await (await p.$('#setBtn')).boundingBox(); await p.mouse.move(bb.x+bb.width/2,bb.y+bb.height/2); await p.mouse.down(); await p.waitForTimeout(1300); await p.mouse.up(); await p.waitForTimeout(200);
const cr=await p.$$eval('#cSchedBody tr',a=>a.map(r=>r.lastElementChild.textContent)); ok(/^\d+:\d\d:\d\d$/.test(cr[0])&&cr.slice(1,-1).every(x=>x==='🔒')&&cr[cr.length-1]!=='🔒','走行中の予定表：スタートとゴールだけ '+[cr[0]].concat(cr.slice(-2)));
await p.click('#cSchedBody .lockc'); ok(await vis(p,'#proRace')&&!(await vis(p,'#buyBtn')),'走行中は購入しない'); await p.click('#proClose');
ok(!p.errs.length,'エラー '+p.errs); await p.close();

// 2. 開発者用の切り替え（テスト版は最初はすべて使える）
p=await page();
ok(await p.evaluate(()=>!document.getElementById('gh').readOnly)&&!(await vis(p,'#lockSec'))&&await p.evaluate(()=>!!document.querySelector('#segBody input')),'テスト版はすべて使える');
await p.click('#v-setup [data-open-settings]'); ok(!(await vis(p,'#devCard')),'開発者用は隠れている');
ok((await p.textContent('#proCardTxt')).includes('テスト版'),'Proカード：テスト版');
ok(!(await vis(p,'#speedPills')),'倍速はふつうの人には見えない');
for(let i=0;i<7;i++)await p.click('#verTxt'); ok(await vis(p,'#devCard'),'7回タップで開発者用');
ok(await vis(p,'#speedPills'),'倍速は開発者用の中');
await p.click('#devFreeSw'); ok(await p.evaluate(()=>document.getElementById('gh').readOnly),'無料版で見る');
ok((await p.textContent('#proCardTxt')).includes('800円'),'Proカード：値段');
await p.click('#devFreeSw'); ok(await p.evaluate(()=>!document.getElementById('gh').readOnly),'戻す');
ok(!p.errs.length,'エラー '+p.errs); await p.close();

// 2b. 前に60倍速で保存していても、開発者でなければ実際の速さ
p=await page(()=>{localStorage.setItem('paceProtoV1',JSON.stringify({S:{speed:60}}));});
ok((await st(p)).speed===1||await p.evaluate(()=>{document.getElementById('toReady').click(); document.getElementById('startBtn').click(); return JSON.parse(localStorage.getItem('paceProtoV1')).R.speed===1;}),'ふつうの人は実際の速さ');
await p.evaluate(()=>{document.getElementById('toReady').click(); document.getElementById('startBtn').click();});
ok(await p.evaluate(()=>JSON.parse(localStorage.getItem('paceProtoV1')).R.speed===1),'レースも実際の速さ');
ok(!p.errs.length,'エラー '+p.errs); await p.close();
p=await page(()=>{localStorage.setItem('koePro',JSON.stringify({dev:true})); localStorage.setItem('paceProtoV1',JSON.stringify({S:{speed:60}}));});
await p.evaluate(()=>{document.getElementById('toReady').click(); document.getElementById('startBtn').click();});
ok(await p.evaluate(()=>JSON.parse(localStorage.getItem('paceProtoV1')).R.speed===60),'開発者は倍速を使える');
await p.close();

// 3. アプリの中：購入・通知の「着いた」
p=await page(()=>{window.__posts=[]; window.ReactNativeWebView={postMessage:m=>window.__posts.push(JSON.parse(m))}; localStorage.setItem('koePro',JSON.stringify({devFree:true}));});
ok(await p.evaluate(()=>__posts.some(m=>m.type==='pro')),'起動時に購入状態を問い合わせ');
ok(await p.evaluate(()=>__posts.some(m=>m.type==='tip'&&m.seen===false)),'電池のおすすめ：初回は未表示');
await p.evaluate(()=>koeTipShown()); ok(await p.evaluate(()=>localStorage.getItem('koeTip')==='1'),'電池のおすすめ：表示したことを保存（2回目からは出さない）');
await p.click('#distPills .pill:nth-child(4)'); await p.click('#buyBtn'); ok((await p.textContent('#proMsg')).includes('準備中'),'準備中の案内');
await p.evaluate(()=>koePro({ready:true,price:'¥800'})); ok((await p.textContent('#proPrice'))==='¥800','ストアの値段');
await p.click('#buyBtn'); ok(await p.evaluate(()=>__posts.some(m=>m.type==='buy')),'購入を依頼');
await p.evaluate(()=>koePro({active:true,msg:'bought'})); ok(await vis(p,'#proOwned')&&!(await vis(p,'#buyBtn')),'購入後はご利用中');
ok(await p.evaluate(()=>!document.getElementById('gh').readOnly),'購入後はPro（無料版で見るより優先）');
ok(await p.evaluate(()=>JSON.parse(localStorage.getItem('koePro')).bought===true),'購入を端末に保存（機内モード用）');
await p.click('#proLater');
await p.evaluate(()=>koePro({active:false,checked:true})); ok(await p.evaluate(()=>document.getElementById('gh').readOnly),'返金などで取り消し');
// 通知の「着いた」：無料はなし
await p.click('#toReady'); await p.click('#startBtn'); await p.waitForTimeout(300);
let sch=await p.evaluate(()=>__posts.filter(m=>m.type==='schedule'&&m.running).pop()); ok(sch&&sch.items.every(i=>i.point===-1),'無料は通知のボタンなし');
await p.evaluate(()=>koePro({active:true})); await p.waitForTimeout(100);
sch=await p.evaluate(()=>__posts.filter(m=>m.type==='schedule'&&m.running).pop()); ok(sch&&sch.items.every((i,k)=>i.point===k),'Proは通知のボタンあり');
ok(!p.errs.length,'エラー '+p.errs); await p.close();

// 4. 英語の無料版
p=await page(()=>{localStorage.setItem('koePro',JSON.stringify({devFree:true}));},{locale:'en-US',timezoneId:'America/New_York'});
await p.click('#distPills .pill:nth-child(4)');
const ja=await p.evaluate(()=>{const out=[]; const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT); let x; while((x=w.nextNode())){const el=x.parentElement; if(!el||el.closest('script,style,[hidden]'))continue; if(el.offsetParent===null&&getComputedStyle(el).position!=='fixed')continue; if(/[ぁ-んァ-ン一-龥]/.test(x.nodeValue))out.push(x.nodeValue.trim());} return out;});
ok(!ja.length,'英語に日本語が残っていない '+ja); ok((await p.textContent('#proPrice'))==='$4.99','$4.99');
ok(!p.errs.length,'エラー '+p.errs); await p.close();
console.log(`Pro・無料版：チェック ${n}件、失敗 ${fails}件`); await b.close(); process.exit(fails?1:0);})();
