import { useId } from "react";
import { HardDrive, Layers } from "lucide-react";
import { DriveIcon } from "./ui";
import type { RecordingDestination } from "../types";

const destinations = [
  {
    value: "local",
    label: "Local only",
    detail: "Keep on this device. No Drive upload.",
  },
  {
    value: "drive",
    label: "Google Drive only",
    detail: "Upload to Drive, then remove the temporary local copy.",
  },
  {
    value: "both",
    label: "Both",
    detail: "Save to Drive and keep a copy on this device.",
  },
] as const;

export function RecordingDestinationPicker({
  value,
  onChange,
  legend = "Save recording to",
  cloud = false,
}: {
  value: RecordingDestination;
  onChange: (value: RecordingDestination) => void;
  legend?: string;
  cloud?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="destination-picker">
      <legend>{legend}</legend>
      <div className="destination-options">
        {destinations.map((option) => (
          <label
            className={`destination-option ${value === option.value ? "chosen" : ""}`}
            key={option.value}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span className="destination-symbol">
              {option.value === "local" ? (
                <HardDrive size={20} />
              ) : option.value === "drive" ? (
                <DriveIcon size={20} />
              ) : (
                <Layers size={20} />
              )}
            </span>
            <span className="destination-copy">
              <strong>{option.label}</strong>
              <small>{cloud && option.value === "drive" ? "Record on a server and save to Google Drive." : option.detail}</small>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
