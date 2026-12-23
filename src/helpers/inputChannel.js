/**
 * Capture input channel selection for audio interfaces.
 *
 * A USB interface (a Scarlett 2i2, say) exposes its inputs as channels of one
 * capture stream: input 1 is channel 0, input 2 is channel 1. Dictation asks
 * Chromium for stereo and every consumer down-mixes to mono, so a mic on input
 * 2 arrives mixed with whatever input 1 carries at half level. Pinning an input
 * instead copies that channel onto both channels of a derived stream, so the
 * recorder and the PCM worklets hear it as the only signal.
 *
 * The device stream stays the app's capture stream: identity, health checks,
 * the warm-mic hold and mic recovery all read the real track (deviceId, label,
 * muted, ended), which a Web Audio destination track does not carry. The graph
 * hangs off that stream, and stopping either stream's tracks releases it, so
 * every existing teardown path (which only ever stops tracks) cleans up.
 */

/** No pin: both inputs mixed, the app's behaviour before this setting existed. */
export const MIC_INPUT_CHANNEL_MIX = -1;

/** A stored channel value: -1 for the mix, or a zero-based input index. */
export function snapMicInputChannel(value) {
  const blank = value == null || (typeof value === "string" && value.trim() === "");
  const parsed = typeof value === "number" ? value : blank ? NaN : Number(value);
  if (!Number.isFinite(parsed)) return MIC_INPUT_CHANNEL_MIX;
  const channel = Math.trunc(parsed);
  return channel >= 0 ? channel : MIC_INPUT_CHANNEL_MIX;
}

/**
 * How many inputs to offer for a device: two at minimum (the standard stereo
 * interface), more when the device reports more channels.
 */
export function inputChannelCountFor(reportedChannelCount) {
  const count = Number(reportedChannelCount);
  return Number.isFinite(count) && count > 2 ? Math.trunc(count) : 2;
}

/** The channel of a capture stream carrying `channelIndex` (Input 1 is 0). */
export function captureChannelCount(channelIndex) {
  const channel = snapMicInputChannel(channelIndex);
  return channel >= 1 ? channel + 1 : 2;
}

/**
 * Channels of a live capture stream, read from the track. Reported as 1 when
 * the browser does not say, which keeps selection off rather than routing a
 * mono device's empty second channel.
 */
export function streamChannelCount(stream) {
  const track = stream?.getAudioTracks?.()[0];
  const count = Number(track?.getSettings?.().channelCount);
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 1;
}

const graphs = new WeakMap();

/**
 * `stream` with `channelIndex` on both of its channels, or `stream` itself when
 * no input is pinned, the device has one channel, or the graph cannot be built.
 * The result is memoized per device stream: every consumer of one recording
 * shares a graph.
 */
export function attachInputChannel(stream, channelIndex, deps = {}) {
  const channel = snapMicInputChannel(channelIndex);
  if (!stream || channel === MIC_INPUT_CHANNEL_MIX) return stream;
  const existing = graphs.get(stream);
  if (existing) return existing.stream;

  const channels = streamChannelCount(stream);
  if (channels < 2 || channel >= channels) return stream;

  const AudioContextImpl = deps.AudioContext ?? globalThis.AudioContext;
  if (typeof AudioContextImpl !== "function") return stream;

  const rawTracks = stream.getTracks?.() ?? [];
  const nativeStops = new Map();
  let context = null;
  let derivedStream = null;
  const nodes = [];
  let released = false;

  const stoppedTracks = new Set();
  const stopNative = (track) => {
    if (stoppedTracks.has(track)) return;
    stoppedTracks.add(track);
    nativeStops.get(track)?.();
  };

  try {
    context = new AudioContextImpl();
    // Not awaited: resume() can hang when the output device is wedged.
    if (context.state === "suspended") context.resume?.()?.catch?.(() => {});
    const source = context.createMediaStreamSource(stream);
    const splitter = context.createChannelSplitter(channels);
    // Two outputs carrying the same input: the app needs a stereo stream (mono
    // WebM breaks silence detection on Linux/PipeWire, #472), and duplicating
    // leaves every downstream node's channel handling untouched.
    const merger = context.createChannelMerger(2);
    const destination = context.createMediaStreamDestination();
    source.connect(splitter);
    splitter.connect(merger, channel, 0);
    splitter.connect(merger, channel, 1);
    merger.connect(destination);
    nodes.push(source, splitter, merger, destination);
    derivedStream = destination.stream;
  } catch {
    context?.close?.().catch?.(() => {});
    return stream;
  }

  const derivedTracks = derivedStream.getTracks?.() ?? [];

  const release = () => {
    if (released) return;
    released = true;
    graphs.delete(stream);
    for (const node of nodes) {
      try {
        node.disconnect();
      } catch {}
    }
    context?.close?.().catch?.(() => {});
    derivedTracks.forEach(stopNative);
    rawTracks.forEach(stopNative);
  };

  // Either stream's teardown ends the recording this graph belongs to.
  for (const track of [...derivedTracks, ...rawTracks]) {
    if (nativeStops.has(track)) continue;
    const nativeStop = track.stop.bind(track);
    nativeStops.set(track, nativeStop);
    track.stop = () => {
      stopNative(track);
      release();
    };
  }
  // An unplugged device ends its track without anyone calling stop().
  for (const track of rawTracks) {
    track.addEventListener?.("ended", release, { once: true });
  }

  graphs.set(stream, { stream: derivedStream, release });
  return derivedStream;
}

/** Releases the graph built for `stream`, if one is still alive. */
export function releaseInputChannel(stream) {
  graphs.get(stream)?.release();
}

/**
 * Level meter for the settings panel: an analyser on `channelIndex` of
 * `stream`, or on the mono down-mix when no input is pinned (what dictation
 * hears then). The stream's own tracks belong to the caller.
 */
export function createInputChannelMeter(stream, channelIndex, deps = {}) {
  const AudioContextImpl = deps.AudioContext ?? globalThis.AudioContext;
  const context = new AudioContextImpl();
  if (context.state === "suspended") context.resume?.()?.catch?.(() => {});
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const channel = snapMicInputChannel(channelIndex);
  const channels = streamChannelCount(stream);
  const nodes = [source, analyser];
  if (channel >= 0 && channels >= 2 && channel < channels) {
    const splitter = context.createChannelSplitter(channels);
    source.connect(splitter);
    splitter.connect(analyser, channel, 0);
    nodes.push(splitter);
  } else {
    source.connect(analyser);
  }
  return {
    analyser,
    sampleRate: context.sampleRate,
    dispose() {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {}
      }
      context.close?.().catch?.(() => {});
    },
  };
}
