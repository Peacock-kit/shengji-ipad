'use strict';
// Output only. The microphone and its analyser live in a separate audio graph.
(() => {
  'use strict';
  let context = null, active = null, generation = 0;

  // Call from a button's click handler, before waiting for camera permission.
  async function arm() {
    let timer;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return false;
      if (!context || context.state === 'closed') context = new Audio();
      const current = context;
      if (current.state !== 'running') {
        // A denied autoplay request can leave resume() pending indefinitely.
        await Promise.race([
          current.resume(),
          new Promise(resolve => { timer = setTimeout(resolve, 800); })
        ]);
      }
      return current === context && current.state === 'running';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  function cancel() {
    ++generation;
    if (!active) return;
    const { tone, gain } = active;
    active = null;
    tone.onended = null;
    try { gain.disconnect(); } catch {}
    try { tone.disconnect(); } catch {}
    try { tone.stop(); } catch {}
  }

  async function play() {
    cancel();
    const ticket = generation;
    if (!await arm() || ticket !== generation) return false;
    try {
      const tone = context.createOscillator(), gain = context.createGain();
      active = { tone, gain };
      tone.type = 'sine';
      tone.connect(gain);
      gain.connect(context.destination);
      const start = context.currentTime + 0.012;
      // A short rising fourth, with separate soft attacks and releases.
      for (const [offset, hz, length] of [[0, 659.25, 0.165], [0.23, 880, 0.265]]) {
        const at = start + offset;
        tone.frequency.setValueAtTime(hz, at);
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.115, at + 0.012);
        gain.gain.linearRampToValueAtTime(0.080, at + length * 0.55);
        gain.gain.linearRampToValueAtTime(0, at + length);
      }
      tone.onended = () => {
        if (active?.tone !== tone) return;
        active = null;
        tone.disconnect();
        gain.disconnect();
      };
      tone.start(start);
      tone.stop(start + 0.51);
      return true;
    } catch {
      cancel();
      return false;
    }
  }

  function dispose() {
    cancel();
    const old = context;
    context = null;
    try { old?.close().catch(() => {}); } catch {}
  }

  window.faceAlarm = Object.freeze({ arm, play, cancel, dispose });
})();

// A relative movement scale. No inference of intent, emotion or veracity.
class ExpressionMeter {
 static features = [
  // feature, name, reference movement, movement family
  ['smile','嘴角變化',.59,'mouth'], ['press','嘴唇收緊',.32,'mouth'],
  ['purse','噘嘴',.48,'mouth'], ['jaw','張口幅度',.58,'mouth'],
  ['brow','揚眉',.53,'brow'], ['lower','皺眉',.42,'brow'],
  ['wide','眼睛睜大',.32,'lids'], ['squint','瞇眼',.45,'lids'],
  ['blink','眼瞼閉合',.98,'lids'], ['gaze','視線移動',.47,'gaze'], ['gazeY','上下視線',.42,'gaze']
 ];
 constructor(){
  this.ready=false;this.elapsed=0;this.samples=[];this.last=null;
  this.base={};this.progress=0;this.clearMotion()
 }
 clearMotion(){
  this.value=null;this.last=null;
  this.labels=[];this.closed=false;this.blinks=[];this.filtered={};
 }
 static usable(face){
  const b=face?.box;
  return !!b && b.w>.065 && b.h>.09 && b.x>.001 && b.x+b.w<.999 &&
    ExpressionMeter.features.every(([k])=>k==='gazeY'||Number.isFinite(face.scores[k]))
 }
 add(scores,t){
  const dt=this.last==null?0:t-this.last;
  this.last=t;
  if(dt>0&&dt<.5)this.elapsed+=dt;
  this.samples.push({...scores});this.progress=Math.min(1,this.elapsed/15);
  if(this.elapsed>=15)this.calibrate()
 }
 calibrate(){
  if(!this.samples.length)return;
  for(const [k,,span] of ExpressionMeter.features){
   const sorted=this.samples.map(x=>x[k]??0).sort((a,b)=>a-b);
   const midpoint=sorted[Math.floor(sorted.length/2)];
   const delta=sorted.map(x=>Math.abs(x-midpoint)).sort((a,b)=>a-b);
   const edge=Math.max(.006,Math.min(span*.22,delta[Math.floor(delta.length*.65)]*.6));
   const scale=Math.max(span,delta[Math.floor(delta.length*.87)]*1.65);
   this.base[k]={midpoint,edge,scale}
  }
  this.samples=[];this.ready=true;this.progress=1;this.clearMotion()
 }
 sample(scores,t,immediate=false){
  const dt=this.last==null?0:t-this.last;
  if(immediate||dt<0||dt>.5)this.clearMotion();
  const first=this.last===null;this.last=t;
  const groups=new Map();
  if(scores.blink>.58&&!this.closed){this.blinks.push(t);this.closed=true}
  if(scores.blink<.28)this.closed=false;
  this.blinks=this.blinks.filter(x=>x>=t-3);
  for(const [k,title,,group] of ExpressionMeter.features){
   if(k==='gazeY'&&!window.SteadyMatch?.active)continue;
   const ref=this.base[k],diff=(scores[k]??0)-ref.midpoint;
   let amount=Math.max(0,Math.abs(diff)-ref.edge)/ref.scale;
   // A normal blink should not set off the alarm or look like a gaze shift.
   if(k==='blink')amount*=.52;
   if((k==='gaze'||k==='gazeY'||k==='squint')&&scores.blink>.4)amount=0;
   const factor=first?1:1-Math.exp(-dt/.115);
   const val=this.filtered[k]=(this.filtered[k]??0)*(1-factor)+Math.min(1,amount)*factor;
   const name=diff<0&&k!=='gaze'&&k!=='jaw'&&k!=='smile'?
    (group==='lids'?'眼瞼變化':group==='mouth'?'嘴唇變化':'眉部變化'):title;
   if(!groups.has(group)||groups.get(group).val<val)groups.set(group,{name,val})
  }
  const blinkWeight=Math.min(.84,Math.max(0,this.blinks.length-1)*.24);
  if(blinkWeight>groups.get('lids').val)groups.set('lids',{name:'連續眨眼',val:blinkWeight});
  this.gazeScore=scores.gazeAvailable===false||scores.blink>.4?null:Math.round(100*groups.get('gaze').val);
  if(window.SteadyMatch?.active)groups.delete('gaze');
  const sorted=[...groups.values()].sort((a,b)=>b.val-a.val);
  const raw=Math.min(100,76*sorted[0].val+26*sorted[1].val+12*sorted[2].val);
  const factor=first?1:1-Math.exp(-dt/(raw > this.value ? .10 : .24));
  this.value=first?raw:this.value+(raw-this.value)*factor;
  this.labels=sorted.filter(a=>a.val>=.16).slice(0,3).map(a=>a.name);
  return Math.round(this.value)
 }
}
class AlertGate {
 constructor(){this.lastRing=-Infinity;this.armed=true;this.interrupt()}
 interrupt(){this.highSince=null;this.lowSince=null}
 update(score,wall){
  if(score===null){this.interrupt();return false}
  if(score<70){
   this.lowSince??=wall;
   if(wall-this.lowSince>=.6)this.armed=true
  }else this.lowSince=null;
  if(score<81){this.highSince=null;return false}
  this.highSince??=wall;
  if(!this.armed||wall-this.highSince<.48||wall-this.lastRing<5)return false;
  this.armed=false;this.lastRing=wall;return true
 }
}

// Local descriptive signal index. Values are bounded display scales, not probabilities.
class SpeechChange {
 constructor(){
  this.base=null;
  this.training=[];
  this.voiceSeconds=0;
  this.lastTime=null;
  this.segment=0;
  this.cut=-Infinity;
 }
 static clamp(x){return Math.min(100,Math.max(0,Math.round(x)))}
 static quantile(values,q=.5){
  if(!values.length)return 0;
  const a=[...values].sort((x,y)=>x-y),p=(a.length-1)*q,i=Math.floor(p);
  return a[i]+(a[Math.ceil(p)]-a[i])*(p-i)
 }
 static summary(values){
  const q=SpeechChange.quantile;
  const pitches=values.map(a=>12*Math.log2(a.hz/100));
  const levels=values.map(a=>a.db);
  return {pitch:q(pitches),span:q(pitches,.9)-q(pitches,.1),dynamic:q(levels,.9)-q(levels,.1)}
 }
 static voiced(a){
  return a && !a.ask && a.db>-66 && a.hz>=59 && a.hz<=510 && Number.isFinite(a.db)
 }
 // Collapse nearby voiced frames. Very short isolated tones do not end a pause.
 static gaps(points,until=null){
  const gaps=[];
  let start=null,last=null,prevEnd=null,count=0;
  const finish=()=>{
   if(count>=3&&last-start>=.055){
    if(prevEnd!==null&&start-prevEnd>=.4)gaps.push({end:start,duration:start-prevEnd});
    prevEnd=last
   }
  };
  for(const p of points){
   if(start===null||p.t-last>=.4){
    finish();start=p.t;count=0
   }
   last=p.t;count++
  }
  finish();
  if(until!==null&&prevEnd!==null&&until-prevEnd>=.4)gaps.push({end:until,duration:until-prevEnd});
  return gaps
 }
 static baseline(points){
  const q=SpeechChange.quantile,summary=SpeechChange.summary;
  if(points.length<6)return null;
  const groups=new Map();
  for(const a of points){
   const group=a.group||0;
   if(!groups.has(group))groups.set(group,[]);
   groups.get(group).push(a)
  }
  const windows=[],pauses=[];
  let span=0;
  for(const block of groups.values()){
   if(block.length<5)continue;
   const stop=block.at(-1).t;
   span+=stop-block[0].t;
   pauses.push(...SpeechChange.gaps(block).filter(p=>p.duration<=4).map(p=>p.duration));
   for(let a=block[0].t;a<=stop;a+=.65){
    if(stop-a<.7&&windows.length)break;
    const window=block.filter(x=>x.t>=a&&x.t<a+1.8);
    if(window.length>=6)windows.push(summary(window))
   }
  }
  const all=summary(points);
  if(!windows.length)windows.push(all);
  const profile=(key,floor)=>{
   const a=windows.map(w=>w[key]),mid=key==='pitch'?all.pitch:q(a);
   const typical=q(a.map(v=>Math.abs(v-mid)),.7);
   return {mid,margin:Math.max(floor,typical*.85),range:Math.max(floor*7,typical*2.8)}
  };
  return {pitch:profile('pitch',.72),span:profile('span',.66),dynamic:profile('dynamic',1.55),
    duration:Math.max(.4,Math.min(1.8,q(pauses))),eventsPer6:pauses.length*6/Math.max(6,span)}
 }
 breakAt(t){
  this.segment++;this.cut=t;this.lastTime=null
 }
 train(a){
  if(this.base||!SpeechChange.voiced(a))return;
  const dt=this.lastTime===null?0:a.t-this.lastTime;
  if(dt>0&&dt<.12)this.voiceSeconds+=dt;
  this.lastTime=a.t;
  this.training.push({t:a.t,hz:a.hz,db:a.db,group:this.segment});
  if(this.training.length>1300)this.training.shift()
 }
 finish(){
  if(this.base)return true;
  if(this.voiceSeconds<2)return false;
  this.base=SpeechChange.baseline(this.training);
  this.training=[];return !!this.base
 }
 static fileFrames(track,a,b){
  const start=Math.max(0,Math.ceil(a/track.step)),end=Math.min(track.frames.length-1,Math.floor(b/track.step));
  const list=[];
  for(let i=start;i<=end;i++){
   const f=track.frames[i];
   if(SpeechChange.voiced(f))list.push({t:i*track.step,hz:f.hz,db:f.db})
  }
  return list
 }
 fromFile(track,start){
  const from=Math.min(start,Math.max(0,track.duration-1));
  const frames=SpeechChange.fileFrames(track,from,from+15);
  this.base=frames.length*track.step>=.45?SpeechChange.baseline(frames):null;
  return !!this.base
 }
 read(t,frames,track=null){
  if(!this.base)return null;
  const start=Math.max(this.cut,t-8);
  let voice;
  if(track)voice=SpeechChange.fileFrames(track,start,t);
  else{
   voice=[];
   for(let i=frames.length-1;i>=0&&frames[i].t>=start;i--){
    const p=frames[i];
    if(p.ask)break;
    if(SpeechChange.voiced(p))voice.push(p)
   }
   voice.reverse()
  }
  // An extended silence is a lack of fresh data, not an extreme value.
  if(voice.length<5||t-voice.at(-1).t>4)return null;
  const gaps=SpeechChange.gaps(voice,t).filter(x=>x.end>=t-6&&x.duration<=4);
  const end=voice.at(-1).t;
  const recent=voice.filter(v=>v.t>=end-1.8);
  if(recent.length<5||end-recent[0].t<.10)return null;
  const z=SpeechChange.summary(recent),ref=this.base;
  const change=key=>{
   const r=ref[key];
   return Math.max(0,(Math.abs(z[key]-r.mid)-r.margin)/r.range)
  };
  // Contour and intensity are ranges, not absolute pitch or microphone volume.
  const tone=SpeechChange.clamp(100*(.55*Math.min(1.25,change('span'))+.45*Math.min(1.25,change('dynamic'))));
  const pitch=SpeechChange.clamp(100*change('pitch'));
  const longest=Math.max(0,...gaps.map(p=>p.duration));
  const pause=SpeechChange.clamp(100*Math.max(0,
    (longest-ref.duration)/Math.max(1.5,ref.duration*1.75),
    (gaps.length-Math.max(1,ref.eventsPer6))/3));
  return {tone,pitch,pause,longest,shift:z.pitch-ref.pitch.mid,count:gaps.length,span:z.span,dynamic:z.dynamic}
 }
}
function compositeScore(parts){
 if(parts.length!==4||!parts.every(n=>Number.isFinite(n)&&n>=0&&n<=100))return null;
 return Math.round(parts.reduce((a,b)=>a+b,0)/4)
}

