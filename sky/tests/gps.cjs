// From sky/: python3 -m http.server 8188 --bind 127.0.0.1
// Run in another terminal with Playwright installed: node tests/gps.cjs
const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--disable-webgl']});
try{
const ctx=await b.newContext({viewport:{width:390,height:844}});
const p=await ctx.newPage(),errors=[];
p.on('pageerror',e=>errors.push(e.message));
const url=process.env.SKY_TEST_URL||'http://127.0.0.1:8188/';
await ctx.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
await p.addInitScript(()=>{
  window.locks=[];window.hiddenTest=false;
  Object.defineProperty(document,'hidden',{get:()=>hiddenTest});
  Object.defineProperty(navigator,'wakeLock',{value:{request:async()=>{
    const lock=new EventTarget();
    lock.released=false;
    lock.release=async()=>{lock.released=true;lock.dispatchEvent(new Event('release'))};
    locks.push(lock);
    return lock;
  }}});
  window.watches=[];window.probes=[];window.shift=0;
  const now=Date.now; Date.now=()=>now()+shift;
  Object.defineProperty(navigator,'geolocation',{value:{
    watchPosition(ok,fail,options){watches.push({ok,fail,options});return watches.length},
    clearWatch(id){watches[id-1].off=true},
    getCurrentPosition(ok,fail){probes.push({ok,fail})}
  }});
  window.point=(age=0,accuracy=15)=>({timestamp:Date.now()-age,coords:{latitude:35+shift/1000*220/111200,longitude:135,accuracy,altitude:9000,speed:220,heading:0}});
});
await p.goto(url);
await p.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
const read=()=>p.locator('#status').innerText(), act=f=>p.evaluate(f),tick=async n=>{await p.evaluate(n=>shift+=n,n);await p.waitForTimeout(1150)};
await act(()=>document.querySelector('#gps').click());
assert.equal(await act(()=>watches.length),1);
await act(()=>watches[0].ok(point(90000000)));
assert.doesNotMatch(await read(),/GPS 定位/);
await tick(22000);
assert.equal(await act(()=>probes.length),1);
await act(()=>probes[0].ok(point()));
assert.match(await read(),/GPS 定位/);

assert.equal(await act(()=>locks.length),1);
await act(()=>document.querySelector('#keepAwake').click());
assert.ok(await act(()=>locks[0].released));
await act(()=>document.querySelector('#keepAwake').click());
assert.equal(await act(()=>locks.length),2);
await act(()=>{document.querySelector('#gpsModel').value='A320';document.querySelector('#gpsSeat').value='left';watches[0].fail({code:3});locks.at(-1).release()});
await tick(11000);
assert.equal(await act(()=>locks.length),3);
assert.equal(await act(()=>watches.length),1);
assert.equal(await act(()=>probes.length),2);
await act(()=>{watches[0].fail({code:2});probes.at(-1).fail({code:2})});
await tick(31000);
assert.equal(await act(()=>watches.length),1);
await act(()=>{shift+=4000;watches[0].ok(point())});
assert.match(await read(),/估算/);
await act(()=>{shift+=5000;watches[0].ok(point())});
assert.match(await read(),/GPS 定位/);
await act(()=>{hiddenTest=true;document.dispatchEvent(new Event('visibilitychange'));locks.at(-1).release()});
await tick(60000);
assert.equal(await act(()=>locks.length),3);
await act(()=>{hiddenTest=false;document.dispatchEvent(new Event('visibilitychange'))});
assert.equal(await act(()=>watches.length),1);
assert.equal(await act(()=>locks.length),4);
await act(()=>{document.querySelector('#gps').click();watches[0].fail({code:1});probes.at(-1).fail({code:1})});
assert.equal(await act(()=>watches.filter(w=>!w.off).length),1);
await act(()=>watches.at(-1).fail({code:1}));
await tick(200000);
assert.match(await read(),/被拒绝/);
assert.equal(await act(()=>watches.filter(w=>!w.off).length),0);
await act(()=>document.querySelector('#gps').click());
await act(()=>{watches.at(-1).ok(point());shift+=4500;watches.at(-1).ok(point())});
assert.match(await read(),/GPS 定位/);
console.log('watch + wake tests passed',errors);
await act(()=>{document.getElementById('cfg').click();document.getElementById('gpsDetails').open=true;});
await act(()=>{shift+=10000;let pos=point(0,3000);pos.coords.longitude+=0.025;watches.at(-1).ok(pos)});
assert.match(await read(),/弱信号辅助/);
await act(()=>{shift+=2000;let pos=point(0,3000);pos.coords.latitude+=8;watches.at(-1).ok(pos)});
await act(()=>{shift+=1000;let pos=point();pos.coords.latitude+=8;watches.at(-1).ok(pos)});
assert.match(await read(),/估算/);
await act(()=>{shift+=2000;watches.at(-1).ok(point())});
assert.match(await read(),/GPS 定位/);
await act(()=>{shift+=12000; const pos=point(9000);pos.coords.latitude-=9*220/111200;watches.at(-1).ok(pos)});
assert.match(await read(),/估算/);
await act(()=>{shift+=5000;watches.at(-1).ok(point());window.dispatchEvent(new Event('pagehide'))});
assert.match(await read(),/GPS 定位/);
await p.waitForTimeout(1200);
const details=await p.locator('#gpsDetails').innerText();

assert.match(details,/实测位置/);
assert.ok(await act(()=>document.querySelector('#gpsDetails').scrollWidth<=document.querySelector('#gpsDetails').clientWidth));
const diag=await act(()=>JSON.parse(localStorage['sky.gpsLog63']));
assert.ok(diag.fused===1&&diag.filtered>=3&&diag.weak===2);
assert.ok(diag.events.some(e=>e[1]==='异常跳点'));
assert.ok(diag.events.some(e=>e[1]==='粗定位偏差过大'));
assert.ok(!await act(()=>JSON.parse(localStorage['sky.track']).some(row=>row[2]!==135)));
const download=p.waitForEvent('download',{timeout:6000});
await act(()=>document.getElementById('gpsExport').click());
const csv=require('node:fs').readFileSync(await (await download).path(),'utf8');
assert.match(csv,/弱信号辅助估算/);
assert.match(csv,/设备高度_m,垂直误差_m/);
assert.match(csv,/,9000,/);
assert.match(csv,/A320,left/);assert.match(csv,/页面恢复/);
assert.doesNotMatch(csv,/经度|纬度|latitude|longitude/);
console.log("diagnostics + CSV OK");

await ctx.setOffline(true);
await p.reload({waitUntil:'domcontentloaded'});
await p.waitForFunction(()=>watches.length===1,null,{timeout:5000});
console.log('offline reload',await act(()=>caches.keys()));
assert.equal(await act(()=>JSON.parse(localStorage['sky.gpsLog63']).fused),1);
p.once('dialog',dialog=>dialog.accept());
await act(()=>document.getElementById('gpsReset').click());
assert.ok(await act(()=>!localStorage['sky.gpsLog63']&&JSON.parse(localStorage['sky.track']).length>0));
// A sparse airborne fix is tentative, even with small reported accuracy.
await act(()=>{shift+=400000;watches[0].ok(point());shift+=4000;watches[0].ok(point());shift+=255000;watches[0].ok(point())});
assert.match(await read(),/估算/);
await act(()=>{shift+=1000;watches[0].ok(point())});
assert.match(await read(),/估算/);
await act(()=>{shift+=4000;watches[0].ok(point())});
assert.match(await read(),/GPS 定位/);
await act(()=>{shift+=1000;const pos=point();pos.coords.altitude=1000;watches[0].ok(pos)});
assert.ok(!(await p.locator('#n2').innerText()).includes('1,000'));
assert.match(await p.locator('#n2').innerText(),/待确认/);
await act(()=>{shift+=5000;watches[0].ok(point());shift+=11000;watches[0].ok(point())});
assert.match(await p.locator('#n2').innerText(),/9,000/);
await act(()=>{shift+=1000;const pos=point();pos.coords.altitudeAccuracy=800;watches[0].ok(pos)});
assert.match(await p.locator('#n2').innerText(),/待确认/);
assert.match(await read(),/GPS 定位/);
assert.deepEqual(errors,[]);
console.log('PASS');
}finally{await b.close()}
})()
