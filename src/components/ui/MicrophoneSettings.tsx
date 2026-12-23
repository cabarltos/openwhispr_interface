import React, { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SETTINGS_SELECT_CLASS, SettingsPanelRow, SettingsRow } from "./SettingsSection";
import { Button } from "./button";
import { Toggle } from "./toggle";
import { RefreshCw } from "../icons";
import { isBuiltInMicrophone } from "../../utils/audioDeviceUtils";
import {
  CHROMIUM_ALIAS_DEVICE_IDS,
  resolveSystemDefaultMicDevice,
  TRANSCRIPTION_AUDIO_CONSTRAINTS,
} from "../../helpers/microphoneSelection";
import { resolveMicDeviceSelection } from "../../helpers/micDeviceSelection";
import {
  captureChannelCount,
  createInputChannelMeter,
  inputChannelCountFor,
  MIC_INPUT_CHANNEL_MIX,
  snapMicInputChannel,
  streamChannelCount,
} from "../../helpers/inputChannel";
import { analyserRms, rmsToDbfs, rmsToPercent } from "../../utils/audioLevel";
import { MIC_WARM_HOLD_CHOICES } from "../../stores/settingsStore";

// Enough channels to see every input a desktop interface offers. The device
// clamps it to the channels it has.
const INPUT_CHANNEL_PROBE_COUNT = 8;

interface AudioDevice {
  kind: "audioinput";
  deviceId: string;
  label: string;
  isBuiltIn: boolean;
}

interface MicrophoneSettingsProps {
  microphoneSelectionMode: "system" | "built-in" | "specific";
  selectedMicDeviceId: string;
  selectedMicDeviceLabel: string;
  micWarmHoldSeconds: number;
  /** -1 mixes the device's inputs; 0 is Input 1, 1 is Input 2, and so on. */
  micInputChannel: number;
  onSelectionModeChange: (mode: "system" | "built-in" | "specific") => void;
  onDeviceSelect: (deviceId: string, label: string) => void;
  onMicWarmHoldSecondsChange: (seconds: number) => void;
  onMicInputChannelChange: (channel: number) => void;
  onOpenPermissions?: () => void;
}

type InputChannelMeter = ReturnType<typeof createInputChannelMeter>;

