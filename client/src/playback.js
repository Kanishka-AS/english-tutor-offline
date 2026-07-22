// Schedules incoming PCM16 audio chunks for gap-free playback using the
// Web Audio API. Each chunk becomes its own AudioBuffer/BufferSource,
// scheduled to start exactly when the previous chunk ends, so there are
// no clicks/gaps between TTS frames arriving over the WebSocket.

export class PlaybackQueue {
  constructor(audioCtx) {
    this.ctx = audioCtx;
    this.nextStartTime = 0;
    this.activeSources = [];
  }

  // pcmBytes: Uint8Array of little-endian PCM16 samples (mono)
  push(pcmBytes, sampleRate) {
    const int16 = new Int16Array(
      pcmBytes.buffer,
      pcmBytes.byteOffset,
      pcmBytes.byteLength / 2
    );
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
    }

    // AudioBuffer can be created at any sample rate; the browser
    // automatically resamples during playback to match the
    // AudioContext's native rate.
    const buffer = this.ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);

    const now = this.ctx.currentTime;
    const startAt = Math.max(now, this.nextStartTime);
    source.start(startAt);
    this.nextStartTime = startAt + buffer.duration;

    this.activeSources.push(source);
    source.onended = () => {
      const idx = this.activeSources.indexOf(source);
      if (idx !== -1) this.activeSources.splice(idx, 1);
    };
  }

  // Call on InterruptionFrame / barge-in / disconnect: stop anything
  // queued or playing and reset the schedule.
  reset() {
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch (e) {
        /* already stopped */
      }
    }
    this.activeSources = [];
    this.nextStartTime = this.ctx.currentTime;
  }
}
