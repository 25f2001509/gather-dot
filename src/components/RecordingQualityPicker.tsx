import type {
  RecordingAudioQuality,
  RecordingQuality,
  RecordingResolution,
} from "../types";
import {
  audioQualities,
  bytesPerHour,
  frameRates,
  isDemanding,
  resolutions,
} from "../lib/quality";
import { formatBytes } from "../lib/storage";

export function RecordingQualityPicker({
  value,
  onChange,
  legend = "Recording quality",
  usage = "recording",
}: {
  value: RecordingQuality;
  onChange: (value: RecordingQuality) => void;
  legend?: string;
  /** What the size estimate is for, e.g. "recording" or "streaming". */
  usage?: string;
}) {
  const sharper = value.resolution !== "480p" && value.resolution !== "720p";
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
              onChange({
                ...value,
                resolution: e.target.value as RecordingResolution,
              })
            }
          >
            {Object.entries(resolutions).map(([key, option]) => (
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
                frameRate: Number(e.target.value) === 60 ? 60 : 30,
              })
            }
          >
            {Object.entries(frameRates).map(([key, label]) => (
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
              onChange({
                ...value,
                audio: e.target.value as RecordingAudioQuality,
              })
            }
          >
            {Object.entries(audioQualities).map(([key, option]) => (
              <option key={key} value={key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="quality-estimate" aria-live="polite">
        About <strong>{formatBytes(bytesPerHour(value))}</strong> per hour of{" "}
        {usage}.
      </p>
      {(sharper || isDemanding(value)) && (
        <ul className="quality-notes">
          {sharper && (
            <li>
              Higher resolutions mostly sharpen shared screens. Camera video is
              only as sharp as each person’s camera and connection.
            </li>
          )}
          {isDemanding(value) && (
            <li>
              This setting needs a fast computer. If yours can’t keep up, the
              recording may stutter; choose a lower resolution or 30 fps.
            </li>
          )}
        </ul>
      )}
    </fieldset>
  );
}
