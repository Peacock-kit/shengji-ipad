// MediaPipe is loaded from a sibling classic script, including on a file:// page.
// IMAGE mode handles seeks and frame stepping in either direction.
(() => {
  'use strict';
  const runtimeURL = new URL('mediapipe-local.js', document.currentScript?.src || document.baseURI).href;
  const clip = x => Math.max(0, Math.min(1, x));
  const eyeL = [33,246,161,160,159,158,157,173,133,155,154,153,145,144,163,7];
  const eyeR = [362,398,384,385,386,387,388,466,263,249,390,373,374,380,381,382];
  const browL = [[46,70],[53,63],[52,105],[65,66],[55,107]];
  const browR = [[285,336],[295,296],[282,334],[283,293],[276,300]];
  const lips = [61,185,40,39,37,0,267,269,270,409,291,375,321,405,314,17,84,181,91,146];
  const oval = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
  const mean = (a,b) => (a+b)/2;

  function features(mesh, shapes) {
    let x=1, y=1, x2=0, y2=0;
    for (const i of oval) {
      x=Math.min(x,clip(mesh[i].x));
      y=Math.min(y,clip(mesh[i].y));
      x2=Math.max(x2,clip(mesh[i].x));
      y2=Math.max(y2,clip(mesh[i].y));
    }
    const pt = i => [clip(mesh[i].x),clip(mesh[i].y)];
    const mid = ([i,j]) => [clip(mean(mesh[i].x,mesh[j].x)),clip(mean(mesh[i].y,mesh[j].y))];
    const v = Object.create(null);
    for (const c of shapes?.categories || []) v[c.categoryName]=clip(c.score);
    const pair = k => mean(v[k+'Left']||0,v[k+'Right']||0);
    // "Left" is the image's left. Close the eye and lip paths when drawing.
    return {
      box:{x,y,w:x2-x,h:y2-y},
      leftEye:eyeL.map(pt), rightEye:eyeR.map(pt),
      leftBrow:browL.map(mid), rightBrow:browR.map(mid),
      lips:lips.map(pt), irises:[pt(468),pt(473)],
      scores:{
        gazeAvailable:['In','Out','Down','Up'].every(d=>['Left','Right'].every(side=>Number.isFinite(v['eyeLook'+d+side]))),
        gazeY:pair('eyeLookDown')-pair('eyeLookUp'),
        smile:pair('mouthSmile'), blink:pair('eyeBlink'),
        brow:Math.max(pair('browOuterUp'),v.browInnerUp||0),
        wide:pair('eyeWide'), jaw:v.jawOpen||0,
        squint:pair('eyeSquint'), lower:pair('browDown'),
        press:pair('mouthPress'), purse:v.mouthPucker||0,
        gaze:mean((v.eyeLookInLeft||0)-(v.eyeLookOutLeft||0),
                  (v.eyeLookOutRight||0)-(v.eyeLookInRight||0))
      }
    };
  }

  async function unpack(base64) {
    const raw = atob(base64), compressed = new Uint8Array(raw.length);
    for (let i=0;i<raw.length;i++) compressed[i]=raw.charCodeAt(i);
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function create() {
    await new Promise((resolve,reject) => {
      const s=document.createElement('script');
      s.src=runtimeURL;
      s.onload=()=>{s.remove();resolve();};
      s.onerror=()=>{s.remove();reject(new Error('讀不到本機面部模型，請保留 lib 資料夾。'));};
      document.head.appendChild(s);
    });
    const assets=window.localMediaPipeAssets;
    delete window.localMediaPipeAssets;
    const {FaceLandmarker, FilesetResolver}=assets.vision;
    if (!window.DecompressionStream || !await FilesetResolver.isSimdSupported()) {
      throw new Error('請使用支援 WebAssembly SIMD 及 gzip 嘅新版 Chrome 或 Safari。');
    }
    const [wasmBinary,modelAssetBuffer]=await Promise.all([unpack(assets.wasm),unpack(assets.model)]);
    // Provide both buffers directly to Emscripten, without fetching file:// resources.
    const oldFactory=window.ModuleFactory, oldModule=window.Module;
    let detector;
    try {
      window.ModuleFactory=assets.ModuleFactory;
      window.Module={wasmBinary};
      detector=await FaceLandmarker.createFromOptions({wasmLoaderPath:'',wasmBinaryPath:''},{
        baseOptions:{modelAssetBuffer,delegate:'CPU'},
        runningMode:'IMAGE', numFaces:3,
        minFaceDetectionConfidence:0.45, minFacePresenceConfidence:0.5,
        outputFaceBlendshapes:true, outputFacialTransformationMatrixes:false
      });
    } finally {
      if (oldFactory===undefined) delete window.ModuleFactory; else window.ModuleFactory=oldFactory;
      if (oldModule===undefined) delete window.Module; else window.Module=oldModule;
    }
    const smaller=document.createElement('canvas');
    const ctx=smaller.getContext('2d',{alpha:false});
    return {
      detect(source) {
        const w=source.videoWidth||source.naturalWidth||source.width;
        const h=source.videoHeight||source.naturalHeight||source.height;
        if (!w||!h||source.readyState<2) return [];
        const scale=1280/Math.max(w,h);
        if (scale<1) {
          const sw=Math.max(1,Math.round(w*scale)), sh=Math.max(1,Math.round(h*scale));
          if (sw!==smaller.width||sh!==smaller.height) { smaller.width=sw; smaller.height=sh; }
          ctx.drawImage(source,0,0,sw,sh);
          source=smaller;
        }
        const result=detector.detect(source);
        return result.faceLandmarks.map((mesh,i)=>features(mesh,result.faceBlendshapes?.[i]))
          .filter(face=>face.box.w>0 && face.box.h>0)
          .sort((a,b)=>b.box.w*b.box.h-a.box.w*a.box.h);
      },
      close() {
        if (detector) { detector.close(); detector=null; pending=null; }
      }
    };
  }
  let pending;
  window.loadFaceTracker=()=>pending ||= create().catch(err=>{pending=null;throw err;});
})();
