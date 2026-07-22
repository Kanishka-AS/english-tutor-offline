import { getFrameType } from "./proto.js";

// ---------------------------------------------------------------------
// Matches bot.py, which uses pipecat.runner.run.main() (the Pipecat
// "development runner") via create_transport(runner_args, transport_params)
// with a "websocket" entry in transport_params. Per the runner's contract:
//
//   POST /start  body: {"transport": "websocket"}
//   -> { "wsUrl": "ws://localhost:7860/ws-client", "sessionId": "..." }
//
// Plain (non-telephony) WebSocket/browser clients connect at /ws-client.
// /ws is reserved for telephony providers (Twilio/Telnyx/Plivo) and is
// NOT what a browser client should use here.
// ---------------------------------------------------------------------
const START_URL = "http://localhost:7860/start";
const DEFAULT_WS_URL = "ws://localhost:7860/ws-client";

export class PipecatWSClient {
  constructor({ onOpen, onClose, onError, onAudioFrame, onTextFrame, onTranscriptionFrame, onMessageFrame, onInterruption } = {}) {
    this.ws = null;
    this.FrameType = getFrameType();

    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.onError = onError || (() => {});
    this.onAudioFrame = onAudioFrame || (() => {});
    this.onTextFrame = onTextFrame || (() => {});
    this.onTranscriptionFrame = onTranscriptionFrame || (() => {});
    this.onMessageFrame = onMessageFrame || (() => {});
    this.onInterruption = onInterruption || (() => {});
  }

  async connect() {
    // 1. Start the bot session. The development runner's /start endpoint
    // defaults "transport" to "webrtc" when the field is omitted, so it
    // MUST be sent explicitly as "websocket" to match the "websocket"
    // entry in bot.py's transport_params.
    let wsUrl = DEFAULT_WS_URL;
    try {
      const res = await fetch(START_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transport: "websocket" })
      });
      if (res.ok) {
        const data = await res.json();
        // Runner response shape: { "wsUrl": "ws://host:port/ws-client", "sessionId": "..." }
        wsUrl = data.wsUrl || wsUrl;
      } else {
        const bodyText = await res.text().catch(() => "");
        console.warn(`/start returned ${res.status}; falling back to default ws url. Body: ${bodyText}`);
      }
    } catch (err) {
      console.warn("Could not reach /start, falling back to default ws url:", err);
    }


    // 2. Open the raw WebSocket (no daily-js, no WebRTC transport).
    this.ws = new WebSocket(wsUrl);
    this.ws.binaryType = "arraybuffer";

    this.ws.onopen = () => {
      this.sendClientReady();
      this.onOpen();
    };
    this.ws.onclose = (evt) => this.onClose(evt);
    this.ws.onerror = (evt) => this.onError(evt);
    this.ws.onmessage = (evt) => this._handleMessage(evt);

    return new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener("error", (e) => reject(e), { once: true });
    });
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch (e) {
        /* noop */
      }
      this.ws = null;
    }
  }

  get isConnected() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  // -- RTVI handshake -----------------------------------------------
  // Triggers the backend's @rtvi.event_handler("on_client_ready") by
  // sending an RTVI "client-ready" message wrapped as a Pipecat
  // MessageFrame (serialized via ProtobufFrameSerializer's "message"
  // field -> pipecat.serializers.protobuf.MessageFrame).
  sendClientReady() {
    const payload = {
      label: "rtvi-ai",
      type: "client-ready",
      id: cryptoRandomId(),
      data: {
        version: "1.0.0",
        about: {
          library: "custom-offline-client",
          library_version: "1.0.0"
        }
      }
    };
    this.sendMessage(payload);
  }

  // Send an arbitrary RTVI-style JSON message as a MessageFrame.
  sendMessage(payloadObj) {
    if (!this.isConnected) return;
    const frame = this.FrameType.create({
      message: { data: JSON.stringify(payloadObj) }
    });
    const bytes = this.FrameType.encode(frame).finish();
    this.ws.send(bytes);
  }

  // -- Outgoing audio --------------------------------------------------
  // pcm16Buffer: ArrayBuffer of Int16 PCM samples, mono, 16kHz.
  sendAudioFrame(pcm16Buffer, sampleRate = 16000, numChannels = 1) {
    if (!this.isConnected) return;
    const frame = this.FrameType.create({
      audio: {
        audio: new Uint8Array(pcm16Buffer),
        sample_rate: sampleRate,
        num_channels: numChannels
      }
    });
    const bytes = this.FrameType.encode(frame).finish();
    this.ws.send(bytes);
  }

  // -- Incoming frames ---------------------------------------------------
  _handleMessage(evt) {
    if (!(evt.data instanceof ArrayBuffer)) {
      // Server should only send binary protobuf frames given
      // add_wav_header=False + ProtobufFrameSerializer, but guard anyway.
      return;
    }
    let decoded;
    try {
      const bytes = new Uint8Array(evt.data);
      decoded = this.FrameType.decode(bytes);
    } catch (err) {
      console.error("Failed to decode incoming Pipecat frame:", err);
      return;
    }

    if (decoded.audio) {
      this.onAudioFrame(decoded.audio); // { audio: Uint8Array, sample_rate, num_channels }
    } else if (decoded.text) {
      this.onTextFrame(decoded.text); // { text }
    } else if (decoded.transcription) {
      this.onTranscriptionFrame(decoded.transcription); // { text, user_id, timestamp }
    } else if (decoded.message) {
      let parsed = null;
      try {
        parsed = JSON.parse(decoded.message.data);
      } catch (e) {
        /* not JSON, pass raw */
      }
      this.onMessageFrame(parsed || decoded.message.data);
    } else if (decoded.interruption) {
      this.onInterruption();
    }
  }
}

function cryptoRandomId() {
  if (window.crypto && window.crypto.randomUUID) {
    return window.crypto.randomUUID();
  }
  return "id-" + Math.random().toString(36).slice(2);
}
