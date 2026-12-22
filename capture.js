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

class Collector extends AudioWorkletProcessor{
  constructor(){
    super();
    this.write=make16k(sampleRate,block=>this.port.postMessage(block,[block.buffer]));
  }
  process(inputs){const input=inputs[0]?.[0];if(input)this.write(input);return true;}
}
registerProcessor('local-speech',Collector);
