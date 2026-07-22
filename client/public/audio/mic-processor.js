// AudioWorkletProcessor: captures raw mic audio at the AudioContext's
// native sample rate, downsamples to 16kHz (to match WhisperSTTService's
// expected input rate), converts Float32 -> PCM16, and posts fixed-size
// chunks back to the main thread over the worklet MessagePort.
//
// This file must be served as a static, unbundled script because
// AudioWorklet.addModule() loads it directly in its own global scope -
// it is NOT run through Vite's module graph. It lives in /public/audio
// so it is copied byte-for-byte into dist/audio at build time.

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 320; // 20ms of audio at 16kHz

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // `sampleRate` is a global available inside AudioWorkletGlobalScope,
    // equal to the AudioContext's native sample rate (commonly 48000).
    this.inputSampleRate = sampleRate;
    this.ratio = this.inputSampleRate / TARGET_SAMPLE_RATE;
    this.pcmBuffer = [];
    this.active = true;

    this.port.onmessage = (event) => {
      if (event.data === "stop") {
        this.active = false;
      }
    };
  }

  process(inputs) {
    if (!this.active) {
      return false; // allow the node to be garbage collected
    }

    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }
    const channelData = input[0];
    if (!channelData || channelData.length === 0) {
      return true;
    }

    // Simple linear-step downsampling (nearest-neighbor on a fractional
    // stride). Good enough for 16kHz speech-to-text; not audiophile grade.
    for (let i = 0; i < channelData.length; i += this.ratio) {
      const idx = Math.floor(i);
      this.pcmBuffer.push(channelData[idx] || 0);
    }

    while (this.pcmBuffer.length >= CHUNK_SAMPLES) {
      const chunk = this.pcmBuffer.splice(0, CHUNK_SAMPLES);
      const int16 = new Int16Array(chunk.length);
      for (let j = 0; j < chunk.length; j++) {
        let s = Math.max(-1, Math.min(1, chunk[j]));
        int16[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      // Transfer the underlying buffer to avoid copying.
      this.port.postMessage(int16.buffer, [int16.buffer]);
    }

    return true;
  }
}

registerProcessor("mic-processor", MicProcessor);