'use strict';
const $=s=>document.getElementById(s), v=$('video'), clamp=(x,l,h)=>Math.min(h,Math.max(l,x)), fmt=(s,short=false)=>{
  const d=Math.floor(Math.max(0,s||0)*100+.0001), pair=x=>String(x).padStart(2,'0');
  return pair(Math.floor(d/6000))+':'+pair(Math.floor(d/100)%60)+(short?'':'.'+pair(d%100))
};
const text=(id,str)=>{const n=$(id);if(n.textContent!==String(str))n.textContent=str};
const show=(id,yes)=>$(id).hidden=!yes;
const color={mint:'#6be8b3',gold:'#ffbf47',lilac:'#bb9afa',pink:'#ff709a',sky:'#71def3',pale:'#c7badc'};
const median=a=>a.length?a.slice().sort((a,b)=>a-b)[a.length>>1]:0;
const later=(ms)=>new Promise(r=>setTimeout(r,ms));
function surface(id){
 const c=$(id),w=Math.round(c.clientWidth),h=Math.round(c.clientHeight),r=Math.min(devicePixelRatio||1,2);
 if(!w||!h)return null;
 if(c.width!==Math.round(w*r)||c.height!==Math.round(h*r)){c.width=Math.round(w*r);c.height=Math.round(h*r)}
 const g=c.getContext('2d');g.setTransform(r,0,0,r,0,0);g.clearRect(0,0,w,h);
 return {c,g,w,h}
}
let toastTimer;
function note(s,delay=3600){text('toast',s);show('toast',true);clearTimeout(toastTimer);toastTimer=setTimeout(()=>show('toast',false),delay)}
let tracker=null,modelError=false;
const local=typeof window.ipadTranscribe==='function';
if(!local){$('lang').value='off';$('lang').disabled=true;}
let mirror=true,outline=true,s,zoom=1;
const scales=[6,12,24,48], mode=()=>s.mode;
const live=()=>s.mode==='live',file=()=>s.mode==='file';
const now=()=>live()?(performance.now()-s.origin)/1000:file()?v.currentTime:0;
function data(){
 return {mode:'idle',origin:0,mic:false,events:[],thumbs:[],audio:[],speech:[],subs:[],words:[],wordCounts:[0,0],shiftCount:0,
 target:null,faces:[],face:null,faceTime:-1,lastFace:-2,lastAudio:-2,lastUI:-2,lastThumb:-1,
 flags:{},dur:0,voices:[],base:0,baseProgress:0,noise:-62,sounding:false,lastSound:-10,lastTone:-10,
 silence:false,delay:null,waiting:null,ask:false,segment:null,flash:-1,lastCap:'',captionEnd:0,capSerial:0,
 chunks:[],lastTask:false,queue:[],capturing:false,ab:new AbortController(),sums:{blink:0,pause:0},pt:0}
}
function reset(){
 window.SteadyMatch?.resetting(s);
 endPreview();quiet();faceAlarm.dispose();abandonSampler(s);
 if(s){
  s.ab.abort();window.ipadTranscribe?.release?.();if(s.still){s.still.width=0;s.still.height=0}s.stream?.getTracks().forEach(t=>t.stop());s.rec?.disconnect();if(s.rec?.port)s.rec.port.onmessage=null;else if(s.rec)s.rec.onaudioprocess=null;
  if(s.ctx&&s.ctx.state!=='closed')s.ctx.close().catch(()=>{});
  if(s.second){s.second.removeAttribute('src');s.second.load()}
  if(s.url)URL.revokeObjectURL(s.url);
 }
 v.onloadeddata=null;v.onerror=null;v.pause();v.srcObject=null;v.removeAttribute('src');v.load();v.muted=true;
 s=data();document.body.dataset.mode='idle';initMeter();show('toast',false);
 for(const id of ['transport','videoHUD','scrub','mark','ask','stopAll','switchCam','camOnly'])show(id,false);
 for(const id of ['standby','mesh','openFile','camOnly'])show(id,true);
 $('ask').classList.remove('active');text('askLabel','開始提問');$('start').disabled=false;text('startTitle','建立面部與語音基準');
 text('startText','請先取得對方同意，面向鏡頭自然說話 15 秒。');text('startLabel','開啟鏡頭及咪高峰');
 $('featureTags').replaceChildren();text('trackInfo','等待面部入鏡');text('mag','—');text('resolution','');text('activity','');
 text('caption','影像及聲音只會在這部 iPad 上處理');$('caption').style.borderColor='';$('caption').style.fontSize='';$('caption').title='';text('tip','');text('timecode','00:00.00');$('ask').setAttribute('aria-pressed','false');$('caption').className='captions';
 text('title','即時面部與語音分析');text('duration','');text('stateText','待機');text('sourceTitle','即時影像');text('micStatus','未連接');
 $('reset').disabled=true;$('mirror').disabled=true;$('lines').disabled=true;show('tip',false);
 for(const id of ['faceCanvas','overlay'])surface(id);
 stats(0);timeline(0)
}
function activate(type){
 s.mode=type;s.origin=performance.now();document.body.dataset.mode=type;initMeter();
 show('standby',false);show('videoHUD',true);show('mark',true);show('stopAll',true);
 show('ask',live()&&s.mic);show('openFile',file());show('switchCam',file());show('transport',file());show('scrub',file());
 text('stopText',live()?'停止分析':'關閉影片');text('stateText',live()?'即時分析':'影片檢視');
 text('sourceTitle',live()?'即時影像':'原片畫面');text('micStatus',live()?s.mic?'收音中':'未開咪':'讀取音軌');
 text('resolution',v.videoWidth+' × '+v.videoHeight);
 mirror=live();$('mirror').disabled=false;$('lines').disabled=false;syncMirror();$('reset').disabled=!live()||!s.mic;
 if(!tracker){modelError=false;text('trackInfo','載入本機模型…');loadFaceTracker().then(x=>{tracker=x;modelError=false}).catch(err=>{console.warn(err);modelError=true;if(mode()!=='idle')display(null,'未能追蹤','請重新開啟程式');if(mode()!=='idle')note('面部模型未能啟動，請用新版 iPadOS 同 Safari。',6500)})}
}
function syncMirror(){v.classList.toggle('flipped',mirror);$('mirror').setAttribute('aria-pressed',String(mirror))}
async function start(cameraOnly=false){
 reset();if(audible)faceAlarm.arm();const mine=s;
 $('start').disabled=true;show('camOnly',false);text('startTitle','等待授權');text('startText','請在瀏覽器允許使用鏡頭'+(cameraOnly?'。':'及咪高峰。'));text('startLabel','正在連接…');
 show('stopAll',true);text('stopText','取消');
 try{
  if(!navigator.mediaDevices?.getUserMedia)throw new Error('環境不支援');
  if(!cameraOnly){
   try{mine.ctx=new (window.AudioContext||window.webkitAudioContext)();mine.ctx.resume().catch(()=>{})}catch{}
  }
  const stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1280},height:{ideal:720},facingMode:'user'},audio:!cameraOnly&&!!mine.ctx&&{echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
  if(s!==mine){stream.getTracks().forEach(t=>t.stop());return}
  s.stream=stream;v.muted=true;v.playsInline=true;v.srcObject=stream;await v.play();
  if(s!==mine)return;
  if(stream.getAudioTracks().length){
   try{await setupMic(mine);mine.mic=true}catch{note('咪高峰未能啟動，目前只分析畫面。');stream.getAudioTracks().forEach(t=>t.stop())}
  }
  if(s!==mine)return;
  for(const t of stream.getTracks())t.onended=()=>{if(s===mine){reset();note('裝置連接已中斷，分析已停止。')}};
  if(document.hidden){reset();note('請在使用中的分頁開啟鏡頭。');return}
  activate('live');if(!s.mic)text('activity','只分析影像');
 }catch(e){
  if(s!==mine)return;
  reset();const why={NotAllowedError:'請喺 iPad 設定允許相機同咪高峰，再試一次。',NotFoundError:'找不到所需裝置，請檢查鏡頭和咪高峰。',NotReadableError:'裝置正忙，請先關閉其他使用鏡頭的程式。',OverconstrainedError:'裝置不支援此解像度。'};
  text('startTitle','未能開啟鏡頭');text('startText',why[e.name]||'請用 Safari 重新開啟聲跡，並檢查裝置權限。');text('startLabel','再試一次');show('camOnly',!cameraOnly)
 }
}
async function setupMic(q){
 const ctx=q.ctx;await ctx.resume();if(q!==s)return;
 const source=ctx.createMediaStreamSource(q.stream);q.source=source;
 const split=ctx.createChannelSplitter(2);source.connect(split);
 const stereo=q.stream.getAudioTracks()[0].getSettings?.()?.channelCount===2;
 const make=i=>{const a=ctx.createAnalyser();a.fftSize=ctx.sampleRate>48000?8192:ctx.sampleRate<22000?1024:4096;split.connect(a,i);return a};
 const l=make(0),r=stereo?make(1):l,L=new Float32Array(l.fftSize),R=stereo?new Float32Array(r.fftSize):L,read=makeLiveAudio(ctx.sampleRate);
 q.read=()=>{l.getFloatTimeDomainData(L);if(stereo)r.getFloatTimeDomainData(R);return read(L,R)};
 q.spec=document.createElement('canvas');q.spec.width=2100;q.spec.height=96;q.pen=q.spec.getContext('2d');q.cursor=0;
 if(!window.SteadyMatch?.active && local){
  const receive=data=>{if(q===s && live() && $('lang').value!=='off')collect(data)};
  try{
   if(!ctx.audioWorklet)throw Error();
   await ctx.audioWorklet.addModule('capture.js');if(q!==s)return;
   const rec=new AudioWorkletNode(ctx,'local-speech',{channelCount:1,channelCountMode:'explicit'});
   rec.port.onmessage=e=>receive(e.data);
   source.connect(rec);rec.connect(ctx.destination);q.rec=rec;
  }catch{
   if(q!==s)return;
   try{
    const rec=ctx.createScriptProcessor(2048,1,1),write=make16k(ctx.sampleRate,receive);
    rec.onaudioprocess=event=>{event.outputBuffer.getChannelData(0).fill(0);write(event.inputBuffer.getChannelData(0))};
    source.connect(rec);rec.connect(ctx.destination);q.rec=rec;
   }catch{note('字幕收音未能啟動，其他分析可照常使用。')}
  }
 }
}

// One continuous fractional box filter for 44.1/48 kHz and other native rates.
// Carry fractional samples and partially filled blocks across input callbacks.
function make16k(rate,emit){
  const step=rate/16000;
  let need=step,sum=0,out=new Float32Array(1600),index=0;
  return input=>{
    for(let i=0;i<input.length;i++){
      let left=1;
      while(left>1e-8){
        const portion=Math.min(need,left);
        sum+=input[i]*portion;
        left-=portion; need-=portion;
        if(need<1e-8){
          out[index++]=sum/step; sum=0; need=step;
          if(index===1600){emit(out);out=new Float32Array(1600);index=0}
        }
      }
    }
  }
}