export const MicrophoneSettings: React.FC<MicrophoneSettingsProps> = ({
  microphoneSelectionMode,
  selectedMicDeviceId,
  selectedMicDeviceLabel,
  micWarmHoldSeconds,
  micInputChannel,
  onSelectionModeChange,
  onDeviceSelect,
  onMicWarmHoldSecondsChange,
  onMicInputChannelChange,
  onOpenPermissions,
}) => {
  const { t } = useTranslation();
  const inputLabelId = React.useId();
  const channelId = React.useId();
  const warmHoldId = React.useId();
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [systemDefaultLabel, setSystemDefaultLabel] = useState("");
  const [systemDefaultDeviceId, setSystemDefaultDeviceId] = useState("");
  // Channels each device reported when it was opened, keyed by deviceId.
  const [channelCounts, setChannelCounts] = useState<Record<string, number>>({});
  const [testMicEnabled, setTestMicEnabled] = useState(false);
  const [testMicError, setTestMicError] = useState<string | null>(null);
  const levelBarRef = useRef<HTMLDivElement | null>(null);
  const peakRef = useRef<HTMLDivElement | null>(null);
  const levelTextRef = useRef<HTMLSpanElement | null>(null);
  const loadRequest = useRef(0);
  const selectionRef = useRef({
    selectedMicDeviceId,
    selectedMicDeviceLabel,
    onDeviceSelect,
  });
  selectionRef.current = {
    selectedMicDeviceId,
    selectedMicDeviceLabel,
    onDeviceSelect,
  };

  const loadDevices = useCallback(async () => {
    const request = ++loadRequest.current;
    setIsLoading(true);
    setError(null);

    try {
      // Acquiring the mic just to read labels interrupts other audio (pauses
      // music on macOS), so only do it when labels or real device IDs are missing.
      let allDevices = await navigator.mediaDevices.enumerateDevices();
      if (request !== loadRequest.current) return;
      const hasLabeledDevice = allDevices.some(
        (d) => d.kind === "audioinput" && Boolean(d.deviceId) && Boolean(d.label)
      );
      if (!hasLabeledDevice) {
        const access = await window.electronAPI?.requestMicrophoneAccess?.();
        if (request !== loadRequest.current) return;
        if (access?.granted === false) {
          setError(t("microphoneSettings.errors.unableToAccess"));
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        if (request !== loadRequest.current) return;
        allDevices = await navigator.mediaDevices.enumerateDevices();
      }

      const audioInputs = allDevices
        .filter((d) => d.kind === "audioinput")
        .map((d) => ({
          kind: "audioinput" as const,
          deviceId: d.deviceId,
          label: d.label || `Microphone ${d.deviceId.slice(0, 8)}`,
          isBuiltIn: isBuiltInMicrophone(d.label),
        }));

      if (request !== loadRequest.current) return;
      setDevices(audioInputs);
      const nativeDefault = await window.electronAPI?.getSystemDefaultMicrophone?.();
      if (request !== loadRequest.current) return;
      const resolvedDefault = resolveSystemDefaultMicDevice(audioInputs, nativeDefault);
      setSystemDefaultLabel(nativeDefault?.name || resolvedDefault.device?.label || "");
      setSystemDefaultDeviceId(resolvedDefault.device?.deviceId || "");
      const {
        selectedMicDeviceId: currentId,
        selectedMicDeviceLabel: currentLabel,
        onDeviceSelect: selectDevice,
      } = selectionRef.current;
      const resolvedSelection = resolveMicDeviceSelection(audioInputs, currentId, currentLabel);
      if (
        resolvedSelection.device &&
        resolvedSelection.device.deviceId &&
        !CHROMIUM_ALIAS_DEVICE_IDS.has(resolvedSelection.device.deviceId) &&
        (resolvedSelection.status === "remapped" || !currentLabel)
      ) {
        selectDevice(resolvedSelection.device.deviceId, resolvedSelection.device.label);
      }
    } catch {
      if (request === loadRequest.current) setError(t("microphoneSettings.errors.unableToAccess"));
    } finally {
      if (request === loadRequest.current) setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadDevices();

    const handleDeviceChange = () => loadDevices();
    navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);

    const requests = loadRequest;
    return () => {
      requests.current++;
      navigator.mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [loadDevices]);

  const selectableDevices = devices.filter(
    (device) => Boolean(device.deviceId) && !CHROMIUM_ALIAS_DEVICE_IDS.has(device.deviceId)
  );
  const builtInDevice = selectableDevices.find((d) => d.isBuiltIn);
  const hasValidSpecificId =
    Boolean(selectedMicDeviceId) && !CHROMIUM_ALIAS_DEVICE_IDS.has(selectedMicDeviceId);

  useEffect(() => {
    if (microphoneSelectionMode === "specific" && !hasValidSpecificId) {
      onSelectionModeChange("system");
    }
  }, [microphoneSelectionMode, hasValidSpecificId, onSelectionModeChange]);

  const builtInSuffix = t("microphoneSettings.builtIn");
  const hasBuiltInLabel = (label: string) =>
    /\s*\(built[ -]?in\)\s*$/i.test(label) ||
    (builtInSuffix.length > 0 && label.trimEnd().endsWith(builtInSuffix));
  const selectorValue =
    microphoneSelectionMode === "system" ||
    (microphoneSelectionMode === "specific" && !hasValidSpecificId)
      ? "__system__"
      : microphoneSelectionMode === "built-in"
        ? "__built-in__"
        : selectedMicDeviceId;

  const activeDevice =
    microphoneSelectionMode === "specific" && hasValidSpecificId
      ? selectableDevices.find((device) => device.deviceId === selectedMicDeviceId)
      : undefined;
  const isDisconnectedSpecific =
    microphoneSelectionMode === "specific" &&
    hasValidSpecificId &&
    !activeDevice &&
    devices.length > 0;
  const resolvedDeviceName =
    microphoneSelectionMode === "system" ||
    (microphoneSelectionMode === "specific" && !hasValidSpecificId)
      ? systemDefaultLabel
      : microphoneSelectionMode === "built-in"
        ? builtInDevice?.label || ""
        : activeDevice?.label || "";

  // The device dictation would open for this selection, so the channel list and
  // the test meter describe the same stream a recording gets.
  const captureDeviceId =
    selectorValue === "__system__"
      ? systemDefaultDeviceId
      : selectorValue === "__built-in__"
        ? builtInDevice?.deviceId || ""
        : selectedMicDeviceId;
  const channelKey = captureDeviceId || "__default__";
  const channelValue = snapMicInputChannel(micInputChannel);
  const detectedChannels = channelCounts[channelKey] ?? 0;
  // Two inputs are always offered (the standard stereo interface); a device
  // reporting more widens the list, and a saved choice stays selectable so the
  // row never contradicts itself.
  const channelOptionCount = Math.max(inputChannelCountFor(detectedChannels), channelValue + 1);
  const channelUnavailable =
    channelValue >= 0 && detectedChannels > 0 && channelValue >= detectedChannels;

  const micDescription = error ? (
    <span className="text-red">{error}</span>
  ) : isDisconnectedSpecific ? (
    <span className="text-amber">
      {t("microphoneSettings.disconnectedDevice", {
        device: selectedMicDeviceLabel || t("microphoneSettings.unknownDevice"),
      })}
    </span>
  ) : resolvedDeviceName ? (
    t("microphoneSettings.using", { device: resolvedDeviceName })
  ) : (
    t("microphoneSettings.helpText")
  );

  const channelLabel =
    channelValue === MIC_INPUT_CHANNEL_MIX
      ? t("microphoneSettings.inputChannel.mix")
      : t("microphoneSettings.inputChannel.option", { number: channelValue + 1 });

  useEffect(() => {
    if (!testMicEnabled) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let track: MediaStreamTrack | null = null;
    let meter: InputChannelMeter | null = null;
    let raf = 0;
    setTestMicError(null);

    const resetMeter = () => {
      if (levelBarRef.current) levelBarRef.current.style.width = "0%";
      if (peakRef.current) peakRef.current.style.left = "0%";
      if (levelTextRef.current) levelTextRef.current.textContent = "-∞ dB";
    };

    const onTrackEnded = () => {
      if (cancelled) return;
      setTestMicError(t("microphoneSettings.testMic.errors.deviceLost"));
      setTestMicEnabled(false);
    };

    // Same constraints as a recording, with room for every input the device
    // offers, so the meter reads the stream dictation would capture.
    const audio: MediaTrackConstraints = {
      ...TRANSCRIPTION_AUDIO_CONSTRAINTS,
      channelCount: {
        ideal: Math.max(captureChannelCount(channelValue), INPUT_CHANNEL_PROBE_COUNT),
      },
    };
    if (captureDeviceId) audio.deviceId = { exact: captureDeviceId };

    const openStream = async (): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio });
      } catch (openError) {
        // A pinned device that went away falls back to the default, as dictation does.
        const name = (openError as DOMException)?.name;
        const { deviceId: _pinnedDeviceId, ...unpinned } = audio;
        if (captureDeviceId && (name === "OverconstrainedError" || name === "NotFoundError")) {
          return navigator.mediaDevices.getUserMedia({ audio: unpinned });
        }
        throw openError;
      }
    };

    (async () => {
      try {
        const opened = await openStream();
        if (cancelled) {
          opened.getTracks().forEach((openedTrack) => openedTrack.stop());
          return;
        }
        stream = opened;
        track = opened.getAudioTracks()[0] ?? null;
        track?.addEventListener("ended", onTrackEnded);
        const reported = Math.max(
          streamChannelCount(opened),
          Number(track?.getCapabilities?.().channelCount?.max) || 0
        );
        if (reported > 0) {
          setChannelCounts((previous) =>
            previous[channelKey] === reported ? previous : { ...previous, [channelKey]: reported }
          );
        }

        meter = createInputChannelMeter(opened, channelValue);
        const levelBuffer = { current: null as Float32Array<ArrayBuffer> | null };
        let peak = 0;
        const tick = () => {
          if (cancelled || !meter) return;
          const rms = analyserRms(meter.analyser, levelBuffer, { sampleRate: meter.sampleRate });
          const percent = rmsToPercent(rms);
          if (levelBarRef.current) levelBarRef.current.style.width = `${percent.toFixed(1)}%`;
          peak = Math.max(percent, peak - 0.9);
          if (peakRef.current) peakRef.current.style.left = `${Math.min(peak, 100).toFixed(1)}%`;
          const db = rmsToDbfs(rms);
          if (levelTextRef.current) {
            levelTextRef.current.textContent = Number.isFinite(db)
              ? `${Math.round(db)} dB`
              : "-∞ dB";
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch {
        if (cancelled) return;
        setTestMicError(t("microphoneSettings.errors.unableToAccess"));
        setTestMicEnabled(false);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      track?.removeEventListener("ended", onTrackEnded);
      meter?.dispose();
      stream?.getTracks().forEach((openedTrack) => openedTrack.stop());
      resetMeter();
    };
  }, [testMicEnabled, captureDeviceId, channelKey, channelValue, t]);

  return (
    <>
      <SettingsPanelRow>
        <div className="space-y-2">
          <SettingsRow
            label={t("microphoneSettings.inputDevice")}
            labelId={inputLabelId}
            description={micDescription}
          >
            <div className="flex items-center gap-1.5">
              {error ? (
                onOpenPermissions && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onOpenPermissions}
                    className="h-7 text-xs"
                  >
                    {t("settingsPage.general.dictation.openPermissions")}
                  </Button>
                )
              ) : (
                <select
                  aria-labelledby={inputLabelId}
                  className={`${SETTINGS_SELECT_CLASS} max-w-64`}
                  value={selectorValue}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "__system__") {
                      onSelectionModeChange("system");
                      return;
                    }
                    if (value === "__built-in__") {
                      onSelectionModeChange("built-in");
                      return;
                    }
                    const device = selectableDevices.find(
                      (candidate) => candidate.deviceId === value
                    );
                    if (!device) return;
                    onDeviceSelect(value, device.label);
                    onSelectionModeChange("specific");
                  }}
                >
                  <option value="__system__">{t("microphoneSettings.systemDefault")}</option>
                  <option value="__built-in__">
                    {t("microphoneSettings.preferBuiltIn.label")}
                  </option>
                  {microphoneSelectionMode === "specific" &&
                    hasValidSpecificId &&
                    !selectableDevices.some((device) => device.deviceId === selectorValue) && (
                      <option value={selectorValue} disabled>
                        {selectedMicDeviceLabel || t("microphoneSettings.unknownDevice")}
                      </option>
                    )}
                  {selectableDevices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label}
                      {device.isBuiltIn && !hasBuiltInLabel(device.label)
                        ? ` ${builtInSuffix}`
                        : ""}
                    </option>
                  ))}
                </select>
              )}
              <Button
                type="button"
                aria-label={t("common.refresh")}
                variant="outline"
                size="icon"
                onClick={loadDevices}
                disabled={isLoading}
                className="h-7 w-7 shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </SettingsRow>

          {microphoneSelectionMode === "built-in" &&
            !error &&
            !builtInDevice &&
            selectableDevices.length > 0 && (
              <div className="p-2.5 bg-amber-solid/10 dark:bg-amber-solid/20 border border-amber-solid/30 rounded-md">
                <p className="text-xs text-amber">{t("microphoneSettings.noBuiltInDetected")}</p>
              </div>
            )}
        </div>
      </SettingsPanelRow>

      <SettingsPanelRow>
        <div className="space-y-2">
          <SettingsRow
            label={t("microphoneSettings.inputChannel.label")}
            htmlFor={channelId}
            description={
              channelUnavailable ? (
                <span className="text-amber">
                  {t("microphoneSettings.inputChannel.unavailable", {
                    number: channelValue + 1,
                  })}
                </span>
              ) : (
                t("microphoneSettings.inputChannel.helpText")
              )
            }
          >
            <select
              id={channelId}
              className={`${SETTINGS_SELECT_CLASS} w-44`}
              aria-label={t("microphoneSettings.inputChannel.label")}
              value={String(channelValue)}
              onChange={(event) => onMicInputChannelChange(Number(event.target.value))}
            >
              <option value={String(MIC_INPUT_CHANNEL_MIX)}>
                {t("microphoneSettings.inputChannel.mix")}
              </option>
              {Array.from({ length: channelOptionCount }, (_, index) => (
                <option key={index} value={String(index)}>
                  {t("microphoneSettings.inputChannel.option", { number: index + 1 })}
                </option>
              ))}
            </select>
          </SettingsRow>
        </div>
      </SettingsPanelRow>

      <SettingsPanelRow>
        <div className="space-y-2.5">
          <SettingsRow
            label={t("microphoneSettings.testMic.label")}
            description={
              testMicError ? (
                <span className="text-red">{testMicError}</span>
              ) : testMicEnabled ? (
                t("microphoneSettings.testMic.listening", {
                  input: channelLabel,
                  device: resolvedDeviceName || t("microphoneSettings.systemDefault"),
                })
              ) : (
                t("microphoneSettings.testMic.description")
              )
            }
          >
            <Toggle
              ariaLabel={t("microphoneSettings.testMic.label")}
              checked={testMicEnabled}
              onChange={(checked) => setTestMicEnabled(checked)}
            />
          </SettingsRow>
          {testMicEnabled && (
            <div className="space-y-1">
              <div
                className="relative h-2 w-full overflow-hidden rounded-full bg-surface-secondary"
                aria-hidden="true"
              >
                <div
                  ref={levelBarRef}
                  className="h-full w-0 rounded-full bg-brand-solid transition-[width] duration-75 ease-out"
                />
                <div
                  ref={peakRef}
                  className="absolute top-0 h-full w-px bg-primary/60"
                  style={{ left: "0%" }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-secondary">
                <span>{t("microphoneSettings.testMic.level")}</span>
                <span ref={levelTextRef} className="tabular-nums">
                  -∞ dB
                </span>
              </div>
            </div>
          )}
        </div>
      </SettingsPanelRow>

      <SettingsPanelRow>
        <div className="space-y-2">
          <SettingsRow
            label={t("microphoneSettings.warmHold.label")}
            htmlFor={warmHoldId}
            description={t("microphoneSettings.warmHold.description")}
          >
            <select
              id={warmHoldId}
              className={`${SETTINGS_SELECT_CLASS} w-36`}
              aria-label={t("microphoneSettings.warmHold.label")}
              value={micWarmHoldSeconds}
              onChange={(event) => onMicWarmHoldSecondsChange(Number(event.target.value))}
            >
              {MIC_WARM_HOLD_CHOICES.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {t(`microphoneSettings.warmHold.options.${seconds}`)}
                </option>
              ))}
            </select>
          </SettingsRow>
          {micWarmHoldSeconds > 0 && (
            <p className="text-xs text-secondary">{t("microphoneSettings.warmHold.privacyNote")}</p>
          )}
        </div>
      </SettingsPanelRow>
    </>
  );
};

export default MicrophoneSettings;
