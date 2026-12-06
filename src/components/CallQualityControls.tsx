import type {
  ReceiveAudio,
  ReceivePreference,
  ReceiveVideo,
  SendAudio,
  SendFrameRate,
  SendQuality,
  SendResolution,
} from "../types";
import {
  receiveAudioOptions,
  receiveVideoOptions,
  sendAudioLevels,
  sendBytesPerHour,
  sendFrameRates,
  sendResolutions,
} from "../lib/callQuality";
import { formatBytes } from "../lib/storage";

/** The quality you send to everyone in a call. */
export function SendQualityPicker({
  value,
  onChange,
  legend = "What you send to others",
}: {
  value: SendQuality;
  onChange: (value: SendQuality) => void;
  legend?: string;
}) {
  const demanding = value.resolution === "1080p" || value.frameRate === 60;
  return (
    <fieldset className="quality-picker">
      <legend>{legend}</legend>
      <div className="quality-fields">
        <label>
          Resolution
          <select
            aria-label="Resolution"
            value={value.resolution}
            onChange={(e) =>
              onChange({ ...value, resolution: e.target.value as SendResolution })
            }
          >
            {Object.entries(sendResolutions).map(([key, option]) => (
              <option key={key} value={key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Frame rate
          <select
            aria-label="Frame rate"
            value={value.frameRate}
            onChange={(e) =>
              onChange({
                ...value,
                frameRate: Number(e.target.value) as SendFrameRate,
              })
            }
          >
            {Object.entries(sendFrameRates).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Audio
          <select
            aria-label="Audio"
            value={value.audio}
            onChange={(e) =>
              onChange({ ...value, audio: e.target.value as SendAudio })
            }
          >
            {Object.entries(sendAudioLevels).map(([key, option]) => (
              <option key={key} value={key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="quality-estimate">
        Up to <strong>{formatBytes(sendBytesPerHour(value))}</strong> per hour
        for each person. You send a separate copy to everyone in the call.
      </p>
      {demanding && (
        <ul className="quality-notes">
          <li>
            Needs a camera and connection that support it. If yours can’t, the
            browser sends the best it can.
          </li>
        </ul>
      )}
    </fieldset>
  );
}

/** The quality you ask someone to send you; it changes only your connection. */
export function ReceivePreferencePicker({
  value,
  onChange,
  legend = "What you receive from others",
  hideLegend = false,
}: {
  value: ReceivePreference;
  onChange: (value: ReceivePreference) => void;
  legend?: string;
  hideLegend?: boolean;
}) {
  return (
    <fieldset className="quality-picker">
      <legend className={hideLegend ? "visually-hidden" : undefined}>
        {legend}
      </legend>
      <div className="quality-fields quality-fields-two">
        <label>
          Video
          <select
            aria-label="Video"
            value={value.video}
            onChange={(e) =>
              onChange({ ...value, video: e.target.value as ReceiveVideo })
            }
          >
            {Object.entries(receiveVideoOptions).map(([key, option]) => (
              <option key={key} value={key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Audio
          <select
            aria-label="Audio"
            value={value.audio}
            onChange={(e) =>
              onChange({ ...value, audio: e.target.value as ReceiveAudio })
            }
          >
            {Object.entries(receiveAudioOptions).map(([key, option]) => (
              <option key={key} value={key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </fieldset>
  );
}
