const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const {
  createRendererServer,
  installBrowserGlobals,
  installHookDom,
} = require("../lib/rendererTestHarness");

function elements(node, found = []) {
  if (Array.isArray(node)) node.forEach((child) => elements(child, found));
  else if (node?.props) {
    found.push(node);
    elements(node.props.children, found);
  }
  return found;
}

function fakeStream(channelCount) {
  const track = {
    stops: 0,
    getSettings: () => ({ channelCount }),
    getCapabilities: () => ({ channelCount: { max: channelCount } }),
    addEventListener() {},
    removeEventListener() {},
    stop() {
      this.stops += 1;
    },
  };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

class FakeAudioContext {
  constructor() {
    this.state = "running";
    this.sampleRate = 48000;
    this.closed = 0;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.closed += 1;
    return Promise.resolve();
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createChannelSplitter() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 2048,
      connect() {},
      disconnect() {},
      getFloatTimeDomainData() {},
    };
  }
}

const SCARLETT = { kind: "audioinput", deviceId: "scarlett", label: "Scarlett 2i2 USB" };

async function mount(t, props, { devices = [SCARLETT], channels = 2 } = {}) {
  const calls = [];
  const streams = [];
  const mediaDevices = {
    enumerateDevices: async () => devices,
    getUserMedia: async (constraints) => {
      calls.push(constraints);
      const stream = fakeStream(channels);
      streams.push(stream);
      return stream;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  installBrowserGlobals(t, {
    window: { electronAPI: { getSystemDefaultMicrophone: async () => null } },
    globals: { navigator: { mediaDevices }, AudioContext: FakeAudioContext },
  });
  const container = installHookDom(t);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-microphone-input-channel-settings-test-",
    noExternal: ["react-i18next"],
    mockModules: {
      "react-i18next": "const t=(key)=>key; export function useTranslation(){return {t};}",
      "/stores/settingsStore": "export const MIC_WARM_HOLD_CHOICES = [0, 10, 60, 900];",
    },
  });
  const { MicrophoneSettings } = await vite.ssrLoadModule("/components/ui/MicrophoneSettings.tsx");

  const state = { tree: null };
  const fullProps = {
    microphoneSelectionMode: "system",
    selectedMicDeviceId: "",
    selectedMicDeviceLabel: "",
    micWarmHoldSeconds: 0,
    micInputChannel: -1,
    onSelectionModeChange() {},
    onDeviceSelect() {},
    onMicWarmHoldSecondsChange() {},
    onMicInputChannelChange() {},
    ...props,
  };
  function Harness() {
    state.tree = MicrophoneSettings(fullProps);
    return null;
  }
  const root = createRoot(container);
  await React.act(async () => root.render(React.createElement(Harness)));

  const act = (run) => React.act(async () => run?.());
  const find = (predicate) => elements(state.tree).find(predicate);
  const channelSelect = () =>
    find((node) => node.props?.["aria-label"] === "microphoneSettings.inputChannel.label");
  const channelOptions = () =>
    elements(channelSelect().props.children)
      .filter((node) => node.props?.value !== undefined)
      .map((node) => node.props.value);
  const testMicToggle = () =>
    find(
      (node) =>
        node.props?.ariaLabel === "microphoneSettings.testMic.label" &&
        typeof node.props.onChange === "function"
    );
  return {
    state,
    calls,
    streams,
    act,
    find,
    channelSelect,
    channelOptions,
    testMicToggle,
    async unmount() {
      await React.act(async () => root.unmount());
    },
  };
}

test("the channel row offers the mix and two inputs, and reports the pick", async (t) => {
  const picks = [];
  const view = await mount(t, { onMicInputChannelChange: (channel) => picks.push(channel) });

  assert.deepEqual(view.channelOptions(), ["-1", "0", "1"]);
  assert.equal(view.channelSelect().props.value, "-1");

  view.channelSelect().props.onChange({ target: { value: "1" } });
  assert.deepEqual(picks, [1]);

  await view.unmount();
});

test("a stereo device's channels come from what it reports once it is opened", async (t) => {
  const view = await mount(
    t,
    {
      microphoneSelectionMode: "specific",
      selectedMicDeviceId: "scarlett",
      selectedMicDeviceLabel: "Scarlett 2i2 USB",
      micInputChannel: 1,
    },
    { channels: 4 }
  );

  assert.deepEqual(view.channelOptions(), ["-1", "0", "1"]);

  await view.act(() => view.testMicToggle().props.onChange(true));
  await view.act();

  assert.equal(view.calls.length, 1);
  const audio = view.calls[0].audio;
  assert.deepEqual(audio.deviceId, { exact: "scarlett" });
  assert.deepEqual(audio.channelCount, { ideal: 8 });
  assert.equal(audio.echoCancellation, false);
  assert.equal(audio.autoGainControl, false);
  assert.deepEqual(view.channelOptions(), ["-1", "0", "1", "2", "3"]);

  await view.unmount();
  assert.equal(view.streams[0].track.stops, 1, "leaving the panel releases the meter's mic");
});

test("Test Microphone listens to the system default when no device is pinned", async (t) => {
  const view = await mount(t, { microphoneSelectionMode: "system", micInputChannel: -1 });

  await view.act(() => view.testMicToggle().props.onChange(true));
  await view.act();

  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].audio.deviceId, undefined);
  assert.deepEqual(view.calls[0].audio.channelCount, { ideal: 8 });

  await view.unmount();
});
