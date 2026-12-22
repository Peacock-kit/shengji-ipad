/* Local audio analysis. Levels are RMS dBFS. Pitch is a periodicity estimate, zero if unvoiced. */
(() => {
  'use strict';
  const RATE = 16000, HOP = 320, HEIGHT = 96, N = 512, PAD = 480;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const powerDb = x => clamp(10 * Math.log10(x || 1e-9), -90, 0);
  function measure(l, r, a, b) {
    let ll = 0, rr = 0, peak = 0;
    for (let i = a; i < b; ++i) {
      const x = l[i], y = r[i];
      ll += x*x;
      rr += y*y;
      peak = Math.max(peak, Math.abs(x), Math.abs(y));
    }
    const n = Math.max(1, b - a);
    return {hz:0, db:powerDb((ll + rr) / (2*n)), left:powerDb(ll/n), right:powerDb(rr/n), peak:Math.min(1, peak || 0)};
  }

  // Band-limit stereo before downmixing to 16 kHz. Precompute fractional phases once per source.
  function resampler(rate) {
    const ratio = rate / RATE, phases = 128;
    const radius = Math.ceil(7 * Math.max(1, ratio)), taps = radius*2;
    const cutoff = Math.min(1, 0.93/ratio);
    const kernel = new Float32Array(phases*taps);
    if (rate !== RATE) {
      for (let p=0; p<phases; ++p) {
        let sum = 0;
        for (let k=0; k<taps; ++k) {
          const t = k-radius+1-p/phases, x = Math.PI*t*cutoff;
          const weight = (x === 0 ? 1 : Math.sin(x)/x) * (.5 + .5*Math.cos(Math.PI*t/radius));
          kernel[p*taps+k] = weight;
          sum += weight;
        }
        for (let k=0; k<taps; ++k) kernel[p*taps+k] /= sum;
      }
    }
    return (l, r, start, dest) => {
      const size = Math.min(l.length,r.length);
      if (rate === RATE) {
        const offset = Math.round(start);
        for (let i=0; i<dest.length; ++i) {
          const j = offset+i;
          dest[i] = j<0 || j>=size ? 0 : (l[j]+r[j])*.5;
        }
        return;
      }
      for (let i=0; i<dest.length; ++i) {
        const x = start + i*ratio, base = Math.floor(x);
        const phase = Math.floor((x-base)*phases)*taps;
        const first = base-radius+1;
        let sum = 0;
        const stop = Math.min(taps, size-first);
        for (let k=Math.max(0, -first); k<stop; ++k) {
          const j = first+k;
          sum += (l[j]+r[j])*kernel[phase+k];
        }
        dest[i] = sum*.5;
      }
    };
  }

  // Low-pass to 4 kHz sampling for YIN, preserving speech fundamentals and several harmonics.
  const lp = new Float32Array(33);
  let gain = 0;
  for (let i=-16; i<=16; ++i) {
    const x = Math.PI*i*.21;
    lp[i+16] = (x ? Math.sin(x)/x : 1) * (.5+.5*Math.cos(Math.PI*i/16));
    gain += lp[i+16];
  }
  for (let i=0; i<lp.length; ++i) lp[i] /= gain;
  function pitchDetector() {
    const y = new Float32Array(212), error = new Float32Array(70);
    return (samples, center) => {
      let energy = 0;
      for (let i=0; i<y.length; ++i) {
        const offset = center + (i-106)*4 - 16;
        let value = 0;
        for (let j=0; j<33; ++j) value += lp[j]*samples[offset+j];
        y[i] = value;
        energy += value*value;
      }
      if (energy < y.length*1e-8) return 0;
      let cumulative = 0, best = 0;
      error[0] = 1;
      for (let lag=1; lag<error.length; ++lag) {
        let sum = 0;
        const start = 38 - (lag>>1);
        for (let j=start; j<start+136; ++j) {
          const d = y[j] - y[j+lag];
          sum += d*d;
        }
        cumulative += sum;
        error[lag] = cumulative > 1e-12 ? sum*lag / cumulative : 1;
        const p = lag-1;
        if (p>=8 && error[p]<=error[p-1] && error[p]<error[lag] && error[p]<error[best]) {
          best = p;
          if (error[p]<.16) break;
        }
      }
      if (!best || error[best]>.25) return 0;
      const a = error[best-1], b = error[best], c = error[best+1];
      const frac = clamp((a-c)/(2*(a-2*b+c) || 1), -.5, .5);
      const hz = 4000/(best+frac);
      return hz>=59 && hz<=510 ? hz : 0;
    };
  }

  const hann = new Float32Array(N), flip = new Uint16Array(N);
  const cosine = new Float32Array(N/2), sine = new Float32Array(N/2);
  for (let i=0;i<N;++i) {
    hann[i] = .5-.5*Math.cos(2*Math.PI*i/N);
    flip[i] = (flip[i>>1]>>1)|((i&1)<<8);
    if (i<N/2) {
      cosine[i] = Math.cos(-2*Math.PI*i/N);
      sine[i] = Math.sin(-2*Math.PI*i/N);
    }
  }
  const colors = [[14,9,28],[24,13,49],[52,18,84],[93,26,111],[155,38,119],[205,61,110],[244,106,96],[255,172,126],[255,236,190]];
  const palette = new Uint8ClampedArray(256*4);
  for (let i=0; i<256; ++i) {
    const value = (colors.length-1)*i/255, p = Math.min(colors.length-2,Math.floor(value));
    for (let k=0;k<3;++k) palette[4*i+k] = colors[p][k]+(colors[p+1][k]-colors[p][k])*(value-p);
    palette[4*i+3] = 255;
  }
  const scale = Math.log1p(6000/700);
  const binAt = row => 700*Math.expm1(scale*row/(HEIGHT-1))*N/RATE;
  function pitchMark(rgba, at, stride, hz) {
    if (!hz) return;
    const row = HEIGHT-1 - Math.round((HEIGHT-1)*Math.log1p(hz/700)/scale);
    const i = at+row*stride;
    rgba[i] = 99; rgba[i+1] = 250; rgba[i+2] = 235; rgba[i+3] = 255;
  }
  function spectrometer() {
    const re = new Float32Array(N), im = new Float32Array(N), power = new Float32Array(N/2+1);
    const lo = new Uint16Array(HEIGHT), hi = new Uint16Array(HEIGHT), frac = new Float32Array(HEIGHT);
    for (let r=0; r<HEIGHT; ++r) {
      const row = HEIGHT-1-r, bin = binAt(row);
      lo[r] = Math.floor(bin);
      hi[r] = Math.floor(binAt(row+.5));
      frac[r] = bin-lo[r];
    }
    return (x, center, col) => {
      im.fill(0);
      for (let i=0;i<N;++i) re[flip[i]] = x[center-N/2+i]*hann[i];
      for (let len=2;len<=N;len*=2) {
        const half = len>>1, jump = N/len;
        for (let base=0; base<N; base+=len) {
          for (let i=base,k=0; i<base+half; ++i,k+=jump) {
            const j = i+half;
            const a = re[j]*cosine[k]-im[j]*sine[k], b = re[j]*sine[k]+im[j]*cosine[k];
            re[j] = re[i]-a; im[j] = im[i]-b;
            re[i] += a; im[i] += b;
          }
        }
      }
      for (let k=0; k<=N/2; ++k) power[k] = (re[k]*re[k]+im[k]*im[k])*(16/(N*N));
      for (let r=0;r<HEIGHT;++r) {
        const k = lo[r];
        let value = power[k]+(power[k+1]-power[k])*frac[r];
        for (let j=k+1; j<=hi[r]; ++j) value = Math.max(value,power[j]);
        col[r] = Math.max(col[r],clamp(Math.round((powerDb(value)+88)*255/75),0,255));
      }
    };
  }
  function paintColumn(dest, x, width, col, hz) {
    for (let r=0; r<HEIGHT; ++r) {
      const p = col[r]*4, j = (r*width+x)*4;
      dest[j] = palette[p];
      dest[j+1] = palette[p+1];
      dest[j+2] = palette[p+2];
      dest[j+3] = 255;
    }
    pitchMark(dest, x*4, width*4, hz);
  }

  window.makeLiveAudio = function makeLiveAudio(sampleRate) {
    const rate = Number(sampleRate) || 48000;
    const convert = resampler(rate), findPitch = pitchDetector(), spectrum = spectrometer();
    const scratch = new Float32Array(PAD*2), col = new Uint8Array(HEIGHT);
    const frameLength = Math.round(.03*rate);
    return (left, right = left) => {
      right = right || left;
      const n = Math.min(left.length,right.length);
      const f = measure(left,right,Math.max(0,n-frameLength),n);
      const center = Math.min(Math.round(n*.5), Math.round(.03*rate));
      convert(left,right,n-center-PAD*rate/RATE,scratch);
      f.hz = f.db > -67 ? findPitch(scratch,PAD) : 0;
      f.column = new Uint8ClampedArray(HEIGHT*4);
      col.fill(0);
      spectrum(scratch,PAD,col);
      paintColumn(f.column,0,1,col,f.hz);
      return f;
    };
  };

  function wavWriter(count) {
    const bytes = new ArrayBuffer(44+count*2), header = new DataView(bytes);
    const label = (i,s) => { for (let j=0;j<s.length;++j) header.setUint8(i+j,s.charCodeAt(j)); };
    label(0,'RIFF'); header.setUint32(4,36+2*count,true); label(8,'WAVEfmt ');
    header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
    header.setUint32(24,RATE,true); header.setUint32(28,RATE*2,true);
    header.setUint16(32,2,true); header.setUint16(34,16,true);
    label(36,'data'); header.setUint32(40,count*2,true);
    return { bytes, pcm:new Int16Array(bytes,44) };
  }
  function segment(frames, duration) {
    const levels = frames.map(f=>f.db).sort((a,b)=>a-b);
    const loud = levels[Math.floor(levels.length*.96)], quiet = levels[Math.floor(levels.length*.1)];
    const threshold = Math.max(-68,Math.min(loud-12,Math.max(loud-29,quiet+9)));
    const speech = [], pauses = [], voiced = [];
    let active = -1, last = -1;
    function finish() {
      if (active>=0 && last-active>=3) {
        const start = active/50, end = Math.min((last+1)/50,duration);
        if (speech.length) pauses.push({ start:speech[speech.length-1].end, end:start });
        speech.push({start,end});
      }
      active = -1;
    }
    for (let i=0; i<frames.length; ++i) {
      const f = frames[i];
      if (f.db<threshold) f.hz = 0;
      if (f.hz && i>0 && i+1<frames.length) {
        const a = frames[i-1].hz, b = frames[i+1].hz;
        if (a && b && Math.abs(a-b)<a*.13 && Math.abs(f.hz-a)>a*.3) f.hz = (a+b)*.5;
      }
      if (f.hz) voiced.push(f.hz);
      if (f.db>=threshold) {
        if (active<0) active = i;
        last = i;
      } else if (active>=0 && i-last>19) finish();
    }
    finish();
    voiced.sort((a,b)=>a-b);
    const m = voiced.length>>1;
    const baseline = voiced.length ? (voiced[m]+voiced[(voiced.length-1)>>1])/2 : 0;
    return { speech, pauses, baseline };
  }

  async function decode(input) {
    if (input && typeof input.getChannelData === 'function') return input;
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const context = new Offline(1,1,RATE);
    const bytes = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
    try {
      return await context.decodeAudioData(bytes);
    } catch (error) {
      throw new Error('讀唔到音軌，請試用 WAV、MP3 或包含受支援音軌嘅影片。');
    }
  }
  window.analyzeAudio = async function analyzeAudio(input, onProgress) {
    const progress = typeof onProgress === 'function' ? onProgress : ()=>{};
    progress(0);
    const buffer = await decode(input);
    const rate = buffer.sampleRate, left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels>1 ? buffer.getChannelData(1) : left;
    const duration = left.length/rate;
    if (!duration || !isFinite(duration)) throw new Error('音軌冇聲音資料。');
    const count = Math.ceil(left.length*50/rate), size = Math.max(1,Math.round(left.length*RATE/rate));
    const frames = new Array(count), wav = wavWriter(size);
    const spectrum = document.createElement('canvas');
    spectrum.width = Math.max(1,Math.min(15000,Math.ceil(left.length*100/rate)));
    spectrum.height = HEIGHT;
    const width = spectrum.width, ctx = spectrum.getContext('2d');
    const image = ctx.createImageData(width,HEIGHT);
    const findPitch = pitchDetector(), fft = spectrometer(), convert = resampler(rate);
    const batch = 250, samples = new Float32Array(batch*HOP+2*PAD);
    const col = new Uint8Array(HEIGHT);
    const steps = Math.max(width,count);
    let cursor = 0, x = 0;
    progress(.08);
    for (let start=0;start<count;start+=batch) {
      const stop = Math.min(start+batch,count), first = start*HOP;
      const end = Math.min(size,stop*HOP);
      convert(left,right,(first-PAD)*rate/RATE,samples.subarray(0,end-first+2*PAD));
      for (let j=first;j<end;++j) {
        const val = clamp(samples[PAD+j-first],-1,1);
        wav.pcm[j] = Math.round(val * (val<0 ? 32768 : 32767));
      }
      for (let i=start;i<stop;++i) {
        const a = Math.round(i*rate/50), b = Math.min(left.length,Math.round((i+1)*rate/50));
        const f = measure(left,right,a,b);
        const center = PAD + Math.floor((i*HOP+Math.min(size,(i+1)*HOP))*.5)-first;
        if (f.db>-68) f.hz = findPitch(samples,center);
        frames[i] = f;
      }
      while (cursor<steps) {
        const sample = Math.floor((cursor+.5)*size/steps);
        if (sample>=end) break;
        fft(samples,PAD+sample-first,col);
        ++cursor;
        if (Math.floor(cursor*width/steps)>x) {
          paintColumn(image.data,x,width,col,0);
          col.fill(0);
          ++x;
        }
      }
      progress(.08+.88*stop/count);
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    const result = segment(frames,duration);
    for (let i=0;i<width;++i) {
      const f = frames[Math.min(count-1,Math.floor((i+.5)*50*duration/width))];
      if (f.hz) pitchMark(image.data,i*4,width*4,f.hz);
    }
    ctx.putImageData(image,0,0);
    const blob = new Blob([wav.bytes],{type:'audio/wav'});
    progress(1);
    return { duration,step:.02,frames,...result,spectrum,wav:blob };
  };
})();