function collect(block){
 const t=now();if(document.hidden){s.chunks=[];s.capturing=false;s.voicedBlocks=0;return}s.chunks.push(block);
 if(t-s.lastTone<.26){s.capturing=true;s.voicedBlocks=(s.voicedBlocks||0)+1}
 if(!s.capturing){if(s.chunks.length>4)s.chunks.shift();return}
 if(s.chunks.length>=65||s.chunks.length>=16&&t-s.lastTone>.49)flush(t)
}
function flush(t){
 const parts=s.chunks;s.chunks=[];s.capturing=false;const voiced=s.voicedBlocks||0;s.voicedBlocks=0;
 if(parts.length<5||voiced<3)return;
 const samples=new Float32Array(parts.length*1600);parts.forEach((a,i)=>samples.set(a,i*1600));
 if(s.queue.length>2)s.queue.shift();
 s.queue.push({samples,start:Math.max(0,t-samples.length/16000),ask:s.ask});pump()
}
async function pump(){
 const q=s;if(q.lastTask)return;q.lastTask=true;
 while(q===s&&q.queue.length){
  const {samples,start,ask}=q.queue.shift();
  await transcribe(q,samples,start,ask,q.capSerial)
 }
 q.lastTask=false
}
async function transcribe(q,samples,start,ask,id){
 const lang=$('lang').value;if(lang==='off'||!local)return;
 try{
  const rows=await window.ipadTranscribe(samples,lang,q.ab.signal);
if(q!==s||id!==q.capSerial)return;
  for(const row of rows){
   const txt=row.text.trim();if(!txt)continue;
   const end=start+clamp(row.end,.05,samples.length/16000),begin=Math.min(end-.05,start+row.start);
   const units=(txt.match(/[\u3400-\u9fff]|[a-zA-Z0-9’']+/g)||[]).length;
   if(!ask)countCues(txt,begin);
   s.subs.push({start:begin,end,text:txt,ask,rate:units/Math.max(end-begin,.5),english:!/[\u3400-\u9fff]/.test(txt)});
   if(live()){s.lastCap=txt;s.lastAsk=ask;s.captionEnd=now()+4.5}
  }
 }catch(e){if(q===s&&id===s.capSerial){$('lang').value='off';switchLanguage();note('離線字幕暫時無法使用，其他分析仍在運行。',5500)}}
}
function countCues(txt,at){
 // Only flag explicit lexical patterns; there is no intent classification.
 const flags=[/我講錯|我說錯|我係話|我係想講|換句話說|正確來說|更正一下|應該係|應該是|\b(?:i mean|let me correct|rather i meant|sorry i meant)\b/i,
 /^(?:[\s，。！？,.!?…]*)(([我佢他她你係是]|其實|因為|我覺得|我哋|如果|所以)[，、。…,.\s]+\2|([a-z]{1,12})[,\s.]+\3\b)/i];
 flags.forEach((pattern,i)=>{
  if(!pattern.test(txt))return;
  s.wordCounts[i]++;s.words.push({t:at,i});eventAt(at,i?'重複起句':'改口用語',color.pink,'lex'+i,.12)
 })
}
function switchLanguage(){
 s.ab.abort();window.ipadTranscribe?.release?.();s.ab=new AbortController();
 s.capSerial++;s.words=[];s.wordCounts=[0,0];s.events=s.events.filter(e=>!e.kind.startsWith('lex'));s.subs=[];s.lastCap='';s.captionEnd=0;s.queue=[];s.chunks=[];s.capturing=false;s.voicedBlocks=0;
 if(file()&&s.track)fileCaptions(s);else text('activity','')
}
async function fileCaptions(q){
 const id=++q.capSerial;if(!local||$('lang').value==='off'){text('activity','');return}
 const pcm=new Int16Array(await q.track.wav.arrayBuffer(),44);let at=0;
 while(at<pcm.length&&q===s&&id===q.capSerial){
  const offset=at/16000;
  const gap=q.track.pauses.find(p=>p.start>=offset+5&&p.start<offset+11);
  const end=Math.min(pcm.length,at+11*16000,gap?Math.round((gap.start+.18)*16000):Infinity);
  text('activity','辨識字幕 '+Math.floor(at/pcm.length*100)+'%');
  if(end-at>=5000&&q.track.speech.some(p=>p.start<end/16000&&p.end>offset)){
   const samples=Float32Array.from(pcm.subarray(at,end),x=>x/32768);
   await transcribe(q,samples,offset,false,id);
  }
  at=end
 }
 if(q===s&&id===q.capSerial)text('activity','本機字幕就緒')
}
function eventAt(t,label,col,kind=label,timeout=1.35){
 if(s.events.some(e=>e.kind===kind&&Math.abs(e.t-t)<timeout))return;
 s.events.push({t,label,col,kind});if(kind==='blink'||kind==='pause')s.sums[kind]++;
}
function sound(t){
 const a=s.read();a.t=t;a.ask=s.ask;a.x=s.cursor;
 s.pen.putImageData(new ImageData(a.column,1,96),s.cursor,0);delete a.column;s.cursor=(s.cursor+1)%s.spec.width;
 s.audio.push(a);
 if(!a.hz&&a.db<s.noise+13)s.noise=s.noise*.975+a.db*.025;
 const hasVoice=a.db>clamp(s.noise+9,-59,-32)&&a.hz>0;
 if(!hasVoice)a.hz=0;
 if(window.SteadyMatch?.active)window.SteadyMatch.listen(a,performance.now()/1000);
 if(!s.ask&&s.measureWall!=null&&t-s.lastFace<.35&&t>=s.acoustic.cut){
  s.acoustic.train(a)
 }
 if(hasVoice){
  s.lastTone=t;
  if(!s.ask){
   if(!s.base){
    s.baseProgress=Math.min(2,s.acoustic.voiceSeconds);
    if(s.baseProgress>=2)s.base=median(s.acoustic.training.map(x=>x.hz))
   }
   if(s.waiting!=null&&t-s.waiting>=.09){
    s.delay=t-s.waiting;s.waiting=null;eventAt(t,'回答',color.lilac)
   }
  }
 }
 const active=hasVoice||t-s.lastTone<.24&&a.db>clamp(s.noise+10,-55,-32);
 if(active){
  if(!s.segment){
   s.segment={start:t,end:t,ask:s.ask};s.speech.push(s.segment)
  }
  s.segment.end=t+.035;s.silence=false;s.lastSound=t;
 }else if(t-s.lastSound>.4&&s.segment){
  if(s.segment.end-s.segment.start>.17&&!s.ask){eventAt(s.lastSound,'停頓',color.gold,'pause',.44);s.silence=true}
  s.segment=null
 }
 s.sounding=t-s.lastSound<.24;
 if(!s.ask&&a.hz&&s.base){
  const shift=median(s.audio.slice(-7).filter(x=>x.hz).map(x=>x.hz))/s.base;
  if(shift>1.35||shift<.74){
   if(++s.shiftCount>=5){eventAt(t,shift>1?'音高上升':'音高下降',color.pink,'shift',2);s.shiftCount=0}
  }else s.shiftCount=0
 }else s.shiftCount=0;
 s.lastAudio=t;
}
function ask(){
 if(!live()||!s.mic)return;
 const t=now();flush(t);stopAlert();s.acoustic.breakAt(t+.08);s.meter.clearMotion();s.captionEnd=0;s.ask=!s.ask;s.segment=null;s.silence=false;s.lastTone=-10;s.lastSound=-10;
 if(s.ask){s.delay=null;s.waiting=null;eventAt(t,'提問',color.gold,'question',.2)}
 else{s.waiting=t;eventAt(t,'問完',color.gold,'endQuestion',.2)}
 text('askLabel',s.ask?'完成提問':'開始提問');$('ask').classList.toggle('active',s.ask);$('ask').setAttribute('aria-pressed',String(s.ask))
}
function mark(){if(live()||file()){eventAt(now(),'標記',color.pink,'manual',.1);note('已標記 '+fmt(now()),1200)}}
const dims=(w,h)=>{const z=Math.min(w/v.videoWidth,h/v.videoHeight),dw=v.videoWidth*z,dh=v.videoHeight*z;return {dw,dh,x:(w-dw)/2,y:(h-dh)/2}};
const center=b=>({x:b.x+b.w/2,y:b.y+b.h/2});
function captureFace(t){
 if(!tracker||modelError||v.readyState<2||v.seeking)return;
 const stamp=v.currentTime;
 if(stamp===s.faceTime||live()&&Math.abs(t-s.lastFace)<.057)return;
 s.faceTime=stamp;s.lastFace=t;
 const frame=s.still||(s.still=document.createElement('canvas'));
 const shrink=Math.min(1,1280/Math.max(v.videoWidth,v.videoHeight));
 const sw=Math.round(v.videoWidth*shrink),sh=Math.round(v.videoHeight*shrink);
 if(frame.width!==sw||frame.height!==sh){frame.width=sw;frame.height=sh}
 frame.getContext('2d',{alpha:false}).drawImage(v,0,0,sw,sh);
 try{s.faces=tracker.detect(frame)}catch(e){modelError=true;console.warn(e);s.faces=[];note('追蹤已暫停，請重新開啟程式。')}
 s.face=nearestFace(s.faces,s.target);
 observeFace(t,s.face);
 if(s.face)s.target=center(s.face.box);
 const labels=[];
 if(s.face){
  const scores=s.face.scores;
  for(const [key,label,on] of [['blink','眨眼',.53],['brow','揚眉',.47],['wide','睜大眼',.32],['smile','微笑',.53],['jaw','張口',.34]]){
   const active=scores[key]>(s.flags[key]?on*.7:on);
   if(active&&key!=='jaw'&&!s.flags[key]){
    eventAt(t,label,color.sky,key,key==='blink'?.22:1.5);
    if(key==='blink')s.flash=t
   }
   if(active||key==='blink'&&t-s.flash>=0&&t-s.flash<.28)labels.push(label);
   s.flags[key]=active
  }
 }else{s.flags={}}
 const stampText=labels.slice(0,2).join(' ');
 if(s.feature!==stampText){
  s.feature=stampText;$('featureTags').replaceChildren(...labels.slice(0,2).map(a=>{const b=document.createElement('span');b.className='event';b.textContent=a;return b}))
 }
}
function renderFace(){
 const main=surface('overlay'),detail=surface('faceCanvas');if(!main||!detail)return;
 const {dw,dh,x,y}=dims(main.w,main.h),face=s.face;
 show('mesh',!face);
 if(!face){
  text('mag','—');text('trackInfo',modelError?'未能啟動面部模型':!tracker?'載入本機模型…':'未偵測到面部');return
 }
 const g=main.g;
 for(const f of s.faces){
  const b=f.box,edge=mirror?1-b.x-b.w:b.x;
  const a=clamp(x+dw*(edge-b.w*.13),x+2,x+dw-4),c=clamp(y+dh*(b.y-b.h*.18),y+2,y+dh-4);
  const W=Math.min(x+dw-2,x+dw*(edge+b.w*1.13))-a,H=Math.min(y+dh-2,y+dh*(b.y+b.h*1.13))-c;
  g.lineWidth=1.3;g.strokeStyle=f===face?color.gold:'#ffffff85';g.setLineDash([5,4]);g.strokeRect(a,c,W,H);
  if(f===face){
   g.lineWidth=2;g.setLineDash([]);g.beginPath();
   for(const i of [0,1])for(const j of [0,1]){
    const X=a+W*i,Y=c+H*j;g.moveTo(X+(1-2*i)*13,Y);g.lineTo(X,Y);g.lineTo(X,Y+(1-2*j)*13)
   }g.stroke()
  }
 }
 const {w,h,g:ctx}=detail,b=face.box,mid=center(b),vw=v.videoWidth,vh=v.videoHeight;
 const z=Math.max(w/vw,h/vh,Math.min(w/(b.w*vw*1.34),h/(b.h*vh*1.26)));
 const ox=clamp(w/2-mid.x*vw*z,Math.min(0,w-vw*z),Math.max(0,w-vw*z)),oy=clamp(h*.53-mid.y*vh*z,Math.min(0,h-vh*z),Math.max(0,h-vh*z));
 ctx.save();if(mirror){ctx.translate(w,0);ctx.scale(-1,1)}
 ctx.drawImage(s.still,ox,oy,vw*z,vh*z);
 const pt=([a,c])=>[a*vw*z+ox,c*vh*z+oy];
 if(outline){
  ctx.lineJoin='round';ctx.lineCap='round';ctx.shadowColor='#12072890';ctx.shadowBlur=2;
  for(const [name,col,width,close] of [['leftEye','#ffe7a7',1.45,true],['rightEye','#ffe7a7',1.45,true],['leftBrow','#bd96ff',2.3,false],['rightBrow','#bd96ff',2.3,false],['lips','#ff568b',1.7,true]]){
   ctx.beginPath();face[name].forEach((p,i)=>i?ctx.lineTo(...pt(p)):ctx.moveTo(...pt(p)));
   if(close)ctx.closePath();ctx.strokeStyle=col;ctx.lineWidth=width;ctx.stroke()
  }
  for(const p of face.irises){ctx.fillStyle='#ffe9a8';ctx.beginPath();ctx.arc(...pt(p),2.1,0,Math.PI*2);ctx.fill()}
 }
 ctx.restore();text('mag',(z*vw/w).toFixed(1)+' 倍');text('trackInfo',s.faces.length>1?'已追蹤 1 / '+s.faces.length+'　點選切換':'面部追蹤中')
}
function takeThumb(src,t){
 const item=document.createElement('canvas');item.width=144;item.height=80;
 const g=item.getContext('2d');g.drawImage(src,0,0,144,80);s.thumbs.push({t,img:item,focal:live()&&s.face?center(s.face.box).x:.5})
}
async function thumbnails(q){
 const src=q.second=document.createElement('video');src.muted=true;src.preload='auto';src.src=q.url;src.playsInline=true;
 const wait=what=>new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),1800);src.addEventListener(what,()=>{clearTimeout(timer);resolve(true)},{once:true})});
 if(!await wait('loadeddata'))return;
 const step=q.thumbStep=Math.max(.5,q.dur/300);
 for(let t=0;t<q.dur&&s===q;t+=step){
  if(t>0){const done=wait('seeked');src.currentTime=t;if(!await done)break}
  if(q!==s||src.readyState<2)break;takeThumb(src,t);await later(8)
 }
 src.removeAttribute('src');src.load()
}
async function loadFile(blob){
 if(!blob)return;reset();if(audible)faceAlarm.arm();const q=s;const url=s.url=URL.createObjectURL(blob);v.muted=false;
 text('startTitle','讀取影片中…');$('start').disabled=true;show('stopAll',true);
 try{
  await new Promise((resolve,reject)=>{
   v.onloadeddata=()=>{v.onloadeddata=v.onerror=null;resolve()};v.onerror=()=>{v.onloadeddata=v.onerror=null;reject(Error())};v.src=url
  });
  if(q!==s)return;
  if(!Number.isFinite(v.duration)||!v.videoWidth)throw Error();
  activate('file');text('title',blob.name);q.dur=v.duration;$('scrub').max=q.dur;text('duration','/ '+fmt(q.dur));$('speed').value='1';v.playbackRate=1;
  sampleFile(q);thumbnails(q).catch(()=>{});text('activity','分析音軌…');
  if(q.dur>1800||blob.size>800*1024*1024){bindFileAudio(q);text('micStatus','僅畫面');text('activity','');note('大型影片只顯示影像，請先裁剪至 30 分鐘及 800 MB 以內。',6500);return}
  try{
   const track=await analyzeAudio(blob,p=>{if(q===s)text('activity','分析音軌 '+Math.round(p*100)+'%')});
   if(q!==s)return;
   q.track=track;q.mic=true;q.base=track.baseline;q.speech=track.speech;q.pauseTimes=track.pauses.map(a=>a.start);
   bindFileAudio(q);text('activity','');fileCaptions(q)
  }catch{if(q===s){bindFileAudio(q);text('micStatus','無可用音軌');text('activity','');note('未能讀取音軌，仍可檢視面部動作。')}}
 }catch{if(q===s){reset();note('未能開啟影片，請選擇 Safari 可播放的 MP4 或 MOV 檔案。')}}
}
function stats(t){
 const a=live()?s.audio.at(-1):s.track?.frames[Math.floor(t*50)];
 const active=live()?s.sounding:s.speech.some(x=>t>=x.start&&t<x.end);
 const current=live()?s.subs.at(-1):s.subs.find(x=>t>=x.start&&t<x.end);
 let hz=a?.hz||0;
 if(live()&&s.mic&&t-s.lastTone<.14)hz=median(s.audio.slice(-5).filter(x=>x.hz).map(x=>x.hz))||hz;
 const off=hz&&s.base&&!s.ask?(hz/s.base-1)*100:null;
 text('hz',hz?Math.round(hz):!s.mic?'等待收音':active?'發言中':s.ask?'提問中':s.silence?'停頓':'聆聽中');$('hz').classList.toggle('word',!hz);
 text('baseline',s.base?Math.round(s.base)+' Hz':s.mic&&live()?Math.min(99,Math.round(s.baseProgress*50))+'%':'—');
 const diff=Math.round(hz-s.base);text('delta',off===null?'':(diff>0?'+':'')+diff+' Hz');
 text('db',a?a.db.toFixed(1)+' dBFS':'— dBFS');
 for(const side of ['left','right'])$(side).style.clipPath='inset(0 '+(100-(a?clamp((a[side]+70)*1.52,0,100):0))+'% 0 0)';
 text('variation',off===null?'—':(off>0?'+':'')+Math.round(off)+'%');
 $('changeBar').style.clipPath='inset(0 '+(100-Math.min(100,Math.abs(off||0)*2))+'% 0 0)';
 text('pauses',s.mic?(live()?s.sums.pause:(s.pauseTimes||[]).filter(x=>x+.4<t).length):'—');
 text('blinks',tracker&&!modelError&&mode()!=='idle'?(live()?s.sums.blink:s.events.filter(e=>e.kind==='blink'&&e.t<=t).length):'—');
 text('rate',current&&(!live()||t<current.end+6)?current.rate.toFixed(1)+(current.english?' 詞/秒':' 字/秒'):'—');
 for(let i=0;i<2;i++)text(i?'repeat':'correct',s.mic&&$('lang').value!=='off'&&(file()||s.rec)?(live()?s.wordCounts[i]:s.words.filter(x=>x.i===i&&x.t<=t).length):'—');
 text('latency',s.delay!=null?s.delay.toFixed(2)+' 秒':s.waiting!=null?'等候中':'—');
 if(mode()==='idle')return;
 text('speaker',s.ask?'提問中':active?(live()?(document.body.dataset.game==='calibrating'?'校準中':'回答 · 發言中'):'發言中'):s.mic?'聆聽中':'影像分析');$('speaker').style.background=s.ask?color.gold:active?color.lilac:color.mint;
 if(window.SteadyMatch?.active)return;
 const caption=live()?(s.captionEnd>=t&&s.lastAsk===s.ask?s.lastCap:''):current?.text;
 let hint=!s.mic?'面部追蹤 · '+(s.feature||'等待動作'):s.ask?'提問後再按一次「完成提問」':live()&&!s.base?'請自然說幾句話，建立音高基準':s.waiting!=null?'等待回答…':$('lang').value==='off'?'自動字幕已關閉':live()&&!s.rec?'未能啟動字幕':live()?active?'本機辨識中…':'等待發言':v.paused?'按播放或空白鍵開始':'等待字幕';
 let shown=caption||hint;
 const units=str=>Array.from(str).reduce((len,c)=>len+(/[ -~]/.test(c)?.52:1),0);
 if(caption){
  const max=Math.max(18,Math.floor(($('caption').clientWidth-34)/14)*2-2);
  if(units(shown)>max){
   const parts=[];let line='';
   for(const token of shown.match(/[a-zA-Z0-9’']+ *|[^a-zA-Z0-9’']/gu)||[]){
    if(units(line+token)>max*.87&&line){parts.push(line);line=''}
    line+=token
   }
   if(line)parts.push(line);
   const pos=live()?clamp((t-s.captionEnd+4.5)/4.5,0,.999):clamp((t-current.start)/(current.end-current.start),0,.999);
   shown=parts[Math.floor(pos*parts.length)]
  }
 }
 text('caption',shown);$('caption').classList.toggle('hint',!caption);$('caption').style.borderColor=s.ask?color.gold:color.lilac;
 $('caption').style.fontSize=caption?Math.min(29,$('caption').clientHeight*(units(shown)>20?.38:.55),Math.max(11,($('caption').clientWidth-36)*(units(shown)>20?1.82:1)/Math.max(1,units(shown))))+'px':'';
 $('caption').title=caption||hint;
 if(live()&&s.mic)text('activity',s.ask?'提問中':s.base?'音高基準已建立':'音高校準 '+Math.round(s.baseProgress*50)+'%');
 if(file()){$('playIcon').setAttribute('href',v.paused?'#play':'#pause');$('scrub').value=t}
 text('timecode',fmt(t))
}
function timeline(t){
 text('clock',fmt(t));const view=surface('timeline');if(!view)return;
 const {g,w,h}=view,mobile=w<670,pad=mobile?67:Math.round(clamp(w*.087,94,155)),right=w-9,kw=right-pad;
 const unit=scales[zoom],start=file()?t-unit*.45:live()?t-unit*.95:0,end=start+unit,dx=kw/unit,X=a=>pad+(a-start)*dx;
 const y=f=>Math.round(h*f),size=clamp(h*.048,10,mobile?11:17);
 s.map={pad,dx,start,end,right};text('span',unit+' 秒');
 const box=(l,top,W,H,fill)=>{g.fillStyle=fill;g.fillRect(l,top,W,H)};
 const label=(a,l,top,c,sz=size,bold=500)=>{g.font=bold+' '+sz+'px "PingFang HK",system-ui,sans-serif';g.fillStyle=c;g.textBaseline='middle';g.fillText(a,l,top)};
 const labels=[['影像',color.mint,.109,.298],[file()?'停頓':'提問',color.gold,.313,.4],[file()?'語音':'回答',color.lilac,.419,.508],['波形',color.sky,.528,.685],[mobile?'頻譜':'頻譜與音高',color.pink,.704,.899],['面部動作',color.pale,.916,.98]];
 box(0,0,pad,h,'#130f21');box(pad,0,kw,y(.104),'#1d162f');
 labels.forEach(([a,c,u,b],i)=>{box(mobile?6:13,y(u),2,y(b-u),c);label(a,mobile?13:23,y((u+b)/2),c,mobile?10.6:size,600);box(pad,y(u),kw,y(b-u),i%2?'#130e21':'#0c0916')});
 g.save();g.beginPath();g.rect(pad,0,kw,h);g.clip();
 const dt=unit/(mobile?3:6);
 for(let i=Math.max(0,Math.floor(start/dt));i*dt<=end;i++){
  const a=i*dt,x=X(a);if(file()&&a>s.dur)break;
  box(x,y(.07),1,h,'#30243f');label(fmt(a,true),x+4,y(.024),'#c4b9db',size*.81,550);
  for(let k=1;k<5;k++)box(x+k*dx*dt/5,y(.073),1,y(.027),'#50445f')
 }
 const drawVideo=s.thumbs.filter(a=>a.t>start-(s.thumbStep||.45)-.2&&a.t<=end);
 drawVideo.forEach(a=>{
  const x=X(a.t),length=Math.min(s.thumbStep||.45,live()?t-a.t:s.dur-a.t);
  if(length<=0)return;
  const width=Math.max(1,length*dx),row=y(.19),full=Math.max(1.7*row,width);
  g.save();g.beginPath();g.rect(x,y(.108),width-.45,row);g.clip();
  if(mirror){g.translate(x+width,0);g.scale(-1,1)}
  const faceCenter=a.focal??.5;
  const shift=clamp(width/2-faceCenter*full,width-full,0);
  g.drawImage(a.img,(mirror?0:x)+shift,y(.108),full,row);g.restore()
 });
 const waveY=y(.607),waveH=y(.075);box(pad,waveY,kw,1,'#372945');
 const specY=y(.704),specH=y(.195);
 const drawWave=(a,L,width)=>{
  const amp=waveH*Math.min(1,Math.pow(a.peak,.56)*1.38);
  if(amp>.4)box(L,waveY-amp,width,amp*2,a.ask?'#edaf54':'#ad87fa')
 };
 if(live()&&s.mic){
  for(let i=0;i<s.audio.length;i++){
   const a=s.audio[i];if(a.t<start-.11)continue;
   const x=X(a.t),width=Math.max(1,dx*((s.audio[i+1]?.t??t)-a.t)+.65);
   drawWave(a,x,width);g.drawImage(s.spec,a.x,0,1,96,x,specY,width,specH)
  }
 }else if(s.track){
  const r=s.track,b=Math.max(0,start),e=Math.min(end,r.duration);
  if(e>b)g.drawImage(r.spectrum,b/r.duration*r.spectrum.width,0,(e-b)*r.spectrum.width/r.duration,96,X(b),specY,(e-b)*dx,specH);
  for(let i=Math.floor(b*50);i<Math.min(r.frames.length,e*50);i++)drawWave(r.frames[i],X(i/50),Math.max(dx/50,1));
 }
 function block(a,sub){
  if(a.end<start||a.start>end)return;
  const left=X(a.start),width=Math.max(2,(a.end-a.start)*dx),top=y(a.ask?.311:.418),height=y(.09),col=a.ask?color.gold:color.lilac;
  g.save();g.beginPath();g.roundRect(left,top,width,height,Math.min(3,width*.3));g.clip();
  box(left,top,width,height,sub?col:col+'80');box(left,top,Math.min(width,(t-a.start)*dx),height,t>a.start?col+'85':'transparent');
  if(width>29)label(sub?a.text:(a.end-a.start).toFixed(1)+' 秒',left+6,top+height/2,sub||t>=a.end?'#1b1027':'#faf6ff',size*.91,650);
  g.restore()
 }
 if(file()&&s.track)for(const a of s.track.pauses)block({...a,ask:true},false);
 for(const a of s.speech)block(a,false);
 for(const a of s.subs)block(a,true);
 let prev=pad-1,last=pad-1;const events=s.events.filter(e=>e.t>=start&&e.t<=end);
 if(file()&&s.pauseTimes)for(const p of s.pauseTimes)if(p>=start&&p<end)events.push({t:p,label:'停頓',col:color.gold,kind:'pause'});
 events.sort((a,b)=>a.t-b.t);s.visible=events;
 for(const e of events){
  const x=X(e.t),face=e.col===color.sky;
  if(face){
   box(x,y(.915),2,y(.067),color.sky);
   if(x>=last){label(e.label,x+5,y(.948),e.col,size*.83,600);last=x+e.label.length*size*.86+8}
  }
  box(x,y(.088),1,h*.81,e.col+'74');box(x,y(.061),2,y(.043),e.col);
  if(x>=prev){
   const len=e.label.length*size*.91+10;
   box(x,y(.043),len,y(.065),e.col);label(e.label,x+5,y(.075),'#120b20',size*.81,700);prev=x+len+4
  }
 }
 if(mode()!=='idle'){
  const x=X(t);g.shadowColor=color.mint;g.shadowBlur=6;box(x-1,6,2,h,color.mint);g.shadowBlur=0;g.beginPath();g.moveTo(x-7,1);g.lineTo(x+7,1);g.lineTo(x,11);g.closePath();g.fillStyle=color.mint;g.fill()
 }
 g.restore()
}
function tick(ts){
 requestAnimationFrame(tick);watchdog();
 if(mode()==='idle'||v.readyState<2)return;
 const t=now();
 if(live()){
  if(s.mic&&t-s.lastAudio>=.025)sound(t);
  if(t-s.lastThumb>=.43){
   if(!window.SteadyMatch?.active)takeThumb(v,t);s.lastThumb=t;
   for(const k of ['thumbs','audio','events','speech','subs','words'])s[k]=s[k].filter(x=>(x.t??x.end)>t-52)
  }
 }
 if(ts-s.pt>=(file()&&v.paused?100:33)){
  s.pt=ts;captureFace(t);renderFace();stats(t);if(!window.SteadyMatch?.active)timeline(t)
 }
}
const seek=t=>{if(!file())return;v.pause();v.currentTime=clamp(t,0,Math.max(0,s.dur-.001));s.flags={};s.flash=-1};
function play(){if(!file())return;if(v.paused){if(audible)faceAlarm.arm();if(v.ended||v.currentTime>=s.dur-.01)v.currentTime=0;v.play().catch(()=>note('播放中斷，請重新選擇影片。'))}else v.pause()}
$('start').onclick=()=>start();$('switchCam').onclick=()=>start();$('camOnly').onclick=()=>start(true);
$('stopAll').onclick=()=>{reset();note('已停止，暫存內容已清除。')};
$('openFile').onclick=()=>$('upload').click();$('upload').onchange=e=>{loadFile(e.target.files[0]);e.target.value=''};
$('lang').onchange=switchLanguage;
$('mirror').onclick=()=>{mirror=!mirror;syncMirror()};
$('lines').onclick=()=>{outline=!outline;$('lines').setAttribute('aria-pressed',String(outline))};
$('reset').onclick=()=>{if(live())recalibrate()};
$('overlay').onclick=e=>{
 const r=e.target.getBoundingClientRect(),{dw,dh,x,y}=dims(r.width,r.height);
 const a=(e.clientX-r.left-x)/dw,b=(e.clientY-r.top-y)/dh;
 s.target={x:mirror?1-a:a,y:b};s.faceTime=-1;s.flags={};
 if(s.faces.length>1&&!window.SteadyMatch?.active)recalibrate()
};
$('ask').onclick=ask;$('mark').onclick=mark;$('playBtn').onclick=play;
$('back').onclick=()=>seek(now()-1/30);$('forward').onclick=()=>seek(now()+1/30);
$('speed').onchange=e=>v.playbackRate=Number(e.target.value);$('scrub').oninput=e=>seek(+e.target.value);
function zoomTo(index){zoom=clamp(index,0,scales.length-1);$('narrower').disabled=!zoom;$('wider').disabled=zoom===scales.length-1;timeline(now())}
$('wider').onclick=()=>zoomTo(zoom+1);$('narrower').onclick=()=>zoomTo(zoom-1);
const axis=$('timeline');let drag=false;
function pointer(e){
 const x=e.clientX-axis.getBoundingClientRect().left,m=s.map;
 if(x<m.pad||mode()==='idle'){show('tip',false);return}
 const t=m.start+(x-m.pad)/m.dx;
 if(drag&&file())seek(t);
 const z=s.visible?.filter(a=>Math.abs(a.t-t)*m.dx<14).map(a=>a.label+(a.note?'　'+a.note:'')).join(' · ');
 const sub=s.subs.find(a=>t>=a.start&&t<a.end);
 text('tip',fmt(t)+(z?'　'+z:'')+(sub?'　'+sub.text:''));
 show('tip',t>=0&&t<=(live()?now():s.dur));$('tip').style.left=clamp(x+6,1,m.right-$('tip').offsetWidth-5)+'px'
}
axis.onpointermove=pointer;axis.onpointerdown=e=>{drag=true;axis.setPointerCapture(e.pointerId);pointer(e)};
axis.onpointerup=axis.onpointercancel=()=>{drag=false};axis.onpointerleave=()=>show('tip',false);
$('help').onclick=()=>$('guide').showModal();$('dismiss').onclick=()=>$('guide').close();
$('full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{note('瀏覽器未能切換全螢幕。')}};
document.addEventListener('visibilitychange',()=>{
 if(document.hidden&&live()){
  // Do not keep capturing a hidden tab. Release both input tracks together.
  reset();note('離開即時畫面，鏡頭及咪高峰已關閉。',4200)
 }
});
document.addEventListener('keydown',e=>{
 if($('offlineInfo').open||window.SteadyMatch?.active||$('gameConfirm').open||e.repeat||e.metaKey||e.ctrlKey||e.altKey||$('guide').open)return;
 if(['INPUT','SELECT'].includes(e.target.tagName)&&!['Space','KeyM'].includes(e.code))return;
 if(e.code==='Space'&&(file()||live())){e.preventDefault();if(live())ask();else play()}
 if(e.code==='KeyM')mark();
 if(file()&&['ArrowLeft','ArrowRight'].includes(e.code)){e.preventDefault();seek(now()+(e.code==='ArrowLeft'?-1:1)/30)}
});
window.addEventListener('resize',()=>{timeline(now());if(mode()!=='idle')renderFace()});
window.addEventListener('pagehide',reset);
// Visual state for webcam and imported video. Test readings never enter the analysis.
let audible=true,preview=null,shownReading=null,voiceTicket=0;
// The four readings and lamp always use the same rounded, visible values.
function renderParts(parts){
 if(!parts||parts[1]===null||preview){
  $('item1').parentElement.title='語氣起伏，根據音調跨度和音量強弱變化估算';
  $('item3').parentElement.title='最近六秒的停頓長度和次數，對照個人基準';
 }
 $('faceMeter').dataset.parts=String(!!parts);
 for(let i=0;i<6;i++){
  const value=parts?.[i],id='item'+i;
  text(id,Number.isFinite(value)?value+'%':'—');
  $(id).parentElement.style.setProperty('--portion',(value||0)+'%')
 }
}
function paintReading(n,status,detail,progress=0,parts=null,test=false){
 const bar=$('faceMeter'),lamp=n===null?'none':n>=81?'red':n>=31?'yellow':'green';
 const faceOnly=mode()!=='idle'&&!s.mic&&(!file()||s.audioDone);
 bar.dataset.lamp=lamp;bar.dataset.testing=String(test);
 text('percent',n===null?'—':n);
 text('scoreTitle',test?'試燈示範':window.SteadyMatch?.active?'測謊指數':faceOnly?'只計表情':'綜合變化');
 text('grade',status||(lamp==='red'?'大幅變化':lamp==='yellow'?(n>60?'明顯變化':'輕微變化'):'平穩'));
 text('drivers',detail);$('drivers').title=detail;
 $('fill').style.transform='scaleX('+(n===null?progress:n/100)+')';
 renderParts(parts)
}
function display(n,status,detail,progress=0,parts=null){
 shownReading=[n,status,detail,progress,parts];if(!preview)paintReading(...shownReading)
}
function quiet(){voiceTicket++;faceAlarm.cancel()}
function signalAlarm(){
 if(!audible||document.hidden)return;
 const id=++voiceTicket;
 faceAlarm.play().then(ok=>{if(!ok&&id===voiceTicket)note('音效未能播放，請按「試燈」重試。')})
}
function endPreview(){
 if(!preview)return;
 preview.forEach(clearTimeout);preview=null;quiet();
 text('alarmTest','試燈');$('alarmTest').setAttribute('aria-pressed','false');
 if(shownReading)paintReading(...shownReading)
}
function runPreview(){
 if(preview){endPreview();return}
 if(audible)faceAlarm.arm();
 preview=[];text('alarmTest','停止');$('alarmTest').setAttribute('aria-pressed','true');
 const preset={16:[15,20,21,8],56:[70,51,58,45],93:[94,90,96,92]};
 const step=n=>paintReading(compositeScore(preset[n]),'','示範數值，與鏡頭及收音無關',0,preset[n],true);
 step(16);preview.push(setTimeout(()=>step(56),1300),setTimeout(()=>{step(93);signalAlarm()},2600),setTimeout(endPreview,4450))
}
$('alarmTest').onclick=runPreview;
$('alarmToggle').onclick=()=>{
 audible=!audible;
 if(audible)faceAlarm.arm();else quiet();
 $('alarmToggle').setAttribute('aria-pressed',String(audible));
 $('audible').setAttribute('d',audible?'M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14':'M16 9l6 6m0-6-6 6');
 text('alarmStatus',audible?'警報聲開':'已靜音')
};
function abandonSampler(q){
 if(!q?.sampler)return;
 q.sampler.removeAttribute('src');q.sampler.load();q.sampler=null
}
function initMeter(){
 endPreview();quiet();abandonSampler(s);s.meter=new ExpressionMeter();s.gate=new AlertGate();
 s.acoustic=new SpeechChange();s.refStart=now();
 if(live())s.acoustic.breakAt(s.refStart);
 if(file()&&s.track)bindFileAudio(s);
 s.lastFound=null;s.lastBox=null;s.measureWall=null;s.fileSampling=false;s.sampleFailure=false;
 $('faceReset').disabled=mode()==='idle';
 if(mode()==='idle')display(null,'待機','四項各佔 25% · 面向鏡頭自然說話 15 秒',0,[null,null,null,null]);
 else if(live())display(null,'準備校準','面向鏡頭，自然說話 15 秒');
 else display(null,'準備校準','正在讀取影片中的面部…');
}
function recalibrate(){
 if(mode()==='idle')return;
 initMeter();s.faceTime=-1;
 if(file())sampleFile(s,now(),s.target);
 if(live()&&s.mic){s.voices=[];s.base=0;s.baseProgress=0}
 if(live())eventAt(now(),'重新校準',color.mint)
}
$('faceReset').onclick=recalibrate;
function nearestFace(faces,point){
 if(!point)return faces[0];
 let best=null,dist=Infinity;
 for(const face of faces){
  const p=center(face.box),d=Math.hypot(p.x-point.x,p.y-point.y);
  if(d<dist){best=face;dist=d}
 }
 return best
}
async function sampleFile(q,from=0,target=null){
 if(q!==s||!file()||q.fileSampling)return;
 const m=q.meter;q.fileSampling=true;
 const src=q.sampler=document.createElement('video');
 const valid=()=>q===s&&q.meter===m;
 function waitFor(name){
  return new Promise((resolve,reject)=>{
   const done=e=>{clearTimeout(timer);src.removeEventListener(name,done);src.removeEventListener('error',done);
    if(e?.type===name)resolve();else reject(Error('frame unavailable'))};
   const timer=setTimeout(done,4500);src.addEventListener(name,done);src.addEventListener('error',done)
  })
 }
 let problem='';
 try{
  src.muted=true;src.playsInline=true;src.preload='auto';
  const ready=waitFor('loadeddata');src.src=q.url;await ready;
  const detector=tracker||await loadFaceTracker();
  const start=Math.min(Math.max(0,q.dur-Math.min(1,q.dur)),from),length=Math.min(15,q.dur-start);
  const count=Math.min(38,Math.max(10,Math.ceil(length*3)));
  for(let i=0;i<count&&valid();i++){
   const seeked=waitFor('seeked');src.currentTime=start+length*(i+.5)/count;await seeked;
   if(!valid())return;
   const face=nearestFace(detector.detect(src),target);
   if(ExpressionMeter.usable(face)){m.samples.push({...face.scores});target=center(face.box)}
   m.progress=(i+1)/count;
   display(null,'影片校準中','已抽樣 '+(i+1)+' / '+count+' 格',m.progress);await later(12)
  }
  if(m.samples.length<5)problem='面部樣本不足，移至清晰畫面再按「重新校準」'
 }catch{problem='未能取樣，請移至清晰畫面再按「重新校準」'}
 finally{
  if(valid()){
   abandonSampler(q);q.fileSampling=false;
   if(problem){q.sampleFailure=true;display(null,'未能校準',problem)}
   else{m.calibrate();q.faceTime=-1;display(null,'校準完成','等待清晰面部')}
  }
 }
}
function lostFace(q,why='請正面望向鏡頭，確保面部清晰'){
 if(q.sampleFailure||q.fileSampling)return;
 q.meter.clearMotion();q.gate.interrupt();
 window.SteadyMatch?.lost();
 if(q.measureWall!==null){
  if(!preview)quiet();if(live())q.acoustic.breakAt(now())
 }
 q.measureWall=null;
 display(null,modelError?'追蹤暫停':q.meter.ready?'等待面部':'校準暫停',why,q.meter.ready?0:q.meter.progress)
}
function observeFace(t,face){
 if(s.fileSampling||s.sampleFailure)return;
 const wall=performance.now()/1000;
 if(window.SteadyMatch?.active&&s.faces.length>1){lostFace(s,'請保持一人入鏡');return}
 if(!ExpressionMeter.usable(face)){
  lostFace(s,file()?'畫面中未偵測到清晰面部':'請正面望向鏡頭，確保面部清晰');return
 }
 const b=face.box,prev=s.lastBox;
 if(live()&&prev){
  const p=center(b),r=center(prev);
  const jump=Math.hypot((p.x-r.x)/Math.max(prev.w,b.w),(p.y-r.y)/Math.max(prev.h,b.h))>.94;
  if((jump||wall-s.lastFound>3)&&!window.SteadyMatch?.locked){recalibrate();window.SteadyMatch?.restarted()}
 }
 const m=s.meter;
 s.measureWall=wall;s.lastFound=wall;s.lastBox=b;
 window.SteadyMatch?.frame(s.still,face,wall);
 if(s.ask){m.last=null;holdMeter('提問中',window.SteadyMatch?.active?'提問同倒數期間唔計分':'已暫停評分，問完後按「完成提問」');return}
 if(!m.ready){
  if(file())return;
  m.add(face.scores,t);
  if(!m.ready){
   const prompt=s.mic?(s.acoustic.voiceSeconds<2?'請自然說話，收集最少 2 秒清晰人聲':'正在比較語氣、音高與停頓'):'只用面部動作，請保持面部入鏡';
   display(null,'校準中 · '+Math.max(1,Math.ceil(15-m.elapsed))+' 秒',prompt,m.progress);return
  }
  if(!s.mic)eventAt(t,'表情基準',color.mint)
 }
 const value=m.sample(face.scores,t,file()&&v.paused);
 updateComposite(t,value,wall)
}
function bindFileAudio(q){
 if(q!==s||!file())return;
 q.audioDone=true;q.faceTime=-1;
 if(q.track){
  q.mic=q.acoustic.fromFile(q.track,q.refStart||0);
  q.base=q.mic?100*2**(q.acoustic.base.pitch.mid/12):q.track.baseline;
  text('micStatus',q.mic?'原片音軌':'基準語音不足')
 }
}
function holdMeter(status,reason,progress=0,parts=null){
 window.SteadyMatch?.missing();
 stopAlert();display(null,status,reason,progress,parts)
}
function updateComposite(t,expression,wall){
 const acoustic=s.acoustic;
 if(window.SteadyMatch?.block(t,wall))return;
 if(s.ask){
  holdMeter('提問中','已暫停評分，請在問完後按「完成提問」');return
 }
 if(file()&&!s.audioDone){holdMeter('讀取音軌','正在建立聲音基準…');return}
 const faceReason=s.meter.labels.length?s.meter.labels.join(' · '):'接近平時表情';
 let parts=null,value=expression,reason=faceReason;
 if(s.mic){
  if(!acoustic.base){
   if(!acoustic.finish()){
    holdMeter('等待收音','請再說幾句話，收集足夠聲音作比較',Math.min(1,acoustic.voiceSeconds/2));return
   }
   s.base=100*2**(acoustic.base.pitch.mid/12);
   s.baseProgress=2;
   eventAt(t,'綜合基準',color.mint)
  }
  const audio=acoustic.read(t,s.audio,file()?s.track:null);
  if(!audio){
   holdMeter('等待說話',file()?'此時段的語音不足':'請自然說話，收到語音後繼續計分',0,[expression,null,null,null]);return
  }
  parts=[expression,audio.tone,audio.pitch,audio.pause];
  if(window.SteadyMatch?.active){
   parts.push(s.meter.gazeScore,window.SteadyMatch.breath());value=SteadyRound.live(parts);
   window.SteadyMatch.measure(wall,parts,!!SpeechChange.voiced(s.audio.at(-1)));
  }else value=compositeScore(parts);
  const drivers=[
   '表情 · '+faceReason,
   '語氣起伏 · 音調跨度 '+audio.span.toFixed(1)+' 半音',
   '音高'+(audio.shift>=0?'上升 ':'下降 ')+Math.abs(audio.shift).toFixed(1)+' 半音',
   '停頓 '+audio.count+' 次 · 最長 '+audio.longest.toFixed(1)+' 秒'
  ];
  if(window.SteadyMatch?.active)drivers.push('眼神 · 視線方向變化','呼吸參考 · 胸口起伏變化');
  const max=Math.max(...parts);
  reason=max<20?(window.SteadyMatch?.active?'接近平時反應':'四項接近平常水平'):drivers[parts.indexOf(max)];
  $('item1').parentElement.title='近段音調跨度 '+audio.span.toFixed(1)+' 半音，音量跨度 '+audio.dynamic.toFixed(1)+' dB';
  $('item3').parentElement.title='近 6 秒停頓 '+audio.count+' 次，最長 '+audio.longest.toFixed(1)+' 秒'
 }else if(file())reason='缺乏可用語音 · '+faceReason;
 display(value,'',reason,0,parts);
 if(document.hidden||preview||file()&&(v.paused||v.seeking||v.ended)){
  s.gate.interrupt();return
 }
 if(s.gate.update(value,wall)){
  window.SteadyMatch?.alarm();
  eventAt(t,(parts?'綜合':'表情')+'紅燈 '+value+'%',color.pink,'signalAlert',.5);
  if(parts){
   const hit=s.events.at(-1);
   if(hit?.kind==='signalAlert'&&hit.t===t)hit.note='表情 '+parts[0]+'% · 語氣 '+parts[1]+'% · 音高 '+parts[2]+'% · 停頓 '+parts[3]+'%'
  }
  signalAlarm()
 }
}
function watchdog(){
 if(!live()||s.measureWall===null)return;
 if(performance.now()/1000-s.measureWall>.85)lostFace(s,'畫面中斷，等待鏡頭恢復')
}
function stopAlert(){
 if(!s?.gate)return;
 s.gate.interrupt();if(!preview)quiet()
}
v.addEventListener('pause',stopAlert);
v.addEventListener('seeking',()=>{if(file()){s.meter.clearMotion();stopAlert()}});
document.addEventListener('visibilitychange',()=>{if(document.hidden){endPreview();stopAlert()}});

reset();zoomTo(1);requestAnimationFrame(tick);

;
// One free-speaking round. The clock is monotonic wall time in seconds.
// Only the current observation and duration-weighted totals are retained.
(() => {
  'use strict'
  const SECOND=1_000_000, END=60*SECOND, HOLD=.4*SECOND
  const ticks=seconds=>Math.round(seconds*SECOND)
  const tenth=n=>Math.round(n*10)/10
  const component=n=>Number.isFinite(n)&&n>=0&&n<=100
  const supported=parts=>Array.isArray(parts)&&parts.length>=4&&parts.length<=6
  // The four primary signals must be present together. Index 4 (gaze)
  // and index 5 (breathing) contribute only while available. Multiples of
  // 60 keep integer sensor scores exact across all three denominators.
  const SCALE=60
  function scaledMean(parts){
    if(!supported(parts))return null
    let sum=0,count=0
    for(let i=0;i<parts.length;i++){
      if(component(parts[i])){sum+=parts[i];count++}
      else if(i<4)return null
    }
    return sum*(SCALE/count)
  }
  const eligible=r=>r.done&&r.qualified&&!r.fouled&&component(r.score)&&Number.isFinite(r.red)
  const compare=(a,b)=>a.score-b.score||tenth(a.red)-tenth(b.red)

  class SteadyRound {
    constructor(limit=15){
      if(!Number.isFinite(limit)||limit<0||limit>60)throw new RangeError('Invalid red threshold')
      this.limit=limit
      this.start(null)
    }
    start(wallSec){
      this.origin=Number.isFinite(wallSec)?ticks(wallSec):null
      this.elapsed=this.until=this.valid=this.voiced=this.red=0
      this.total=[0,0,0,0]
      this.coverage=[0,0,0,0]
      this.integral=0
      this.perSecond=new Float64Array(60)
      this.duration=new Float64Array(60)
      this.sample=null
      this.closed=false
      return this
    }
    static live(parts){
      const mean=scaledMean(parts)
      return mean===null?null:Math.round(mean/SCALE)
    }
    // A snapshot can close part of the interval, but must never extend
    // the last observation. A stalled camera runs down the clock only.
    advance(wallSec){
      if(this.closed||this.origin===null||!Number.isFinite(wallSec)||this.elapsed>=END)return false
      const next=Math.min(END,ticks(wallSec)-this.origin)
      if(next<this.elapsed)return false
      const dt=Math.min(next,this.until)-this.elapsed
      if(this.sample&&dt>0){
        this.valid+=dt
        if(this.speaking)this.voiced+=dt
        if(this.high)this.red+=dt
        this.integral+=this.mean*dt
        // Split across actual second boundaries, including partial frames.
        for(let a=this.elapsed;a<this.elapsed+dt;){
          const index=Math.floor(a/SECOND), end=Math.min(this.elapsed+dt,(index+1)*SECOND)
          this.duration[index]+=end-a
          this.perSecond[index]+=this.mean*(end-a)
          a=end
        }
        for(let i=0;i<this.sample.length;i++){
          if(!component(this.sample[i]))continue
          this.coverage[i]+=dt
          this.total[i]+=this.sample[i]*dt
        }
      }
      this.elapsed=next
      return next<END
    }
    observe(wallSec,parts,voiced){
      if(!this.advance(wallSec))return
      this.sample=null
      if(!supported(parts))return
      while(this.total.length<parts.length){
        this.total.push(0)
        this.coverage.push(0)
      }
      const mean=scaledMean(parts)
      if(mean===null)return
      this.sample=parts.slice()
      this.mean=mean
      this.until=this.elapsed+HOLD
      this.speaking=voiced===true
      this.high=Math.round(mean/SCALE)>=81
    }
    series(){
      return Array.from(this.duration,(d,i)=>d?tenth(this.perSecond[i]/(SCALE*d)):null)
    }
    end(wallSec){
      this.advance(wallSec)
      this.closed=true
      this.sample=null
      return this.snapshot(wallSec)
    }
    snapshot(wallSec){
      this.advance(wallSec)
      const {elapsed,valid,voiced,red,total,coverage}=this
      const done=this.closed||elapsed===END
      // A composite observation already requires the face AND usable speech.
      // A short utterance can fall between camera frames, so do not gate on
      // the separately sampled voiced-duration counter.
      const qualified=done&&valid>0
      return {
        elapsed:elapsed/SECOND,remaining:done?0:(END-elapsed)/SECOND,
        valid:valid/SECOND,voiced:voiced/SECOND,red:red/SECOND,
        score:valid?tenth(this.integral/(SCALE*valid)):null,
        parts:total.map((n,i)=>coverage[i]?tenth(n/coverage[i]):null),
        coverage:coverage.map(t=>t/SECOND),
        done,qualified,fouled:qualified&&this.limit>0&&red>=ticks(this.limit)
      }
    }
    // Competition ranking uses the displayed precision. Example: 1, 1, 3.
    static rank(results){
      const ranked=results.map(r=>({...r,rank:null}))
      const group=r=>eligible(r)?0:r.fouled?1:2
      ranked.sort((a,b)=>group(a)-group(b)||(eligible(a)?compare(a,b):0))
      for(let i=0;i<ranked.length&&eligible(ranked[i]);i++){
        ranked[i].rank=i&&compare(ranked[i],ranked[i-1])===0?ranked[i-1].rank:i+1
      }
      return ranked
    }
  }
  if(typeof window!=='undefined')window.SteadyRound=SteadyRound
  if(typeof module!=='undefined'&&module.exports)module.exports=SteadyRound
})()

;
// Optional local measure of visible upper-chest motion. No physiological
// rate or inference about the speaker is made from a camera image.
(() => {
  'use strict'
  const W=88,H=32, WINDOW=14, MIN=10, STEP=.06
  const noBase='胸口起伏基準不足', unobstructed='請讓鏡頭影到膊頭同上胸'
  const clamp=x=>Math.max(0,Math.min(1,x))

  // Solve for subpixel vertical translation independently on the left and
  // right. Subtract the patch means to reject global brightness changes.
  // Regress out horizontal translation so lateral sway is not a breath.
  function motion(a,b,x0,x1){
    let xx=0,yy=0,xy=0,xt=0,yt=0,tt=0,sx=0,sy=0,st=0,n=0
    for(let y=1;y<H-1;y++){
      for(let i=y*W+x0;i<y*W+x1;i++){
        const dx=(a[i+1]-a[i-1]+b[i+1]-b[i-1])*.25
        const dy=(a[i+W]-a[i-W]+b[i+W]-b[i-W])*.25
        const dt=a[i]-b[i]
        sx+=dx;sy+=dy;st+=dt;n++
        xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;xt+=dx*dt;yt+=dy*dt;tt+=dt*dt
      }
    }
    xx-=sx*sx/n;yy-=sy*sy/n;xy-=sx*sy/n
    xt-=sx*st/n;yt-=sy*st/n;tt-=st*st/n
    const independent=yy-xy*xy/(xx+n*.10)
    if(independent<2.25*n)return null
    const v=(yt-xy*xt/(xx+n*.10))/independent
    const u=(xt-xy*v)/(xx+n*.10)
    if(Math.abs(u)>.95||Math.abs(v)>1.25||
       tt-u*xt-v*yt>Math.max(n*32,yy*.25))return null
    return v
  }

  // Fit the same oscillation to two independent measurements over actual
  // timestamps. Using velocity, rather than accumulating pixel differences,
  // avoids turning camera noise into long slow waves.
  function rhythm(rows){
    const n=rows.length,span=rows.at(-1).t-rows[0].t
    if(span<MIN||n<span*5)return null
    let l=0,r=0
    for(const a of rows){l+=a.left;r+=a.right}
    l/=n;r/=n
    let ll=0,rr=0,lr=0,centroid=0
    const t0=rows[0].t
    for(const a of rows){
      const x=a.left-l,y=a.right-r
      ll+=x*x;rr+=y*y;lr+=x*y;centroid+=a.head/n
    }
    if(ll<.000004*n||rr<.000004*n||lr<.48*Math.sqrt(ll*rr))return null
    let fit=0,frequency=0,amplitude=0,headAmp=0
    for(let k=15;k<=65;k++){
      const f=k*.01,omega=f*2*Math.PI
      if(f*span<2.15)continue
      let cc=0,ss=0,cs=0,lc=0,ls=0,rc=0,rs=0,hc=0,hs=0
      for(const a of rows){
        const phase=omega*(a.t-t0),c=Math.cos(phase),s=Math.sin(phase)
        cc+=c*c;ss+=s*s;cs+=c*s
        lc+=(a.left-l)*c;ls+=(a.left-l)*s;rc+=(a.right-r)*c;rs+=(a.right-r)*s
        hc+=(a.head-centroid)*c;hs+=(a.head-centroid)*s
      }
      const det=cc*ss-cs*cs
      if(det<1)continue
      const ax=(lc*ss-ls*cs)/det,ay=(ls*cc-lc*cs)/det
      const bx=(rc*ss-rs*cs)/det,by=(rs*cc-rc*cs)/det
      const strength=Math.min((ax*lc+ay*ls)/ll,(bx*rc+by*rs)/rr)
      if(strength<=fit)continue
      const a=Math.hypot(ax,ay),b=Math.hypot(bx,by)
      if(ax*bx+ay*by<.65*a*b||Math.min(a,b)<.30*Math.max(a,b))continue
      const height=(a+b)/(2*omega)
      // With a bobbing head or moving camera the entire frame can oscillate.
      headAmp=Math.hypot(hc*ss-hs*cs,hs*cc-hc*cs)/det
      fit=strength;frequency=f;amplitude=height
    }
    if(fit<=.32||amplitude<.0013||amplitude>.035||headAmp>Math.max(.003,.75*amplitude))return null
    // A good early signal cannot carry a frozen or obscured crop for the
    // rest of a window. Require motion on both sides even near the end.
    let fresh=0,leftNow=0,rightNow=0
    for(let i=n-1;i>=0&&rows[i].t>=rows[n-1].t-3;i--){
      const a=rows[i]
      leftNow+=a.left*a.left;rightNow+=a.right*a.right;fresh++
    }
    const floor=Math.max(.0000015,(amplitude*frequency*2*Math.PI)**2*.026)
    if(fresh<12||Math.min(leftNow,rightNow)<fresh*floor)return null
    return {frequency,amplitude}
  }

  class ChestMotion {
    constructor(){
      this.frozen=false;this.base=null
      this.interrupt()
    }
    interrupt(reason='等待胸口起伏'){
      this.roi=null;this.rows=[];this.last=null;this.head=null
      this.prev=null;this.spare=null;this.value=null;this.checkAt=0
      this.reason=this.frozen&&!this.base?noBase:reason
    }
    calibrate(){
      if(!this.frozen){
        this.base=this.rows.length?rhythm(this.rows):null
        this.frozen=true
        this.interrupt()
      }
      return !!this.base
    }
    read(){return this.value}
    update(canvas,face,t){
      if(this.frozen&&!this.base)return
      const box=face?.box,w=canvas?.width,h=canvas?.height
      if(!box||!Number.isFinite(t)||!(w>0&&h>0&&box.w*w>=60&&box.h*h>=75&&
          box.x>=0&&box.y>=0&&box.x+box.w<=1&&box.y+box.h<=1)){
        this.interrupt(unobstructed);return
      }
      if(this.last!==null){
        if(t<this.last||t-this.last>.32)this.interrupt()
        else if(t-this.last<STEP)return
      }
      const x=(box.x+box.w/2)*w,y=(box.y+box.h/2)*h,bw=box.w*w,bh=box.h*h
      const top=y+bh*.72
      if(top+.32*bh>h||x-.66*bw<0||x+.66*bw>w){this.interrupt(unobstructed);return}
      const zone=this.roi
      if(zone&&(w!==zone.w||h!==zone.h||Math.abs(x-zone.x)>.14*bw||
           Math.abs(y-zone.y)>.10*bh||Math.abs(bh-zone.bh)>.14*bh||
           Math.abs(y-this.head)>.053*bh)){
        this.interrupt('請保持上身穩定');return
      }
      // Fixed crop throughout a window: detected face jitter must not drag
      // the measurement region across otherwise stationary clothing.
      const crop=this.roi??={x,y,bh,w,h,top,left:x-.66*bw,width:1.32*bw,height:Math.min(.49*bh,h-top)}
      try{
        if(!this.ctx){
          const tile=document.createElement('canvas');tile.width=W;tile.height=H
          this.ctx=tile.getContext('2d',{alpha:false,willReadFrequently:true})
        }
        const ctx=this.ctx
        ctx.drawImage(canvas,crop.left,crop.top,crop.width,crop.height,0,0,W,H)
        const pixels=ctx.getImageData(0,0,W,H).data
        ctx.clearRect(0,0,W,H)
        const next=this.spare||new Float32Array(W*H)
        for(let i=0,j=0;i<next.length;i++,j+=4)next[i]=.25*pixels[j]+.625*pixels[j+1]+.125*pixels[j+2]
        if(this.prev){
          const left=motion(this.prev,next,3,41),right=motion(this.prev,next,47,85)
          if(left===null||right===null){this.interrupt('胸口起伏訊號較弱');return}
          const scale=crop.height/(H*crop.bh*(t-this.last))
          this.rows.push({t:(t+this.last)/2,left:left*scale,right:right*scale,
            head:((this.head+y)/2-crop.y)/crop.bh})
          while(this.rows[0].t<t-WINDOW)this.rows.shift()
          if(t>=this.checkAt){
            this.checkAt=t+.5
            const ready=this.rows.at(-1).t-this.rows[0].t>=MIN
            if(!ready)this.reason='收集胸口起伏中'
            else if(this.base){
              const signal=rhythm(this.rows)
              if(signal){
                const rateChange=clamp((Math.abs(signal.frequency-this.base.frequency)-.035)/.19)
                const sizeChange=clamp((Math.abs(Math.log2(signal.amplitude/this.base.amplitude))-.38)/1.7)
                this.value=Math.round(100*(.7*rateChange+.3*sizeChange))
                this.reason=''
              }else{this.value=null;this.reason='未見穩定起伏'}
            }
          }
        }
        this.spare=this.prev;this.prev=next;this.head=y;this.last=t
      }catch{this.interrupt('未能讀取胸口起伏')}
    }
  }
  if(typeof window!=='undefined')window.ChestMotion=ChestMotion
  if(typeof module!=='undefined'&&module.exports)module.exports=ChestMotion
})()

;
// One tab, one local leaderboard. No raw inputs or questions are kept in it.
window.SteadyMatch=(()=>{
 'use strict'
 const panel=$('matchPanel'), body=document.body, seconds=()=>performance.now()/1000
 const empty=[null,null,null,null,null,null], pad=n=>String(n).padStart(2,'0')
 const clock=n=>pad(Math.floor(Math.ceil(n)/60))+':'+pad(Math.ceil(n)%60)
 const sec=n=>n>0&&n<.1?Math.max(.001,Math.floor(n*1000)/1000).toString():(Math.floor(n*10+1e-7)/10).toFixed(1)
 const labels=['表情','語氣','音高','停頓','眼神','呼吸參考']
 const prompt='請主持人即場提問'
 let phase='off',list=[],last=null,name='',topic='',owner=null,round=null,motion=null
 let auto=null
 const delay=()=>Number($('matchAuto').value)
 const autoText=()=>delay()?'停低 '+delay()+' 秒自動計分':'講完可以即刻計分'
 let countAt=0,limit=15,rings=0,heartbeat=null,inspect=null
 const active=()=>phase!=='off'
 const busy=()=>['connecting','calibrating','question','countdown','running'].includes(phase)
 const nextNum=()=>pad(list.length+1)
 const defaultName=()=>'參賽者 '+nextNum()
 function title(){
  if(!active())return
  $('item0').parentElement.title='眼眉、眼瞼同嘴部動作，不包括視線'
  text('title','一分鐘測謊機')
  const stage={setup:'賽前設定',connecting:'連接中',calibrating:'個人校準',question:'主持人提問',countdown:'準備回答',running:'回答中',result:'本輪結果',final:'比賽結束'}[phase]
  text('stateText',stage);text('matchPhase',stage)
  text('sourceTitle',busy()?name:'一分鐘問答')
  text('matchPlayer',phase==='final'?list.length+' 人完賽':'第 '+pad(phase==='result'&&last?.qualified?list.length:list.length+1)+' 位')
  text('matchOrder',busy()||phase==='result'?name:phase==='final'?'已結算':nextNum()+' / 10')
  text('matchStep',phase==='setup'?'今輪設定':phase==='final'?'最終結果':stage)
 }
 function change(p){
  phase=p;panel.dataset.phase=p;body.dataset.game=p
  body.classList.toggle('inMatch',active())
  body.classList.toggle('inRound',busy())
  for(const [id,v] of Object.entries({matchForm:p==='setup',matchActions:p!=='setup',matchAbort:busy(),
   matchAnswer:p==='question',matchEnd:p==='running',matchNext:p==='result'&&list.length<10,matchDone:p==='result'&&list.length>0,
   matchAgain:p==='final',matchCount:p==='countdown',matchCard:!busy()}))show(id,v)
  if(p!=='running')auto=null
  show('autoSetting',p==='setup')
  show('matchAutoHint',false)
  $('matchEnd').disabled=true
  text('matchAbort',p==='running'?'放棄今輪':'取消今輪')
  $('matchRules').disabled=busy()
  $('matchExit').disabled=busy()
  $('alarmTest').disabled=busy()
  $('matchClear').disabled=busy()||!list.length
  $('matchExport').disabled=busy()||!list.length
  $('matchLimit').disabled=list.length>0
  if(p!=='setup')$('matchNote').classList.remove('warning')
  if(p!=='final'&&p!=='result')historyFor(null)
  if(active())title()
 }
 function showClock(remain=60,span=60){
  text('matchClock',clock(remain));text('timecode',clock(remain))
  $('matchRing').style.strokeDasharray=(60*clamp(remain/span,0,1))+' 60'
  $('matchMonitor').classList.toggle('urgent',phase==='running'&&remain<=10)
 }
 function showDuration(r){
  showClock(r?.elapsed||0)
  if(r)text('matchClock',sec(r.elapsed)+'s')
 }
 function totals(r){
  text('matchValid',sec(r?.valid||0)+' 秒')
  text('matchVoice',sec(r?.voiced||0)+' 秒')
  text('matchRed',sec(r?.red||0)+(limit&&!(r?.red>=limit)?' / '+limit:'')+' 秒')
  $('matchValid').classList.toggle('met',r?.valid>0)
  $('matchVoice').classList.toggle('met',r?.voiced>0)
  $('matchRed').classList.toggle('met',!!limit&&r?.red>=limit)
 }
 function msg(t){text('matchNote',t);$('matchNote').title=t}
 function card(k,main,sub,hint){
  text('matchKicker',k);text('matchHero',main);text('matchHeroSub',sub);text('matchHeroHelp',hint)
 }
 function confirm(title,detail,fn){
  text('gameConfirmTitle',title);text('gameConfirmMsg',detail)
  const d=$('gameConfirm');$('gameCancel').onclick=()=>d.close()
  $('gameOK').onclick=()=>{d.close();fn()};d.showModal()
 }
 function board(){
  const ranked=SteadyRound.rank(list)
  text('matchTotal',list.length+' / 10')
  text('matchRankTitle',phase==='final'?'最終排名':'排行榜')
  const block=document.createDocumentFragment()
  for(let i=0;i<10;i++){
   const r=ranked[i],line=document.createElement(r?'button':'div')
   line.className='slot '+(r?'record':'vacant')
   if(r&&r.rank===1)line.classList.add('best')
   if(r?.fouled)line.classList.add('out')
   if(r&&r.id===last?.id&&phase==='result')line.classList.add('selected')
   const values=r?[r.fouled?'出局':pad(r.rank),r.name,sec(r.red)+' 秒',r.score.toFixed(1)+'%']:[pad(i+1),'未上場','','—']
   for(const val of values){const cell=document.createElement('span');cell.textContent=val;line.append(cell)}
   if(r){
    if(r.elapsed<60){
     line.classList.add('early')
     line.children[1].textContent=r.name+' · '+sec(r.elapsed)+'s'
    }
    line.title='查看 '+r.name+' 嘅成績　·　回答 '+sec(r.elapsed)+' 秒'
    line.disabled=busy()
    line.onclick=()=>details(r)
   }
   block.append(line)
  }
  $('matchBoard').replaceChildren(block)
 }
 function trace(id,r){
  const root=$(id),series=r.series
  const peak=Math.max(...series.filter(Number.isFinite)),idx=series.indexOf(peak)
  const palette=x=>x>=81?'var(--pink)':x>=31?'var(--gold)':'var(--mint)'
  const title=document.createElement('div'),bars=document.createElement('div'),axis=document.createElement('div')
  title.className='peak';bars.className='bars';axis.className='axis'
  const value=document.createElement('b')
  value.textContent=peak.toFixed(1)+'%';value.style.color=palette(peak)
  title.append('第 '+(idx+1)+' 秒最高',value)
  series.forEach((x,i)=>{
   const b=document.createElement('i')
   b.title='第 '+(i+1)+' 秒　'+(x===null?'未有讀數':x.toFixed(1)+'%')
   if(x!==null){
    b.style.height='max(2px,'+x+'%)'
    b.style.background=palette(x)
   }
   if(i===series.length-1)b.style.flexGrow=String(Math.min(1,r.elapsed-i))
   if(i===idx)b.classList.add('peakBar')
   bars.append(b)
  })
  const span=r.elapsed
  const ticks=span<4?[0,span]:[0,span/4,span/2,3*span/4,span]
  for(const x of ticks){
   const tick=document.createElement('span')
   tick.textContent=x===span?(span===60?'60':sec(span))+' 秒':String(Math.round(10*x)/10)
   axis.append(tick)
  }
  bars.setAttribute('role','img')
  bars.setAttribute('aria-label','每秒平均變化百分比，最高係第 '+(idx+1)+' 秒，'+peak.toFixed(1)+'%')
  const foot=document.createElement('span')
  foot.textContent='每秒平均變化　·　空位冇讀數'
  root.replaceChildren(title,bars,axis,foot)
 }
 function historyFor(r){
  show('matchHistory',!!r?.qualified)
  body.classList.toggle('withTrace',!!r?.qualified)
  if(r?.qualified){text('historyLabel',r.name);trace('resultTrace',r)}
  else $('resultTrace').replaceChildren()
 }
 function details(r){
  trace('detailTrace',r)
  text('matchDetailName',r.name+'　'+r.score.toFixed(1)+'%')
  text('matchDetailLine',(r.fouled?'紅燈累計出局':'第 '+r.rank+' 名')+'　·　紅燈 '+sec(r.red)+' 秒　·　警報 '+r.rings+' 次')
  const values=$('matchData')
  values.replaceChildren()
  labels.forEach((label,i)=>{
   const row=document.createElement('div')
   for(const word of [label,Number.isFinite(r.parts[i])?r.parts[i].toFixed(1)+'%':'—',sec(r.coverage[i]||0)+' 秒']){
    const cell=document.createElement('span');cell.textContent=word;row.append(cell)
   }
   values.append(row)
  })
  text('matchDetailFoot','回答 '+sec(r.elapsed)+' 秒　·　有效分析 '+sec(r.valid)+' 秒　·　清晰人聲 '+sec(r.voiced)+' 秒')
  $('matchDetail').showModal()
 }
 function preparation(error=''){
  endPreview();last=null;name='';topic='';round=null;motion=null;rings=0
  change('setup');board();showClock();totals()
  text('matchTimerLabel','回答倒數');text('matchSound','等候收音')
  $('matchName').placeholder=defaultName()
  $('breathPart').title='只參考胸口可見嘅週期起伏，訊號不足唔計'
  $('matchMic').style.setProperty('--level','0')
  card('遊戲模式　/　最多 10 人','一分鐘測謊機','回答最長 60 秒，'+autoText()+'。','先望向鏡頭，用平時把聲講 15 秒做校準。')
  text('caption','先徵得同意，鏡頭要影到面、膊頭同上胸。')
  text('trackInfo','等待參賽者入鏡')
  display(null,'未開始','眼神同胸口起伏有足夠訊號先會計分',0,empty)
  msg(error||(list.length?'沿用首輪規則。撳排行榜上嘅名可以睇各項分數。':'全段平均分越低，排名越高。紅燈累計達標就出局。'))
  $('matchNote').classList.toggle('warning',!!error)
  show('matchFinish',list.length>0)
 }
 function enter(){
  if(active())return
  reset()
  $('breakdown').setAttribute('aria-label','面部、聲音、眼神及呼吸參考變化')
  if(list.length>=10||inspect==='final')finale()
  else preparation()
 }
 function leave(){
  if(busy())return
  inspect=phase==='final'?'final':null
  change('off');reset();$('item0').parentElement.title='眼眉、眼瞼、視線及嘴部動作'
  $('breakdown').setAttribute('aria-label','四項變化幅度，各佔四分之一')
 }
 function clearAll(){
  list=[];inspect=null;$('matchName').value='';$('matchPrompt').value='';preparation()
 }
 function resetOnly(){
  clearInterval(heartbeat);heartbeat=null;owner=null;motion=null
  reset()
 }
 function abort(reason){
  if(!busy())return
  resetOnly();preparation(reason)
 }
 function resetting(previous){
  // Covers track loss, session termination, and document visibility changes.
  if(!owner||previous!==owner)return
  owner=null;clearInterval(heartbeat);heartbeat=null
  const saved=phase==='running'?round.end(seconds()):null
  const reason=document.hidden?'離開畫面':'收音或畫面中斷'
  if(active())queueMicrotask(()=>{
   if(!busy()||owner)return
   if(saved?.qualified)finish(saved,reason)
   else preparation(reason+'，未有有效讀數，請重新校準。')
  })
 }
 async function connect(){
  if(phase!=='setup'||list.length>=10)return
  endPreview();$('matchNote').classList.remove('warning')
  name=$('matchName').value.trim()||defaultName()
  if(list.some(r=>r.name===name)){
   msg('暱稱已經用過，請改另一個。');$('matchNote').classList.add('warning');$('matchName').focus();return
  }
  topic=$('matchPrompt').value.trim();limit=Number($('matchLimit').value)
  motion=new ChestMotion()
  change('connecting');board();show('matchFinish',false)
  text('matchTopic','等候鏡頭同咪高峰授權')
  text('matchInstruction','請允許使用兩個裝置，並保持一個人入鏡。')
  msg('影像同聲音只喺本機處理。')
  const task=start(false),mine=s;owner=mine
  title()
  await task
  if(owner!==mine||!busy()){
   if(phase==='setup'&&$('startTitle').textContent==='未能開啟鏡頭'){
    msg($('startText').textContent);$('matchNote').classList.add('warning')
   }
   return
  }
  if(!live()||!s.mic){abort('遊戲需要咪高峰同鏡頭。請允許兩項權限，再試一次。');return}
  change('calibrating')
  text('matchTopic','請用平時把聲講幾句');text('caption','請將面部、膊頭同上胸放喺畫面中間。')
  text('matchInstruction','鏡頭影到面同上胸，盡量坐定。校準完成後先由主持人問問題。')
  text('matchTimerLabel','個人校準')
  msg('校準時間唔會計入一分鐘。')
  heartbeat=setInterval(update,70);update()
 }
 function freshMotion(){if(active()&&phase==='calibrating')motion=new ChestMotion()}
 function frame(canvas,face,wall){
  if(!motion||!['calibrating','running'].includes(phase))return
  motion.update(canvas,face,wall)
 }
 function breath(){
  const val=motion?.read()??null
  $('breathPart').title=val===null?motion?.reason||'胸口起伏未有足夠訊號':'上胸可見週期起伏，唔代表呼吸率'
  return val
 }
 function block(t,wall){
  if(!active())return false
  if(phase==='running')return !!auto?.cut
  if(phase==='calibrating'&&s.meter.ready&&s.acoustic.finish()){
   motion.calibrate()
   s.base=100*2**(s.acoustic.base.pitch.mid/12);s.ask=true
   s.acoustic.breakAt(t);s.gate.interrupt()
   change('question');showClock();text('matchTimerLabel','回答倒數')
   text('matchTopic',topic||prompt);text('matchInstruction','主持人問完問題，撳「開始回答」。倒數三秒之後先開始計分。')
   msg(motion.base?'提問期間唔計分。請參賽者保持入鏡。':'胸口起伏基準不足，今輪會略過呼吸參考。提問期間唔計分。')
   display(null,'提問中','問完問題先撳「開始回答」',0,empty)
   return true
  }
  return phase!=='calibrating'
 }
 function beginAnswer(){
  if(phase!=='question')return
  if(!s.measureWall||seconds()-s.measureWall>.4||s.faces.length!==1){msg('請等參賽者一個人正面入鏡，再撳開始。');return}
  change('countdown');countAt=seconds()+3
  text('matchInstruction','見到倒數完結，就可以自由回答。')
  text('matchCount','3');msg('主持人請保持安靜。')
 }
 function go(wall){
  // Discard the entire warm-up and host interval before the first sample.
  s.ask=false;s.audio=[];s.speech=[];s.events=[];s.sums={blink:0,pause:0}
  s.segment=null;s.lastTone=s.lastSound=-10;s.lastAudio=-2;s.sounding=false
  s.gate=new AlertGate();s.meter.clearMotion();s.acoustic.breakAt(now());motion.interrupt()
  auto=delay()?{delay:delay(),last:wall,voice:-Infinity,hits:0,heard:false,quiet:0,cut:null}:null
  round=new SteadyRound(limit).start(wall);change('running')
  display(null,'等候聲音','請開始回答',0,empty)
  text('matchInstruction','而家開始，'+autoText()+'。')
  text('matchTopic',topic||name+'　·　自由回答中')
  msg('望向鏡頭講幾句，有讀數就可以計分。')
 }
 // Consume microphone frames independently of face detection and UI timers.
 // Silence before the answer, missing audio frames, and host speech cannot
 // start the countdown. One isolated pitch hit cannot cancel it either.
 function listen(a,wall){
  if(!auto||phase!=='running'||a.ask||wall<=auto.last)return
  const dt=wall-auto.last
  auto.last=wall
  if(SpeechChange.voiced(a)){
   auto.hits=wall-auto.voice<=.15?auto.hits+1:1
   auto.voice=wall
   if(auto.hits>=2){
    auto.heard=true;auto.quiet=0
    if(auto.cut){
     auto.cut=null
     show('matchAutoHint',false)
     text('matchPhase','回答中')
    }
   }
   return
  }
  if(!auto.heard||dt>.35)return
  auto.quiet+=dt
  // Allow brief unvoiced consonants. Stop adding observations before the
  // pause detector's .4s threshold. If speech resumes, the acoustic history
  // is still available to measure the actual gap between utterances.
  if(!auto.cut&&auto.quiet>=.24&&(round.valid||round.sample)){
   round.observe(wall,null,false)
   if(round.valid){
    auto.cut=round.snapshot(wall).elapsed
    s.gate.interrupt()
   }
  }
 }
 function missing(){if(phase==='running')round.observe(seconds(),null,false)}
 function lost(){if(!busy())return;motion?.interrupt();missing()}
 function measure(wall,parts,voiced){if(phase==='running')round.observe(wall,parts,voiced)}
 function alarm(){if(phase==='running')rings++}
 function update(){
  if(!owner||owner!==s||document.hidden)return
  if(modelError){
   if(phase==='running'&&round.snapshot(seconds()).valid>0)finish(round.end(seconds()),'面部追蹤中斷')
   else abort('面部追蹤未能啟動。請用 Safari 重新開啟聲跡。')
   return
  }
  const wall=seconds(),audio=s.audio.at(-1)
  if(audio){
   $('matchMic').style.setProperty('--level',clamp((audio.db+60)/47,0,1).toFixed(2))
   text('matchSound',SpeechChange.voiced(audio)?Math.round(audio.hz)+' Hz':'收音中')
  }
  if(phase==='calibrating'){
   showClock(15-Math.min(s.meter.elapsed,15),15)
   text('matchValid',Math.min(15,Math.floor(s.meter.elapsed))+' / 15 秒')
   text('matchVoice',Math.min(2,Math.floor(s.acoustic.voiceSeconds))+' / 2 秒')
   msg(s.faces.length>1?'只可以有一位參賽者入鏡。':s.meter.ready?'請再講幾句，收集足夠人聲。':'校準期間嘅聲音唔會計入成績。')
   text('caption',motion.reason.includes('膊頭')?'請坐後少少，等鏡頭影到面、膊頭同上胸。':'用平時把聲講幾句，保持面部同上胸入鏡。')
  }else if(phase==='question'||phase==='countdown'){
   totals();text('caption',topic||'主持人提問中　·　暫停計分')
   if(phase==='countdown'){
    if(countAt<=wall)go(wall)
    else text('matchCount',Math.ceil(countAt-wall))
   }
  }else if(phase==='running'){
   const r=round.snapshot(wall)
   if(auto?.cut&&auto.quiet>=auto.delay&&wall-auto.voice>.14){
    finish(round.end(wall),'停頓 '+auto.delay+' 秒，自動計分',true)
    return
   }
   if(r.done){finish(r);return}
   showClock(r.remaining);totals(r)
   $('matchEnd').disabled=!r.valid
   text('caption',topic||name+'　·　自由回答中')
   text('matchInstruction',r.valid?'全段平均 '+r.score.toFixed(1)+'%　·　紅燈警報 '+rings+' 次':'請望住鏡頭講幾句，收到聲音同畫面就可以計分。')
   if(auto?.cut&&auto.quiet>=.40){
    const left=Math.max(0,auto.delay-auto.quiet)
    const message=Math.max(1,Math.ceil(left))+' 秒後自動計分　·　繼續講就取消倒數'
    text('matchAutoHint',message);show('matchAutoHint',true)
    $('matchAutoHint').style.setProperty('--left',(left/auto.delay).toFixed(3))
    text('matchPhase','等候計分')
    msg('等候計分期間唔會加停頓分。')
    return
   }
   const faceMissing=!s.measureWall||wall-s.measureWall>.4
   const status=faceMissing?(s.faces.length>1?'請保持一人入鏡':'請望向鏡頭'):!round.sample?'等候清晰人聲':null
   if(limit&&r.red>=limit)msg('紅燈已達出局門檻，可以結束並計分。')
   else if(status)msg(status+(r.valid?'。之前嘅讀數已保留，可以即刻計分。':'，倒數繼續。'))
   else msg(motion?.read()==null?motion?.reason+'，未計呼吸參考。':autoText()+'。')
  }
 }
 function endAnswer(){
  if(phase!=='running'||!round||owner!==s)return
  const wall=seconds()
  if(!round.snapshot(wall).valid)return
  finish(round.end(wall))
 }
 function finish(r,reasonStopped='',automatic=false){
  if(phase!=='running'||!round||!r.done)return
  // While cut is set there have been no further contributions to any
  // metric. Omit the trailing wait from the clock, history, and CSV too.
  if(auto?.cut)r={...r,elapsed:auto.cut}
  last={...r,id:list.length+1,name,rings,series:round.series().slice(0,Math.ceil(r.elapsed))}
  if(r.qualified)list.push(last)
  round=null
  resetOnly();change('result');board();historyFor(last)
  totals(r);showDuration(r);text('matchSound','已關咪');$('matchMic').style.setProperty('--level','0')
  text('matchTimerLabel','回答用時')
  const ended=automatic?'自動計分':r.elapsed<60?'提早結算':'完成回答'
  text('matchTopic',name+'　·　'+(r.qualified?(r.fouled?'出局':ended):'未能入榜'))
  text('matchInstruction','有效分析 '+sec(r.valid)+' 秒　·　清晰人聲 '+sec(r.voiced)+' 秒　·　警報 '+rings+' 次')
  text('matchNext',r.qualified?'下一位':'重新校準')
  const reason=r.qualified?(r.fouled?'紅燈累計達到 '+limit+' 秒':'暫列第 '+SteadyRound.rank(list).find(x=>x.id===last.id).rank+' 名'):'未收到有效嘅聲音同面部讀數。'
  const sub=r.qualified?(r.fouled?'紅燈出局':'回答 '+sec(r.elapsed)+' 秒'):'訊號不足'
  const detail=r.qualified?('紅燈 '+sec(r.red)+' 秒　·　'+(r.coverage[5]?'呼吸參考 '+sec(r.coverage[5])+' 秒':'未計呼吸參考')):'今輪不計分，請重新校準'
  card(name+'　/　'+sub,r.qualified?r.score.toFixed(1)+'%':'未能計分',reason,detail)
  display(r.qualified?r.score:null,'全段平均',detail,0,r.qualified?r.parts:empty)
  text('caption',r.qualified?'已關閉鏡頭同咪高峰　·　撳名次可查看詳細得分':'已關閉鏡頭同咪高峰　·　今輪唔計分')
  msg(automatic?reasonStopped+'。等候時間唔計入成績。':reasonStopped?reasonStopped+'，已按之前嘅有效讀數計分。':r.qualified?'成績只保留喺本分頁，離開前可以匯出。':reason)
  if(list.length===10)finale()
 }
 function finale(){
  if(busy()||!list.length)return
  endPreview();change('final');board();show('matchFinish',false)
  const winners=SteadyRound.rank(list).filter(r=>r.rank===1),win=winners[0]
  historyFor(win)
  const names=winners.map(r=>r.name).join('、')
  card('最終排名　/　'+list.length+' 人完賽',win?win.score.toFixed(1)+'%':'全員出局',win?(winners.length>1?'並列冠軍　':'冠軍　')+names:'今次冇人取得名次','分數越低，代表同自己平時相比變化越細。')
  text('matchTopic',win?(winners.length>1?'並列第一':'第一名')+'　'+names:'今次冇人取得名次')
  text('matchInstruction',last?.qualified?'最後一位　'+last.name+'　'+last.score.toFixed(1)+'%　'+(last.fouled?'出局':'完成'):'撳排行榜上嘅名睇各項分數。')
  display(win?.score??null,win?'首名全段平均':'結算完成',win?win.name+'　·　紅燈 '+sec(win.red)+' 秒':'今次冇人取得名次',0,win?.parts||empty)
  totals(win);showDuration(win);text('matchTimerLabel',win?'首名用時':'比賽結束');text('matchSound','已關咪')
  text('caption','全場結算　·　撳排行榜上嘅名睇個人成績')
  msg('新一場會清空排行榜，請先匯出需要保留嘅成績。')
 }
 function exportScores(){
  if(busy()||!list.length)return
  const columns=['名次','暱稱','遊戲分 (%)','紅燈秒數','警報次數','淘汰門檻（秒）','回答秒數','有效秒數','人聲秒數',...labels.map(x=>x+' (%)'),...labels.map(x=>x+'有效秒數')]
  const quote=cell=>'"'+String(cell??'').replace(/^[\s\u0000-\u001f]*[=+@-]/,"'$&").replaceAll('"','""')+'"'
  const rows=SteadyRound.rank(list).map(r=>[r.rank??'出局',r.name,r.score,sec(r.red),r.rings,limit||'不淘汰',r.elapsed,r.valid,r.voiced,...labels.map((_,i)=>r.parts[i]),...labels.map((_,i)=>sec(r.coverage[i]||0))])
  const url=URL.createObjectURL(new Blob(['\ufeff'+[columns,...rows].map(row=>row.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a');a.href=url;a.download='聲跡-測謊遊戲成績.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)
 }
 $('matchMode').onclick=()=>mode()!=='idle'||$('start').disabled?confirm('轉去測謊遊戲？','會結束而家嘅分析，清除今次嘅暫存內容。',enter):enter()
 $('matchExit').onclick=leave
 $('matchStart').onclick=connect
 $('matchAnswer').onclick=beginAnswer
 $('matchEnd').onclick=endAnswer
 $('matchAbort').onclick=()=>abort('已取消今輪，冇加入排行榜。')
 $('matchNext').onclick=()=>{if(last?.qualified)$('matchName').value='';preparation()}
 $('matchAuto').onchange=()=>text('matchHeroSub','回答最長 60 秒，'+autoText()+'。')
 $('matchLimit').onchange=()=>{limit=Number($('matchLimit').value);totals()}
 $('matchDone').onclick=$('matchFinish').onclick=finale
 $('matchClear').onclick=$('matchAgain').onclick=()=>confirm('清空成績，重新開賽？','今場所有參賽者嘅成績都會清除。',clearAll)
 $('matchExport').onclick=exportScores
 $('matchRules').onclick=()=>$('gameRules').showModal()
 $('closeRules').onclick=()=>$('gameRules').close()
 $('closeDetail').onclick=()=>$('matchDetail').close()
 return {get active(){return active()},get locked(){return active()&&phase!=='calibrating'},resetting,frame,breath,listen,measure,block,alarm,missing,lost,restarted:freshMotion}
})()

