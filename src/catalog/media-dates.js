import exifr from "exifr";
import { createFile } from "mp4box";

const IST_OFFSET_MINUTES = 330;
const EXIF_DATE = /^(\d{4})[:\-](\d{2})[:\-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:\s*([+-]\d{2}:?\d{2}|Z))?$/i;

function parseOffsetMinutes(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.toUpperCase() === "Z") return 0;
  const match = trimmed.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  if (Number(match[3]) >= 60 || minutes > 14 * 60) return null;
  return match[1] === "-" ? -minutes : minutes;
}

export function parseMediaDate(value, offsetValue) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;

  const normalized = value.trim();
  const match = normalized.match(EXIF_DATE);
  if (match) {
    const [, yearText, monthText, dayText, hourText = "00", minuteText = "00", secondText = "00", fraction = "", embeddedOffset = ""] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText);
    const millisecond = Number((fraction + "000").slice(0, 3));
    const wallTime = new Date(0);
    wallTime.setUTCFullYear(year, month - 1, day);
    wallTime.setUTCHours(hour, minute, second, millisecond);
    if (
      wallTime.getUTCFullYear() !== year ||
      wallTime.getUTCMonth() !== month - 1 ||
      wallTime.getUTCDate() !== day ||
      wallTime.getUTCHours() !== hour ||
      wallTime.getUTCMinutes() !== minute ||
      wallTime.getUTCSeconds() !== second
    ) return null;
    const offsetMinutes = parseOffsetMinutes(embeddedOffset || offsetValue) ?? IST_OFFSET_MINUTES;
    return new Date(wallTime.getTime() - offsetMinutes * 60_000).toISOString();
  }

  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function parseDriveDate(value) {
  return parseMediaDate(value);
}

// Phone camera clocks are local. Limit matching to known layouts and copy
// suffixes so a serial number or an arbitrary number in a title isn't a date.
export function cameraFilenameCaptureDate(name) {
  if (typeof name !== "string") return null;
  let stem = name.replace(/\.[a-z0-9]{2,5}$/i, "");
  if (stem === name) return null;
  stem = stem
    .replace(/(?:_\d{1,4}| ?\(\d+\))$/i, "")
    .replace(/_(?:HDR|COVER|EDIT|EFFECTS|ORIGINAL|PORTRAIT|PANO(?:RAMA)?|ANIMATION|BURST\d+)$/i, "");

  const compact = stem.match(/^(?:(?:IMG|VID|MVIMG|PXL|InShot)_)?(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(\d{3})?$/i);
  const screen = stem.match(/^Screenrecorder-(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?$/i);
  const screenshot = stem.match(/^Screenshot_(20\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-(\d{3}))?$/i);
  const separated = stem.match(/^(20\d{2})[-_.](\d{2})[-_.](\d{2})[ T_-](\d{2})[.:-]?(\d{2})[.:-]?(\d{2})(?:[.:-](\d{3}))?$/i);
  const match = compact || screen || screenshot || separated;
  if (!match) return null;
  const [, year, month, day, hour, minute, second, ms = "000"] = match;
  return parseMediaDate([year, month, day].join("-") + "T" + [hour, minute, second].join(":") + "." + ms);
}

export function parseExifCaptureDate(metadata) {
  if (!metadata) return null;
  const candidates = [
    [metadata.DateTimeOriginal, metadata.OffsetTimeOriginal],
    [metadata.CreateDate, metadata.OffsetTimeDigitized]
  ];
  for (const [value, offset] of candidates) {
    const parsed = parseMediaDate(value, offset);
    if (parsed) return parsed;
  }
  return null;
}

export function parseVideoCreationDate(info) {
  const candidates = [info?.created, ...(info?.tracks || []).map(track => track.created)];
  for (const value of candidates) {
    const parsed = parseMediaDate(value);
    if (parsed && new Date(parsed).getUTCFullYear() > 1904) return parsed;
  }
  return null;
}

export async function readImageCaptureDate(buffer) {
  const metadata = await exifr.parse(buffer, {
    pick: ["DateTimeOriginal", "CreateDate", "OffsetTimeOriginal", "OffsetTimeDigitized"],
    reviveValues: false,
    gps: false,
    iptc: false,
    xmp: false
  });
  return parseExifCaptureDate(metadata);
}

export function readVideoCaptureDate(chunks) {
  const file = createFile();
  let info = null;
  let error = null;
  file.onReady = value => { info = value; };
  file.onError = value => { error = value; };
  for (const chunk of chunks) {
    const buffer = chunk.buffer.slice(0);
    buffer.fileStart = chunk.start;
    file.appendBuffer(buffer);
  }
  file.flush();
  return { capturedAt: parseVideoCreationDate(info), error };
}
