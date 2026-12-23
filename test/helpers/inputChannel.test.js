const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/inputChannel.js");

function fakeTrack(channelCount) {
  const listeners = new Map();
  return {
    kind: "audio",
    stops: 0,
    listeners,
    getSettings: () => ({ channelCount }),
    stop() {
      this.stops += 1;
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };
}

function fakeStream(channelCount) {
  const audioTrack = fakeTrack(channelCount);
  return {
    track: audioTrack,
    getTracks: () => [audioTrack],
    getAudioTracks: () => [audioTrack],
  };
}

function fakeAudioContext() {
  const created = { contexts: [], nodes: [], closed: 0 };
  class FakeNode {
    constructor(kind) {
      this.kind = kind;
      this.connections = [];
    }
    connect(dest, output = 0, input = 0) {
      this.connections.push({ dest, output, input });
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = 48000;
      created.contexts.push(this);
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      created.closed += 1;
      return Promise.resolve();
    }
    createMediaStreamSource(source) {
      const node = new FakeNode("source");
      node.source = source;
      created.nodes.push(node);
      created.source = node;
      return node;
    }
    createChannelSplitter(channels) {
      const node = new FakeNode("splitter");
      node.channels = channels;
      created.nodes.push(node);
      created.splitter = node;
      return node;
    }
    createChannelMerger(inputs) {
      const node = new FakeNode("merger");
      node.inputs = inputs;
      created.nodes.push(node);
      created.merger = node;
      return node;
    }
    createMediaStreamDestination() {
      const node = new FakeNode("destination");
      const destTrack = fakeTrack(2);
      node.stream = { getTracks: () => [destTrack], getAudioTracks: () => [destTrack] };
      created.nodes.push(node);
      created.destination = node;
      created.destinationTrack = destTrack;
      return node;
    }
    createAnalyser() {
      const node = new FakeNode("analyser");
      node.fftSize = 2048;
      created.nodes.push(node);
      created.analyser = node;
      return node;
    }
  }
  return { FakeAudioContext, created };
}

test("a stored channel is an input index or the mix", async () => {
  const { MIC_INPUT_CHANNEL_MIX, snapMicInputChannel } = await load();
  assert.equal(MIC_INPUT_CHANNEL_MIX, -1);
  assert.equal(snapMicInputChannel(-1), -1);
  assert.equal(snapMicInputChannel(-9), -1);
  assert.equal(snapMicInputChannel(0), 0);
  assert.equal(snapMicInputChannel("1"), 1);
  assert.equal(snapMicInputChannel(2.9), 2);
  assert.equal(snapMicInputChannel(""), -1);
  assert.equal(snapMicInputChannel("abc"), -1);
  assert.equal(snapMicInputChannel(undefined), -1);
  assert.equal(snapMicInputChannel(null), -1);
});

test("devices offer two inputs and widen with what they report", async () => {
  const { inputChannelCountFor } = await load();
  assert.equal(inputChannelCountFor(0), 2);
  assert.equal(inputChannelCountFor(1), 2);
  assert.equal(inputChannelCountFor(2), 2);
  assert.equal(inputChannelCountFor(4), 4);
  assert.equal(inputChannelCountFor("8"), 8);
  assert.equal(inputChannelCountFor(undefined), 2);
});

test("a capture stream must carry enough channels for the pinned input", async () => {
  const { captureChannelCount } = await load();
  assert.equal(captureChannelCount(-1), 2);
  assert.equal(captureChannelCount(0), 2);
  assert.equal(captureChannelCount(1), 2);
  assert.equal(captureChannelCount(2), 3);
  assert.equal(captureChannelCount(5), 6);
});

test("an unreported channel count reads as mono, which keeps selection off", async () => {
  const { streamChannelCount } = await load();
  assert.equal(streamChannelCount(fakeStream(2)), 2);
  assert.equal(streamChannelCount(fakeStream(1)), 1);
  assert.equal(streamChannelCount(fakeStream(undefined)), 1);
  assert.equal(streamChannelCount({ getAudioTracks: () => [] }), 1);
});

test("no pinned input, a mono device, or an absent input leaves the stream alone", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const stereo = fakeStream(2);
  assert.equal(attachInputChannel(stereo, -1, { AudioContext: FakeAudioContext }), stereo);
  const mono = fakeStream(1);
  assert.equal(attachInputChannel(mono, 0, { AudioContext: FakeAudioContext }), mono);
  assert.equal(attachInputChannel(stereo, 2, { AudioContext: FakeAudioContext }), stereo);
  assert.equal(created.contexts.length, 0);
});

