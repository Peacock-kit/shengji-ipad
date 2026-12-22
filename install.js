(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const button=el('offlineButton'), dialog=el('offlineInfo'), retry=el('offlineRetry');
  const standalone=navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const sw=navigator.serviceWorker;
  const mobile=/iPad|iPhone/.test(navigator.userAgent)||navigator.maxTouchPoints>1;
  const allowed=document.permissionsPolicy || document.featurePolicy;
  const permitted=['camera','microphone'].every(f=>!allowed?.allowsFeature || allowed.allowsFeature(f));
  let reg, last='', watch, checking=false;

  el('matchMode').click();
  el('installSteps').hidden=!!standalone;
  el('standaloneNote').hidden=!standalone;
  if (!navigator.mediaDevices?.getUserMedia || !permitted) {
    el('offlineAccess').textContent='目前呢個視窗用唔到鏡頭或咪。請用 iPad 嘅 Safari 直接開啟安裝連結，並檢查網站權限。';
    el('offlineAccess').classList.add('attention');
  }
  function status(state,bytes=0,total=0){
    last=state;
    const p=total?Math.min(99,Math.floor(100*bytes/total)):0;
    const messages={
      checking:['檢查離線','檢查緊呢部裝置嘅離線檔案…'],
      saving:['下載 '+p+'%','下載緊遊戲、面部追蹤同字幕模型。請保持畫面開啟。'],
      ready:['離線就緒',standalone?'全部檔案已儲存。可以熄 Wi-Fi，由主畫面開返「聲跡」試玩。':'呢個瀏覽器已經可以離線用。加入主畫面後，請連住網由新圖示再開一次，等同一個綠色剔號出現。'],
      space:['空間不足','請騰出儲存空間，再試下載。'],
      failed:['下載未完成','請保持連線，撳「重新下載」。如果仍然未完成，請檢查儲存空間，再喺 Safari 打開安裝連結。'],
      unsupported:['未能離線','請用新版 Safari 直接打開 HTTPS 安裝連結，並退出私密瀏覽。']
    };
    const [label,detail]=messages[state];
    button.dataset.state=state;
    el('offlineLabel').textContent=label;
    button.setAttribute('aria-label',label+'，查看離線安裝及權限');
    el('offlineSummary').textContent=label;
    el('offlineStatus').textContent=detail;
    el('offlineBar').value=state==='ready'?100:p;
    retry.hidden=!['failed','space'].includes(state);
    el('offlineTick').setAttribute('d',state==='ready'?'m5 12 4 4L19 6':'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4');
    clearTimeout(watch);
    if(state==='checking'||state==='saving') watch=setTimeout(()=>status('failed'),90000);
    if(state==='ready'&&standalone&&navigator.storage?.persist) {
      navigator.storage.persist().catch(()=>{});
    }
  }
  const ask=worker=>worker?.postMessage({app:'shengji',action:'check'});
  function follow(worker){
    if(!worker)return;
    const changed=()=>{
      if(worker.state==='activated') ask(worker);
      else if(worker.state==='redundant' && !reg?.active && last!=='space')status('failed');
    };
    worker.addEventListener('statechange',changed);
    changed();
  }
  async function install(){
    if(checking)return;
    if(!window.isSecureContext||!sw||!window.caches){status('unsupported');return;}
    checking=true;
    status('checking');
    try{
      const old=await sw.getRegistration('./');
      if(old?.active && old.scope===new URL('./',location.href).href) {
        reg=old;
        ask(old.active);
        if(old.installing)follow(old.installing);
      } else {
        reg=await sw.register('./sw.js',{scope:'./',updateViaCache:'none'});
        follow(reg.installing||reg.waiting||reg.active);
      }
      reg.addEventListener('updatefound',()=>follow(reg.installing));
    }catch{
      if(sw.controller)ask(sw.controller);
      else if(last!=='space') status('failed');
    }finally{checking=false}
  }
  sw?.addEventListener('message',event=>{
    if(event.data?.app!=='shengji'||!event.source?.scriptURL?.endsWith('/sw.js'))return;
    const {state,bytes,total}=event.data;
    if(['saving','ready','space','failed'].includes(state))status(state,bytes,total);
  });
  sw?.addEventListener('controllerchange',()=>ask(sw.controller));
  addEventListener('online',()=>{if(last==='failed')install()});
  addEventListener('pageshow',event=>{if(event.persisted)install()});
  button.onclick=()=>{
    dialog.showModal();
    if(last==='ready')ask(sw?.controller||reg?.active);
  };
  retry.onclick=install;
  el('closeOffline').onclick=()=>dialog.close();
  if(mobile&&!standalone){
    button.title='加入主畫面，再開一次確認離線就緒';
    el('matchKicker').textContent='免登入　·　最多 10 人';
    el('matchHeroHelp').textContent='想離線玩？喺 Safari 撳「分享」→「加入主畫面」';
  }
  install();
})();
