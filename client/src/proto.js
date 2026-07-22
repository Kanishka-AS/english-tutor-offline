// Loads the Pipecat Frame protobuf schema entirely in-memory.
//
// We deliberately do NOT fetch frames.proto over the network or via a
// bundler asset import that could fail offline. The schema text is
// embedded as a JS string and parsed synchronously with protobufjs'
// pure-JS parser (protobuf.parse). protobufjs itself has zero
// dependency on daily-js / WebRTC — verify with:
//
//   grep -R "daily" node_modules   (should return nothing)

import protobuf from "protobufjs";

// Keep this in sync with frames.proto / your installed pipecat-ai version.
const PROTO_SOURCE = `
syntax = "proto3";
package pipecat;

message TextFrame {
  uint64 id = 1;
  string name = 2;
  string text = 3;
}

message AudioRawFrame {
  uint64 id = 1;
  string name = 2;
  bytes audio = 3;
  uint32 sample_rate = 4;
  uint32 num_channels = 5;
  optional uint64 pts = 6;
}

message TranscriptionFrame {
  uint64 id = 1;
  string name = 2;
  string text = 3;
  string user_id = 4;
  string timestamp = 5;
}

message MessageFrame {
  string data = 1;
}

message InterruptionFrame {
  uint64 id = 1;
  string name = 2;
}

message Frame {
  oneof frame {
    TextFrame text = 1;
    AudioRawFrame audio = 2;
    TranscriptionFrame transcription = 3;
    MessageFrame message = 4;
    InterruptionFrame interruption = 5;
  }
}
`;

let cachedRoot = null;

export function getRoot() {
  if (!cachedRoot) {
    // keepCase: true -> keep snake_case field names (sample_rate, num_channels, ...)
    // exactly as the Python side expects, instead of protobufjs' default
    // camelCase conversion. Avoids sample_rate/sampleRate mismatches.
    const parsed = protobuf.parse(PROTO_SOURCE, { keepCase: true });
    cachedRoot = parsed.root;
  }
  return cachedRoot;
}

export function getFrameType() {
  return getRoot().lookupType("pipecat.Frame");
}