test("input 2 of a stereo device lands on both channels of the derived stream", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const raw = fakeStream(2);
  const derived = attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });

  assert.notEqual(derived, raw);
  assert.equal(created.contexts.length, 1);
  assert.equal(created.source.source, raw);
  assert.equal(created.splitter.channels, 2);
  assert.deepEqual(
    created.splitter.connections.map((c) => [c.dest.kind, c.output, c.input]),
    [
      ["merger", 1, 0],
      ["merger", 1, 1],
    ]
  );
  assert.equal(created.merger.connections[0].dest, created.destination);
  assert.equal(derived, created.destination.stream);
});

test("input 1 is isolated the same way", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  attachInputChannel(fakeStream(2), 0, { AudioContext: FakeAudioContext });
  assert.deepEqual(
    created.splitter.connections.map((c) => c.output),
    [0, 0]
  );
});

test("one graph is shared by every consumer of a recording's stream", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const raw = fakeStream(2);
  const first = attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });
  const second = attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });
  assert.equal(second, first);
  assert.equal(created.contexts.length, 1);
});

test("stopping the device stream stops the derived one and closes the graph", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const raw = fakeStream(2);
  attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });

  raw.track.stop();
  assert.equal(raw.track.stops, 1);
  assert.equal(created.destinationTrack.stops, 1);
  assert.equal(created.closed, 1);
  assert.equal(created.source.disconnected, true);
});

test("stopping the derived stream also stops the device tracks", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const raw = fakeStream(2);
  const derived = attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });

  derived.getTracks()[0].stop();
  assert.equal(raw.track.stops, 1);
  assert.equal(created.destinationTrack.stops, 1);
  assert.equal(created.closed, 1);
});

test("an unplugged device releases the graph", async () => {
  const { attachInputChannel } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();
  const raw = fakeStream(2);
  attachInputChannel(raw, 1, { AudioContext: FakeAudioContext });

  raw.track.listeners.get("ended")();
  assert.equal(created.closed, 1);
  assert.equal(created.destinationTrack.stops, 1);
});

test("without Web Audio, or when its graph fails, the device stream is used as is", async () => {
  const { attachInputChannel } = await load();
  const raw = fakeStream(2);
  assert.equal(attachInputChannel(raw, 1, { AudioContext: undefined }), raw);
  class BrokenAudioContext {
    constructor() {
      throw new Error("no audio device");
    }
  }
  assert.equal(attachInputChannel(raw, 1, { AudioContext: BrokenAudioContext }), raw);
});

test("the test meter reads the pinned input and the down-mix otherwise", async () => {
  const { createInputChannelMeter } = await load();
  const { FakeAudioContext, created } = fakeAudioContext();

  const mixed = createInputChannelMeter(fakeStream(2), -1, { AudioContext: FakeAudioContext });
  assert.equal(created.source.connections[0].dest, created.analyser);
  assert.equal(created.splitter, undefined);
  mixed.dispose();
  assert.equal(created.closed, 1);

  const { FakeAudioContext: SecondContext, created: second } = fakeAudioContext();
  const pinned = createInputChannelMeter(fakeStream(2), 1, { AudioContext: SecondContext });
  assert.equal(second.splitter.channels, 2);
  assert.deepEqual(
    second.splitter.connections.map((c) => [c.dest.kind, c.output, c.input]),
    [["analyser", 1, 0]]
  );
  assert.equal(pinned.analyser, second.analyser);
  assert.equal(pinned.sampleRate, 48000);
});
