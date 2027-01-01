// Local, read-only comparison. Never use a reference file to steer the live map.
(()=>{
"use strict";
const el=id=>document.getElementById(id);
const state=el("refState"), body=el("refBody"), seek=el("refSeek");
const utc=t=>new Date(t).toISOString(), clock=t=>new Date(Math.round(t/1000)*1000).toTimeString().slice(0,8);
const series=[["device","设备","#8fd3ff"],["reference","航班","#ffb84d"],["cabin","客舱","#86d9a5"]];
let selected,events=[],rows=[],flight=null,pressure=null,generation=0;
const valid=v=>Number.isFinite(v);
const num=s=>s?.trim()?Number(s):NaN;
const round=x=>valid(x)?Math.round(x):"";
function median(values){
  const sorted=values.sort((a,b)=>a-b), mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
function parseFlight(text){
  if(/<!DOCTYPE/i.test(text))throw Error("请使用不含 DTD 的 KML。");
  const doc=new DOMParser().parseFromString(text,"application/xml");
  const out=[];
  for(const mark of doc.getElementsByTagNameNS("*","Placemark")){
    const point=mark.getElementsByTagNameNS("*","Point")[0];
    const stamp=mark.getElementsByTagNameNS("*","when")[0]?.textContent?.trim();
    if(!point||!stamp||!/(Z|[+-]\d\d:\d\d)$/i.test(stamp))continue;
    const pos=point.getElementsByTagNameNS("*","coordinates")[0]?.textContent?.trim();
    if(!pos)continue;
    const [lon,lat,h]=pos.split(",").map(num),t=Date.parse(stamp);
    if(valid(t)&&Math.abs(lon)<=180&&Math.abs(lat)<=90)
      out.push({t,lon,lat,h:valid(h)?h:null});
  }
  if(out.length<2)throw Error("找不到带时间戳的航班位置，请选择 Flightradar24 的 KML。");
  return out.sort((a,b)=>a.t-b.t);
}
function parsePressure(text){
  const lines=text.trim().split(/\r?\n/), header=lines.shift().split(",").map(s=>s.replace(/["\s]/g,"").toLowerCase());
  const ti=header.indexOf("time"),pi=header.findIndex(s=>s==="pressure"||s==="pressure_hpa");
  if(ti<0||pi<0)throw Error("气压 CSV 需要 time 和 pressure 两列。");
  const out=[];
  let second=-1;
  for(const row of lines){
    const cells=row.replace(/"/g,"").split(","), raw=cells[ti]?.trim(),p=num(cells[pi]);
    if(!raw||p<250||p>1100||!valid(p))continue;
    const epoch=Number(raw);
    const t=valid(epoch)?Math.round(epoch>=1e17?epoch/1e6:epoch>=1e14?epoch/1000:epoch>=1e11?epoch:epoch*1000):
      (/(Z|[+-]\d\d:\d\d)$/i.test(raw)?Date.parse(raw):NaN);
    if(!(t>=946684800000&&t<4102444800000)||Math.floor(t/1000)===second)continue;
    second=Math.floor(t/1000);
    out.push({t,p});
  }
  if(out.length<2)throw Error("没有有效的绝对时间和 hPa 气压样本，请检查文件及单位。");
  return out.sort((a,b)=>a.t-b.t);
}
// Interpolate only inside a short, bracketed interval. Never bridge a long outage.
function match(data,t,limit){
  if(!data)return null;
  let l=0,r=data.length;
  while(l<r){const mid=(l+r)>>1;if(data[mid].t<t)l=mid+1;else r=mid}
  const a=data[l-1],b=data[l];
  if(b?.t===t)return b;
  if(!a||!b||b.t-a.t>limit)return null;
  const f=(t-a.t)/(b.t-a.t);
  if(valid(a.p))return {p:a.p+(b.p-a.p)*f};
  return {lat:a.lat+(b.lat-a.lat)*f,lon:a.lon+((b.lon-a.lon+540)%360-180)*f,
          h:valid(a.h)&&valid(b.h)?a.h+(b.h-a.h)*f:null};
}
function distance(a,b){
  const rad=Math.PI/180;
  const v=Math.sin((a.lat-b.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lon-b.lon)*rad/2)**2;
  return 12742000*Math.asin(Math.sqrt(Math.min(1,v)));
}
const pressureHeight=p=>(1-(p/1013.25)**.190284)*145366.45*.3048;
function assemble(){
  const tr=selected.tr;
  const first=tr[0][0], last=tr[tr.length-1][0];
  const points=tr.map(([t,lat,lon,device])=>({t,lat,lon,device,source:"轨迹"}));
  // Rejected/held heights can help identify the cause of a gap. They have
  // no coordinates and never contribute to horizontal deviation statistics.
  for(const [stamp,label,,delay,,,device,vertical] of events){
    const t=stamp-(delay||0);
    if(t<first||t>last||!valid(device)||!(/断续定位|高度待确认|高度跳变|垂直误差过大/.test(label)))continue;
    points.push({t,device,vertical,source:"待核验"});
  }
  rows=points.sort((a,b)=>a.t-b.t).map(row=>{
    const f=match(flight,row.t,90000), p=match(pressure,row.t,15000)?.p;
    return {...row,reference:f?.h,p,
      cabin:valid(p)?pressureHeight(p):null,
      error:f&&valid(row.lat)?distance(row,f):null};
  });
}
function gapSummary(){
  const tr=selected.tr;
  let longest=0, start=0, run=0, best=0, period=0, prev=0;
  for(let i=1;i<tr.length;i++){
    const delta=(tr[i][0]-tr[i-1][0])/1000;
    if(delta>longest){longest=delta;start=tr[i-1][0]}
    run=delta>=60&&Math.abs(delta-prev)<=1?run+1:1;
    if(run>best){period=Math.round(delta);best=run}
    prev=delta;
  }
  const hidden=events.filter(([t,k])=>k==="页面隐藏"&&t>=tr[0][0]&&t<=tr.at(-1)[0]).length;
  const notes=[];
  if(longest>=60)notes.push("最长采样间隔 "+Math.round(longest)+" 秒，始于 "+clock(start)+"。");
  if(best>=3)notes.push("连续 "+best+" 次采样间隔约 "+period+" 秒。");
  if(hidden)notes.push("同期日志记录了 "+hidden+" 次页面隐藏。");
  if(notes.length)notes.push("采样间隔也受轨迹抽稀、滑行和页面暂停影响。");
  return notes.join("");
}
function draw(){
  const svg=el("refPlot"), first=rows[0].t, span=rows.at(-1).t-first||1;
  const x=t=>42+(t-first)*284/span;
  let max=1000;
  for(const row of rows)for(const [key] of series)if(valid(row[key]))max=Math.max(max,row[key]);
  max=Math.ceil(max/1000)*1000;
  const y=h=>151-134*Math.max(0,h)/max;
  // Draw reference series at their own sample times so track gaps stay visible.
  const values={device:rows.filter(r=>valid(r.device)),reference:[],cabin:[]};
  if(flight&&rows.some(r=>valid(r.reference))){
    values.reference=flight.filter(a=>a.t>=first&&a.t<=first+span&&valid(a.h)).map(a=>({t:a.t,reference:a.h}));
  }
  if(pressure&&rows.some(r=>valid(r.cabin))){
    let last=-Infinity;
    for(const {t,p} of pressure){
      if(t<first||t>first+span||t-last<4000)continue;
      last=t;values.cabin.push({t,cabin:pressureHeight(p)});
    }
  }
  for(const [key] of series){
    if(!values[key].length)values[key]=rows.filter(r=>valid(r[key]));
    for(const r of values[key])max=Math.max(max,Math.ceil(r[key]/1000)*1000);
  }
  const paths=[];
  for(const v of [0,max/2,max]){
    paths.push('<path d="M42 '+y(v)+'H326" stroke="#294453"/><text x="38" y="'+(y(v)+4)+'" text-anchor="end">'+v+'</text>');
  }
  const legend=el("refLegend");
  legend.replaceChildren();
  for(const [key,label,color] of series){
    const points=values[key],gap=key==="cabin"?15000:key==="reference"?90000:60000;
    if(!points.length)continue;
    const tag=document.createElement("span");
    tag.style.color=color;tag.textContent="● "+label+" (m)";legend.append(tag);
    let line="",dots="";
    for(let i=0;i<points.length;i++){
      const a=points[i], px=x(a.t).toFixed(2),py=y(a[key]).toFixed(2);
      const disconnected=!i||a.t-points[i-1].t>gap;
      line+=(disconnected?"M":"L")+px+" "+py;
      if(disconnected||!points[i+1]||points[i+1].t-a.t>gap)
        dots+="M"+px+" "+py+"h0.01";
    }
    paths.push('<path fill="none" stroke="'+color+'" stroke-width="1.8" d="'+line+'"/><path stroke="'+color+'" stroke-width="4" stroke-linecap="round" d="'+dots+'"/>');
  }
  paths.push('<text x="42" y="170">'+clock(first)+'</text><text x="326" y="170" text-anchor="end">'+clock(first+span)+'</text><path id="refCursor" d="M0 9V151" stroke="#fff" stroke-dasharray="3 3"/>');
  svg.setAttribute("viewBox","0 0 338 180");
  svg.innerHTML='<g fill="#b3c3c8" font-size="10">'+paths.join("")+'</g>';
  svg.hidden=!legend.children.length;
}
function display(){
  const row=rows[+seek.value];
  if(!row)return;
  const pos=42+284*(row.t-rows[0].t)/(rows.at(-1).t-rows[0].t||1);
  el("refCursor").setAttribute("transform","translate("+pos+" 0)");
  const m=h=>valid(h)?round(h)+" m":"—";
  const lines=[clock(row.t)+" · "+row.source,"设备 "+m(row.device)+"　航班 "+m(row.reference)];
  if(valid(row.error))lines.push("水平偏差 "+m(row.error));
  if(valid(row.reference)&&valid(row.device))lines.push("设备减航班 "+m(row.device-row.reference));
  if(valid(row.p))lines.push("客舱 "+row.p.toFixed(1)+" hPa · "+m(row.cabin));
  el("refPoint").textContent=lines.join("\n");
}
function refresh(){
  rows=[];body.hidden=true;el("refGaps").textContent=selected?.tr?.length?gapSummary():"";
  el("refClear").hidden=!flight&&!pressure;
  if(!selected?.tr?.length){state.textContent="请先选择航班，或用上方按钮导入 GPX。";return}
  if(!flight&&!pressure){state.textContent="请选择 KML 或气压 CSV，也可以同时使用两种数据。";return}
  assemble();
  const matched=rows.filter(r=>valid(r.error)), paired=rows.filter(r=>valid(r.cabin)&&valid(r.device));
  const pressureCount=rows.filter(r=>valid(r.cabin)).length;
  const status=[];
  if(flight)status.push(matched.length?"航班匹配 "+matched.length+" 点":"KML 无对应时间");
  if(pressure)status.push(pressureCount?"气压匹配 "+pressureCount+" 点":"CSV 无对应时间");
  state.textContent=status.join(" · ");
  if(!matched.length&&!pressureCount)return;
  body.hidden=false;
  const facts=el("refFacts");facts.replaceChildren();
  function fact(label,value){
    const box=document.createElement("div"),b=document.createElement("strong");
    b.textContent=value;box.append(label,b);facts.append(box);
  }
  let peak=matched.reduce((m,r)=>!m||r.error>m.error?r:m,null);
  if(peak){
    fact("最大水平偏差",round(peak.error)+" m");
    fact("对应时间",clock(peak.t));
  }
  if(paired.length){
    fact("高度可对比",paired.length+" 点");
    fact("设备与客舱高度差中位数",round(median(paired.map(r=>Math.abs(r.device-r.cabin))))+" m");
  }
  seek.max=rows.length-1;
  seek.value=Math.max(0,rows.indexOf(peak||paired[0]));
  draw();display();
  const notes=["数值在手机采样时刻对比。航班点间隔超过 90 秒、气压间隔超过 15 秒不插值。各来源高度基准可能不同。"];
  if(!rows.some(r=>valid(r.device)))notes.push("此轨迹没有设备高度。");
  if(rows.some(r=>r.source==="待核验"))notes.push("待核验高度来自同期本机日志，未写入轨迹。");
  if(peak&&peak.error>50000)notes.unshift("偏差超过 50 公里，请核对航班和日期。");
  el("refNote").textContent=notes.join(" ");
}
seek.oninput=display;
for(const id of ["refFlight","refPressure"]){
  el(id).onchange=async e=>{
    const file=e.target.files[0], token=generation;
    e.target.value="";
    if(!file)return;
    const isFlight=id==="refFlight";
    e.target.disabled=true;
    try{
      if(file.size>25e6)throw Error("文件超过 25 MB，请先缩小数据范围。");
      const text=await file.text();
      if(token!==generation)return;
      if(isFlight)flight=parseFlight(text);else pressure=parsePressure(text);
      refresh();
    }catch(err){
      if(token!==generation)return;
      if(isFlight)flight=null;else pressure=null;
      refresh();
      state.textContent=err.message;
    }finally{e.target.disabled=false}
  };
}
el("refClear").onclick=()=>{generation++;flight=pressure=null;refresh()};
el("refSave").onclick=()=>{
  if(!rows.length)return;
  const csv="\uFEFF时间_UTC,来源,设备高度_m,航班高度_m,水平偏差_m,客舱气压_hPa,客舱气压高度_m\r\n"+
    rows.map(r=>[utc(r.t),r.source,round(r.device),round(r.reference),round(r.error),r.p?.toFixed(2),round(r.cabin)].join(",")).join("\r\n");
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  link.download="sky-review-"+rows[0].t+".csv";
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60000);
};
window.skyReview={select(trip,log){
  if(selected&&selected.t!==trip?.t){generation++;flight=pressure=null}
  selected=trip;events=log;refresh();
}};
})();
