const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

let serverSeq = 0;

// A fresh module per call: the store registers its storage listener on the
// window that exists when it initializes, so a shared module would keep
// pointing at an earlier test's window.
async function startSettings(t, { initialStorage = {} } = {}) {
  const storageListeners = [];
  const { storage } = installBrowserGlobals(t, {
    initialStorage,
    window: {
      addEventListener(type, listener) {
        if (type === "storage") storageListeners.push(listener);
      },
      electronAPI: {
        getOpenAIKey: async () => "",
        setDictionary: async () => {},
        syncNotificationPreferences: async () => {},
      },
    },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: `openwhispr-mic-input-channel-settings-test-${++serverSeq}-`,
  });
  const { initializeSettings, useSettingsStore, getSettings } = await vite.ssrLoadModule(
    "/stores/settingsStore.ts"
  );
  await initializeSettings();
  return { storage, storageListeners, useSettingsStore, getSettings };
}

test("micInputChannel defaults to the mix", async (t) => {
  const { getSettings } = await startSettings(t);
  assert.equal(getSettings().micInputChannel, -1);
});

test("setMicInputChannel persists the pinned input and snaps the rest", async (t) => {
  const { storage, getSettings } = await startSettings(t);

  getSettings().setMicInputChannel(1);
  assert.equal(storage.getItem("micInputChannel"), "1");
  assert.equal(getSettings().micInputChannel, 1);

  getSettings().setMicInputChannel(-4);
  assert.equal(storage.getItem("micInputChannel"), "-1");
  assert.equal(getSettings().micInputChannel, -1);

  getSettings().setMicInputChannel(2.7);
  assert.equal(storage.getItem("micInputChannel"), "2");
  assert.equal(getSettings().micInputChannel, 2);
});

test("a saved input is read back on the next launch", async (t) => {
  const { getSettings } = await startSettings(t, { initialStorage: { micInputChannel: "2" } });
  assert.equal(getSettings().micInputChannel, 2);
});

test("a channel written by another window is snapped like the setter", async (t) => {
  const { storage, storageListeners, useSettingsStore } = await startSettings(t);
  assert.ok(storageListeners.length > 0, "the store listens for storage events");

  const send = (newValue) => {
    for (const listener of storageListeners) {
      listener({ key: "micInputChannel", newValue, storageArea: storage });
    }
  };

  send("3");
  assert.equal(useSettingsStore.getState().micInputChannel, 3);
  send("-5");
  assert.equal(useSettingsStore.getState().micInputChannel, -1);
  send("not a channel");
  assert.equal(useSettingsStore.getState().micInputChannel, -1);
});
