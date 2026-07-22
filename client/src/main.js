import { PipecatWSClient } from "./ws-client.js";
import { PlaybackQueue } from "./playback.js";

// -- UI elements -----------------------------------------------------
const connectBtn = document.getElementById("connect-btn");
const disconnectBtn = document.getElementById("disconnect-btn");
const connDot = document.getElementById("conn-dot");
const connLabel = document.getElementById("conn-label");
const micDot = document.getElementById("mic-dot");
const micLabel = document.getElementById("mic-label");
const userTranscriptEl = document.getElementById("user-transcript");
const botTranscriptEl = document.getElementById("bot-transcript");

// -- State -------------------------------------------------------------
let audioCtx = null;
let micStream = null;
let micNode = null;
let micSource = null;
let playbackQueue = null;
let client = null;

// Tracks the DOM line currently being updated for an in-progress
// (non-final) user transcription, so repeated partials update the same
// line instead of appending a new one each time.
let userPartialLine = null;

function setConnStatus(state) {
  // state: "disconnected" | "connecting" | "connected"
  connDot.className = "dot" + (state === "connected" ? " on" : state === "connecting" ? " busy" : "");
  connLabel.textContent =
    state === "connected" ? "Connected" : state === "connecting" ? "Connecting…" : "Disconnected";
  connectBtn.disabled = state !== "disconnected";
  disconnectBtn.disabled = state === "disconnected";
}

function setMicStatus(active) {
  micDot.className = "dot" + (active ? " on" : "");
  micLabel.textContent = active ? "Mic live" : "Mic idle";
}

function appendLine(container, text, { partial = false } = {}) {
  const div = document.createElement("div");
  div.className = "line" + (partial ? " partial" : "");
  div.textContent = text;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

// -- RTVI message handling ---------------------------------------------
// Pipecat's RTVIObserver auto-wraps transcription events as RTVI
// messages (label "rtvi-ai") rather than raw protobuf TranscriptionFrames,
// so this is where transcripts actually arrive on the wire. See:
// https://docs.pipecat.ai/client/rtvi-standard
function handleRtviMessage(payload) {
  if (!payload || typeof payload !== "object") return;

  switch (payload.type) {
    case "user-transcription": {
      // data: { text, final, timestamp, user_id }
      const { text, final } = payload.data || {};
      if (!text) break;

      if (final) {
        // Finalize: update the in-progress line if there is one, else append.
        if (userPartialLine) {
          userPartialLine.textContent = text;
          userPartialLine.className = "line";
          userPartialLine = null;
        } else {
          appendLine(userTranscriptEl, text);
        }
      } else {
        // Partial: update in place so the line doesn't jitter/duplicate.
        if (userPartialLine) {
          userPartialLine.textContent = text;
        } else {
          userPartialLine = appendLine(userTranscriptEl, text, { partial: true });
        }
      }
      break;
    }

    case "bot-output": {
      // Current standard (Pipecat >= 0.0.95). data: { text, spoken, aggregated_by }
      const { text } = payload.data || {};
      if (text) appendLine(botTranscriptEl, text);
      break;
    }

    case "bot-transcription": {
      // Deprecated fallback, in case the server is on an older pipecat version.
      const { text } = payload.data || {};
      if (text) appendLine(botTranscriptEl, text);
      break;
    }

    default:
      // bot-ready, user-started-speaking, metrics, etc. Not shown in the UI.
      console.log("RTVI message frame:", payload);
  }
}

// -- Mic capture (AudioWorklet) ---------------------------------------
async function startMic() {
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  await audioCtx.audioWorklet.addModule("/audio/mic-processor.js");
  micSource = audioCtx.createMediaStreamSource(micStream);
  micNode = new window.AudioWorkletNode(audioCtx, "mic-processor");

  micNode.port.onmessage = (event) => {
    const pcm16Buffer = event.data; // ArrayBuffer, 16kHz mono PCM16
    client.sendAudioFrame(pcm16Buffer, 16000, 1);
  };

  micSource.connect(micNode);
  // Not connecting micNode -> destination: we don't want to hear our
  // own mic locally, only send it over the wire.
  setMicStatus(true);
}

function stopMic() {
  if (micNode) {
    micNode.port.postMessage("stop");
    micNode.disconnect();
    micNode = null;
  }
  if (micSource) {
    micSource.disconnect();
    micSource = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  setMicStatus(false);
}

// -- Connect / disconnect ----------------------------------------------
async function handleConnect() {
  setConnStatus("connecting");
  userTranscriptEl.innerHTML = "";
  botTranscriptEl.innerHTML = "";
  userPartialLine = null;

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  playbackQueue = new PlaybackQueue(audioCtx);

  client = new PipecatWSClient({
    onOpen: async () => {
      try {
        await startMic();
        setConnStatus("connected");
      } catch (err) {
        console.error("Microphone access failed:", err);
        appendLine(userTranscriptEl, "[Microphone permission denied or unavailable]");
        setConnStatus("connected"); // still connected, just no mic
      }
    },
    onClose: () => {
      setConnStatus("disconnected");
      stopMic();
    },
    onError: (evt) => {
      console.error("WebSocket error:", evt);
    },
    onAudioFrame: (audioFrame) => {
      // audioFrame: { audio: Uint8Array, sample_rate, num_channels }
      const sr = audioFrame.sample_rate || 24000;
      playbackQueue.push(audioFrame.audio, sr);
    },
    onTextFrame: (textFrame) => {
      // Raw protobuf TextFrame - not used in this RTVI-based setup, kept
      // as a harmless no-op fallback.
      appendLine(botTranscriptEl, textFrame.text);
    },
    onTranscriptionFrame: (transcriptionFrame) => {
      // Raw protobuf TranscriptionFrame - not used in this RTVI-based
      // setup (see handleRtviMessage), kept as a harmless fallback.
      appendLine(userTranscriptEl, transcriptionFrame.text);
    },
    onMessageFrame: handleRtviMessage,
    onInterruption: () => {
      // Bot was interrupted (barge-in) - stop whatever's queued/playing.
      playbackQueue.reset();
      userPartialLine = null;
    }
  });

  try {
    await client.connect();
  } catch (err) {
    console.error("Failed to connect:", err);
    setConnStatus("disconnected");
  }
}

function handleDisconnect() {
  if (client) {
    client.disconnect();
    client = null;
  }
  stopMic();
  if (playbackQueue) {
    playbackQueue.reset();
    playbackQueue = null;
  }
  if (audioCtx) {
    audioCtx.close();
    audioCtx = null;
  }
  setConnStatus("disconnected");
  userPartialLine = null;
}

connectBtn.addEventListener("click", handleConnect);
disconnectBtn.addEventListener("click", handleDisconnect);

setConnStatus("disconnected");
setMicStatus(false);
